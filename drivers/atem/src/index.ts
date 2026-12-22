/**
 * Blackmagic ATEM driver, built on the `atem-connection` library (which implements the ATEM's
 * UDP protocol and keeps a full copy of the switcher's state).
 *
 * For each M/E bus (up to the configured number) it exposes:
 * - `meN-program`, `meN-preview`: source-select over the inputs available on that M/E
 * - `meN-cut`, `meN-auto`: triggers
 *
 * `atem-connection` reconnects by itself; this driver instead reports the lost connection and
 * lets the Enlighten host reconnect, so every driver follows one backoff policy.
 *
 * The library is loaded only when connecting, so a host that cannot load its native font
 * dependency (used for multiviewer labels) reports a connection error rather than failing to
 * load the driver at all, and tests can substitute a fake switcher.
 */
import type { Atem, AtemState } from 'atem-connection';
import {
  DriverError,
  defineDriver,
  type DeviceConfig,
  type DriverContext,
  type LocalCommand,
  type LocalEntityDefinition,
} from '@enlighten/core';
import { manifest } from './manifest.ts';

/** The parts of `atem-connection`'s `Atem` class this driver uses. */
export type AtemLike = Pick<
  Atem,
  | 'connect'
  | 'destroy'
  | 'on'
  | 'off'
  | 'state'
  | 'changeProgramInput'
  | 'changePreviewInput'
  | 'cut'
  | 'autoTransition'
>;

export interface AtemDriverOptions {
  createAtem?: () => Promise<AtemLike>;
  connectTimeoutMs?: number;
}

async function createRealAtem(): Promise<AtemLike> {
  const { Atem: AtemClass } = await import('atem-connection');
  return new AtemClass({
    // The Enlighten host owns process exit and reconnects; don't let the library do either.
    disableExitHandlers: true,
    // One process per device is already isolated; skip the library's extra worker process.
    disableMultithreaded: true,
  });
}

interface MeKeys {
  program: string;
  preview: string;
  cut: string;
  auto: string;
}

const meKeys = (me: number): MeKeys => ({
  program: `me${me + 1}-program`,
  preview: `me${me + 1}-preview`,
  cut: `me${me + 1}-cut`,
  auto: `me${me + 1}-auto`,
});

const inputId = (input: number) => `in-${input}`;

/** Parse "me2-program" into its zero-based M/E index and role. */
function parseKey(key: string): { me: number; role: keyof MeKeys } | undefined {
  const match = /^me(\d+)-(program|preview|cut|auto)$/.exec(key);
  if (!match) return undefined;
  return { me: Number(match[1]) - 1, role: match[2] as keyof MeKeys };
}

export function createAtemDriver(options: AtemDriverOptions = {}) {
  const createAtem = options.createAtem ?? createRealAtem;
  const connectTimeoutMs = options.connectTimeoutMs ?? 10_000;

  return defineDriver({
    manifest,
    create(ctx: DriverContext) {
      let atem: AtemLike | undefined;
      let meCount = 0;

      /** Inputs selectable on M/E `me`, by the ATEM's own availability flags. */
      const sourceOptions = (state: AtemState, me: number) =>
        Object.values(state.inputs)
          .filter((input) => input !== undefined && (input.meAvailability & (1 << me)) !== 0)
          .sort((a, b) => a!.inputId - b!.inputId)
          .map((input) => ({
            id: inputId(input!.inputId),
            // Someone can blank both names on the switcher.
            label: input!.longName || input!.shortName || `Input ${input!.inputId}`,
          }));

      const entities = (): LocalEntityDefinition[] => {
        const list: LocalEntityDefinition[] = [];
        for (let me = 0; me < meCount; me++) {
          const keys = meKeys(me);
          const prefix = meCount > 1 ? `M/E ${me + 1} ` : '';
          list.push(
            { key: keys.program, name: `${prefix}Program`, capabilities: { 'source-select': {} } },
            { key: keys.preview, name: `${prefix}Preview`, capabilities: { 'source-select': {} } },
            { key: keys.cut, name: `${prefix}Cut`, capabilities: { trigger: {} } },
            { key: keys.auto, name: `${prefix}Auto`, capabilities: { trigger: {} } },
          );
        }
        return list;
      };

      const publishState = (state: AtemState) => {
        for (let me = 0; me < meCount; me++) {
          const bus = state.video.mixEffects[me];
          if (!bus) continue;
          const keys = meKeys(me);
          const options = sourceOptions(state, me);
          ctx.updateState(keys.program, 'source-select', {
            selected: inputId(bus.programInput),
            options,
          });
          ctx.updateState(keys.preview, 'source-select', {
            selected: inputId(bus.previewInput),
            options,
          });
        }
      };

      const onStateChanged = (state: AtemState, paths: string[]) => {
        if (paths.some((p) => p.startsWith('video.mixEffects') || p.startsWith('inputs'))) {
          publishState(state);
        }
      };

      const onDisconnected = () => ctx.connectionLost('Lost connection to the ATEM');
      const onError = (message: string) => ctx.log('warn', message);

      const teardown = async () => {
        const current = atem;
        atem = undefined;
        if (!current) return;
        current.off('stateChanged', onStateChanged);
        current.off('disconnected', onDisconnected);
        current.off('error', onError);
        await current.destroy();
      };

      return {
        async init(config: DeviceConfig) {
          const host = String(config.host ?? '');
          const wanted = Number(config.mixEffects ?? 1);
          const instance = await createAtem();
          atem = instance;
          instance.on('error', onError);

          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(
              () => reject(new Error(`No answer from the ATEM at ${host}`)),
              connectTimeoutMs,
            );
            instance.on('connected', () => {
              clearTimeout(timer);
              resolve();
            });
            instance.connect(host).catch((error: unknown) => {
              clearTimeout(timer);
              reject(error instanceof Error ? error : new Error(String(error)));
            });
          });

          const state = instance.state;
          if (!state) throw new Error('The ATEM connected but sent no state');
          const available = state.info.capabilities?.mixEffects ?? state.video.mixEffects.length;
          meCount = Math.max(1, Math.min(wanted, available));
          ctx.setEntities(entities());
          publishState(state);
          instance.on('stateChanged', onStateChanged);
          instance.on('disconnected', onDisconnected);
          ctx.log(
            'info',
            `Connected to ${state.info.productIdentifier ?? 'ATEM'} with ${available} M/E`,
          );
        },

        async destroy() {
          await teardown();
        },

        async handleCommand(command: LocalCommand) {
          const target = parseKey(command.entity);
          if (!atem || !target || target.me >= meCount) {
            throw new DriverError('unknown_entity', `No entity "${command.entity}"`);
          }
          const { me, role } = target;

          if (command.capability === 'source-select') {
            const input = Number(/^in-(\d+)$/.exec(command.params.option)?.[1]);
            const known = atem.state?.inputs[input];
            if (!Number.isInteger(input) || !known || (known.meAvailability & (1 << me)) === 0) {
              throw new DriverError(
                'invalid_params',
                `Source "${command.params.option}" is not available`,
              );
            }
            if (role === 'program') await atem.changeProgramInput(input, me);
            else if (role === 'preview') await atem.changePreviewInput(input, me);
            else throw new DriverError('unsupported', `${command.entity} is not a source picker`);
            return;
          }

          if (command.capability === 'trigger') {
            if (role === 'cut') await atem.cut(me);
            else if (role === 'auto') await atem.autoTransition(me);
            else throw new DriverError('unsupported', `${command.entity} is not a trigger`);
            return;
          }

          throw new DriverError('unsupported', `The ATEM driver cannot ${command.capability}`);
        },
      };
    },
  });
}

export default createAtemDriver();
