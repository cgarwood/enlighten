/**
 * The `atem` profile: a one-M/E Blackmagic ATEM with the same entity keys, names and
 * capabilities as drivers/atem.
 *
 * - `me1-program`, `me1-preview`: source-select over `in-<ATEM input id>`
 * - `me1-cut` (swaps program and preview), `me1-auto` (swaps them after a one-second mix)
 * - `me1-key-1`, `me1-key-2`, `dsk-1`: keyers; `dsk-1-auto` fades the downstream one
 * - `macro-1`, `macro-2`, which run for two seconds and do nothing, with `macro-status`,
 *   `macro-stop` and `macro-continue`
 * - `audio-<n>`, `audio-master`: the classic audio mixer's levels and mutes
 */
import { DriverError, type LocalCommand, type LocalEntityDefinition } from '@enlighten/core';
import { unknownEntity, unsupported, type ProfileFactory } from './shared.ts';

const AUTO_MS = 1_000;
const MACRO_MS = 2_000;

/** ATEM input ids and their long names, in input id order as the real driver sorts them. */
const INPUTS: [number, string][] = [
  [0, 'Black'],
  [1, 'Camera 1'],
  [2, 'Camera 2'],
  [3, 'Camera 3'],
  [4, 'ProPresenter'],
  [5, 'Stage PC'],
  [6, 'Videohub'],
  [1000, 'Color Bars'],
  [3010, 'Media Player 1'],
];
const OPTIONS = INPUTS.map(([id, label]) => ({ id: `in-${id}`, label }));

const KEYERS: [string, string][] = [
  ['me1-key-1', 'Key 1'],
  ['me1-key-2', 'Key 2'],
  ['dsk-1', 'DSK 1'],
];
const MACROS = ['Walk in', 'Lower third'];
/** Key, name, gain in dB and mute; the master has no mute. */
const AUDIO: [string, string, number, boolean?][] = [
  ['audio-1', 'Camera 1 audio', -10, true],
  ['audio-4', 'ProPresenter audio', 0, false],
  ['audio-1001', 'XLR audio', 0, false],
  ['audio-2001', 'Media player 1 audio', -6, false],
  ['audio-master', 'Audio master', 0],
];
const FLOOR_DB = -60;
const MAX_DB = 6;

export const atemProfile: ProfileFactory = (env) => {
  const { ctx } = env;
  let program = 'in-1';
  let preview = 'in-2';
  let inTransition = false;
  const keyers = new Map(KEYERS.map(([key]) => [key, false]));
  const audio = new Map(
    AUDIO.map(([key, , db, muted]) => [
      key,
      { position: (db - FLOOR_DB) / (MAX_DB - FLOOR_DB), muted },
    ]),
  );
  let macroEnd: NodeJS.Timeout | undefined;

  const publishKeyer = (key: string) =>
    ctx.updateState(key, 'switch', { on: keyers.get(key) ?? false });

  const publishAudio = (key: string) => {
    const channel = audio.get(key);
    if (!channel) return;
    const { position, muted } = channel;
    const db = Math.round((FLOOR_DB + position * (MAX_DB - FLOOR_DB)) * 100) / 100;
    ctx.updateState(key, 'level', { value: position, ...(position > 0 ? { db } : {}) });
    if (muted !== undefined) ctx.updateState(key, 'mute', { muted });
  };

  const runMacro = (name: string | undefined) => {
    env.cancel(macroEnd);
    ctx.updateState('macro-status', 'status', {
      value: name ? `Running ${name}` : 'Idle',
      severity: 'ok',
    });
    if (name) macroEnd = env.later(() => runMacro(undefined), MACRO_MS);
  };

  const extraEntities = (): LocalEntityDefinition[] => [
    ...KEYERS.map(([key, name]) => ({ key, name, capabilities: { switch: {} } })),
    { key: 'dsk-1-auto', name: 'DSK 1 Auto', capabilities: { trigger: {} } },
    ...MACROS.map((name, i) => ({ key: `macro-${i + 1}`, name, capabilities: { trigger: {} } })),
    { key: 'macro-status', name: 'Macro status', capabilities: { status: {} } },
    { key: 'macro-stop', name: 'Stop macro', capabilities: { trigger: {} } },
    { key: 'macro-continue', name: 'Continue macro', capabilities: { trigger: {} } },
    ...AUDIO.map(([key, name, , muted]) => ({
      key,
      name,
      capabilities: { level: { hasDb: true }, ...(muted === undefined ? {} : { mute: {} }) },
    })),
  ];

  /** Keyers, macros and audio. False if the entity is none of them. */
  const handleExtra = (command: LocalCommand): boolean => {
    const { entity } = command;
    const channel = audio.get(entity);
    if (channel) {
      if (command.capability === 'level') {
        const { value } = command.params;
        env.later(() => {
          channel.position = value;
          publishAudio(entity);
        });
      } else if (command.capability === 'mute' && channel.muted !== undefined) {
        env.later(() => {
          channel.muted = command.action === 'toggle' ? !channel.muted : command.params.muted;
          publishAudio(entity);
        });
      } else throw unsupported(command);
      return true;
    }
    if (keyers.has(entity)) {
      if (command.capability !== 'switch') throw unsupported(command);
      env.later(() => {
        keyers.set(entity, command.action === 'toggle' ? !keyers.get(entity) : command.params.on);
        publishKeyer(entity);
      });
      return true;
    }
    const macro = /^macro-(\d+)$/.exec(entity);
    const name = macro ? MACROS[Number(macro[1]) - 1] : undefined;
    if (!name && !['dsk-1-auto', 'macro-status', 'macro-stop', 'macro-continue'].includes(entity)) {
      return false;
    }
    if (command.capability !== 'trigger' || entity === 'macro-status') throw unsupported(command);
    if (name) env.later(() => runMacro(name));
    else if (entity === 'macro-stop') env.later(() => runMacro(undefined));
    else if (entity === 'dsk-1-auto') {
      env.later(() => {
        keyers.set('dsk-1', !keyers.get('dsk-1'));
        publishKeyer('dsk-1');
      }, AUTO_MS);
    }
    return true;
  };

  const publish = () => {
    ctx.updateState('me1-program', 'source-select', { selected: program, options: OPTIONS });
    ctx.updateState('me1-preview', 'source-select', { selected: preview, options: OPTIONS });
  };

  const swap = () => {
    [program, preview] = [preview, program];
    publish();
  };

  return {
    start() {
      inTransition = false;
      ctx.setEntities([
        { key: 'me1-program', name: 'Program', capabilities: { 'source-select': {} } },
        { key: 'me1-preview', name: 'Preview', capabilities: { 'source-select': {} } },
        { key: 'me1-cut', name: 'Cut', capabilities: { trigger: {} } },
        { key: 'me1-auto', name: 'Auto', capabilities: { trigger: {} } },
        ...extraEntities(),
      ]);
      publish();
      for (const key of keyers.keys()) publishKeyer(key);
      for (const key of audio.keys()) publishAudio(key);
      runMacro(undefined);
      ctx.log('info', 'Simulating an ATEM with 1 M/E');
    },

    handleCommand(command) {
      if (handleExtra(command)) return;
      const role = /^me1-(program|preview|cut|auto)$/.exec(command.entity)?.[1];
      if (!role) throw unknownEntity(command.entity);

      if (command.capability === 'source-select') {
        const option = command.params.option;
        if (!OPTIONS.some((o) => o.id === option)) {
          throw new DriverError('invalid_params', `Source "${option}" is not available`);
        }
        if (role !== 'program' && role !== 'preview') {
          throw new DriverError('unsupported', `${command.entity} is not a source picker`);
        }
        env.later(() => {
          if (role === 'program') program = option;
          else preview = option;
          publish();
        });
        return;
      }

      if (command.capability === 'trigger') {
        if (role === 'cut') {
          env.later(swap);
        } else if (role === 'auto') {
          if (inTransition) return;
          inTransition = true;
          env.later(() => {
            inTransition = false;
            swap();
          }, AUTO_MS);
        } else {
          throw new DriverError('unsupported', `${command.entity} is not a trigger`);
        }
        return;
      }

      throw unsupported(command);
    },
  };
};
