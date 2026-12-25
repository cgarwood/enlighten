/**
 * What the ATEM driver offers besides the M/E buses: keyers, macros and the audio mixer
 * (audio.ts). Each is rebuilt from the switcher's state whenever that changes, because macros and
 * audio sources come, go and get renamed while connected.
 */
import type { AtemState } from 'atem-connection';
import { DriverError, type LocalCommand, type LocalEntityDefinition } from '@enlighten/core';
import type { AtemLike } from './index.ts';

export interface Control {
  definition: LocalEntityDefinition;
  /** Its state now, by capability. Triggers have none. */
  state: Record<string, unknown>;
  handle(command: LocalCommand): Promise<void>;
}

export const unsupported = (command: LocalCommand) =>
  new DriverError('unsupported', `${command.entity} can't ${command.capability}.${command.action}`);

function onOff(
  key: string,
  name: string,
  on: boolean,
  set: (on: boolean) => Promise<void>,
): Control {
  return {
    definition: { key, name, capabilities: { switch: {} } },
    state: { switch: { on } },
    async handle(command) {
      if (command.capability !== 'switch') throw unsupported(command);
      await set(command.action === 'toggle' ? !on : command.params.on);
    },
  };
}

function trigger(key: string, name: string, fire: () => Promise<void>): Control {
  return {
    definition: { key, name, capabilities: { trigger: {} } },
    state: {},
    async handle(command) {
      if (command.capability !== 'trigger') throw unsupported(command);
      await fire();
    },
  };
}

/** Upstream keyers of the M/Es shown, and every downstream keyer. */
export function keyerControls(atem: AtemLike, state: AtemState, meCount: number): Control[] {
  const controls: Control[] = [];
  for (let me = 0; me < meCount; me++) {
    const prefix = meCount > 1 ? `M/E ${me + 1} ` : '';
    state.video.mixEffects[me]?.upstreamKeyers.forEach((keyer, i) => {
      if (!keyer) return;
      controls.push(
        onOff(`me${me + 1}-key-${i + 1}`, `${prefix}Key ${i + 1}`, keyer.onAir, (on) =>
          atem.setUpstreamKeyerOnAir(on, me, i),
        ),
      );
    });
  }
  state.video.downstreamKeyers.forEach((keyer, i) => {
    if (!keyer) return;
    const name = `DSK ${i + 1}`;
    controls.push(
      onOff(`dsk-${i + 1}`, name, keyer.onAir, (on) => atem.setDownstreamKeyOnAir(on, i)),
      trigger(`dsk-${i + 1}-auto`, `${name} Auto`, () => atem.autoDownstreamKey(i)),
    );
  });
  return controls;
}

/** A trigger for each recorded macro, by its slot, and what the macro player is doing. */
export function macroControls(atem: AtemLike, state: AtemState): Control[] {
  const { macroProperties, macroPlayer } = state.macro;
  const nameOf = (i: number) => macroProperties[i]?.name || `Macro ${i + 1}`;
  const controls: Control[] = [];
  macroProperties.forEach((macro, i) => {
    if (!macro?.isUsed) return;
    controls.push(trigger(`macro-${i + 1}`, nameOf(i), () => atem.macroRun(i)));
  });
  if (controls.length === 0) return [];

  // A macro paused by a "user wait" is also running, so waiting is checked first.
  const { isRunning, isWaiting, macroIndex } = macroPlayer;
  const value = isWaiting
    ? `${nameOf(macroIndex)}: waiting to continue`
    : isRunning
      ? `Running ${nameOf(macroIndex)}`
      : 'Idle';
  controls.push(
    {
      definition: { key: 'macro-status', name: 'Macro status', capabilities: { status: {} } },
      state: { status: { value, severity: isWaiting ? 'warning' : 'ok' } },
      async handle(command) {
        throw unsupported(command);
      },
    },
    trigger('macro-stop', 'Stop macro', () => atem.macroStop()),
    trigger('macro-continue', 'Continue macro', () => atem.macroContinue()),
  );
  return controls;
}
