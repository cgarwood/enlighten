/**
 * The `dlive` profile: an Allen & Heath dLive with the same entity keys, names and capabilities
 * as drivers/dlive, so a dashboard built against it works against the real desk.
 *
 * - `ip-<n>` inputs, `main-1`, `dca-1`…`dca-4`: level (dLive's fader law) and mute
 * - `mute-group-1`, `mute-group-2`: mute (muting a group mutes nothing else here)
 * - `scene`: source-select over four scenes; recalling one sets some inputs' mutes and levels
 *
 * Unlike the real driver (whose protocol has no meters yet), inputs and the main also carry a
 * stereo `meter`, because dashboards need one.
 */
import { DriverError, type LocalEntityDefinition } from '@enlighten/core';
import {
  METER_FLOOR,
  STEREO_METER,
  readBoolean,
  readNumber,
  stepMeter,
  unknownEntity,
  unsupported,
  type ProfileFactory,
} from './shared.ts';

/** dLive's fader value (0-127) as dB, or -Infinity at the bottom (as drivers/dlive). */
export function dliveFaderToDb(lv: number): number {
  if (lv <= 0) return -Infinity;
  if (lv >= 17) return (lv - 107) / 2;
  return (lv * 64) / 127 - 54;
}

const UNITY = 107;
const INPUT_NAMES = ['VIP 1', 'VIP 2', 'Headset', 'Video', 'Aux', 'Music', 'Choir', 'Keys'];
const DCA_NAMES = ['Speech', 'Vocals', 'Band', 'Playback'];
/** Where each input starts: fader value and mute. */
const INPUT_START: [number, boolean][] = [
  [UNITY, false],
  [UNITY, true],
  [UNITY, false],
  [UNITY - 6, false],
  [UNITY - 10, true],
  [UNITY - 8, false],
  [UNITY - 4, true],
  [UNITY - 6, true],
];

/** Scene number → per input (by position in INPUT_NAMES): [fader, muted]. */
const SCENES: { scene: number; label: string; inputs: [number, boolean][] }[] = [
  {
    scene: 1,
    label: 'Service default',
    inputs: [
      [UNITY, false],
      [UNITY, false],
      [UNITY, false],
      [UNITY, false],
      [UNITY - 10, false],
      [UNITY - 8, false],
      [UNITY - 4, false],
      [UNITY - 6, false],
    ],
  },
  {
    scene: 2,
    label: 'Walk-in',
    inputs: [
      [UNITY, true],
      [UNITY, true],
      [UNITY, true],
      [UNITY, true],
      [UNITY - 10, true],
      [UNITY - 6, false],
      [UNITY - 4, true],
      [UNITY - 6, true],
    ],
  },
  {
    scene: 3,
    label: 'Speaking only',
    inputs: [
      [UNITY, false],
      [UNITY, false],
      [UNITY + 2, false],
      [UNITY, true],
      [UNITY - 10, true],
      [UNITY - 8, true],
      [UNITY - 4, true],
      [UNITY - 6, true],
    ],
  },
  {
    scene: 4,
    label: 'Video playback',
    inputs: [
      [UNITY, true],
      [UNITY, true],
      [UNITY, false],
      [UNITY + 4, false],
      [UNITY - 10, true],
      [UNITY - 8, true],
      [UNITY - 4, true],
      [UNITY - 6, true],
    ],
  },
];

interface Channel {
  key: string;
  name: string;
  hasFader: boolean;
  metered: boolean;
  lv: number;
  muted: boolean;
  meter: [number, number];
}

export const dliveProfile: ProfileFactory = (env) => {
  const { ctx } = env;
  let channels = new Map<string, Channel>();
  let selectedScene: number | null = null;
  let meters = true;

  const channel = (
    key: string,
    name: string,
    lv: number,
    muted: boolean,
    hasFader = true,
    metered = false,
  ): Channel => ({
    key,
    name,
    hasFader,
    metered,
    lv,
    muted,
    meter: [METER_FLOOR, METER_FLOOR],
  });

  const build = (inputs: number) => {
    const next = new Map<string, Channel>();
    const add = (c: Channel) => next.set(c.key, channels.get(c.key) ?? c);
    for (let n = 1; n <= inputs; n++) {
      const [lv, muted] = INPUT_START[n - 1] ?? [UNITY, true];
      add(channel(`ip-${n}`, INPUT_NAMES[n - 1] ?? `Input ${n}`, lv, muted, true, true));
    }
    add(channel('main-1', 'Main LR', UNITY, false, true, true));
    DCA_NAMES.forEach((name, i) => add(channel(`dca-${i + 1}`, name, UNITY, false)));
    for (const n of [1, 2]) add(channel(`mute-group-${n}`, `Mute group ${n}`, 0, false, false));
    channels = next;
  };

  const publishEntities = () => {
    const entities: LocalEntityDefinition[] = [...channels.values()].map((c) => ({
      key: c.key,
      name: c.name,
      capabilities: c.hasFader
        ? {
            level: { hasDb: true },
            mute: {},
            ...(c.metered && meters ? { meter: STEREO_METER } : {}),
          }
        : { mute: {} },
    }));
    entities.push({ key: 'scene', name: 'Scene', capabilities: { 'source-select': {} } });
    ctx.setEntities(entities);
  };

  const publishChannel = (c: Channel) => {
    if (c.hasFader) {
      const db = dliveFaderToDb(c.lv);
      ctx.updateState(c.key, 'level', {
        value: c.lv / 127,
        ...(Number.isFinite(db) ? { db } : {}),
      });
    }
    ctx.updateState(c.key, 'mute', { muted: c.muted });
  };

  const publishScene = () => {
    ctx.updateState('scene', 'source-select', {
      selected: selectedScene === null ? null : `scene-${selectedScene}`,
      options: SCENES.map((s) => ({ id: `scene-${s.scene}`, label: s.label })),
    });
  };

  const tickMeters = () => {
    let loudest = METER_FLOOR;
    for (const c of channels.values()) {
      if (!c.metered || c.key === 'main-1') continue;
      const target = c.muted || c.lv === 0 ? METER_FLOOR : Math.min(0, dliveFaderToDb(c.lv) - 18);
      c.meter = stepMeter(c.meter, target);
      loudest = Math.max(loudest, ...c.meter);
      ctx.publishTelemetry(c.key, 'meter', c.meter);
    }
    const main = channels.get('main-1');
    if (main) {
      const target =
        main.muted || main.lv === 0 || loudest <= METER_FLOOR
          ? METER_FLOOR
          : Math.min(0, loudest + dliveFaderToDb(main.lv) + 2);
      main.meter = stepMeter(main.meter, target);
      ctx.publishTelemetry(main.key, 'meter', main.meter);
    }
  };

  return {
    start(config) {
      meters = readBoolean(config, 'meters', true);
      build(readNumber(config, 'inputs', 8));
      publishEntities();
      for (const c of channels.values()) publishChannel(c);
      publishScene();
      if (meters) env.every(tickMeters, 50);
      ctx.log('info', `Simulating a dLive with ${channels.size} channels`);
    },

    handleCommand(command) {
      if (command.entity === 'scene') {
        if (command.capability !== 'source-select') {
          throw new DriverError('unsupported', 'Scenes can only be recalled');
        }
        const scene = SCENES.find((s) => `scene-${s.scene}` === command.params.option);
        if (!scene) {
          throw new DriverError(
            'invalid_params',
            `Scene "${command.params.option}" is not in this device's scene list`,
          );
        }
        env.later(() => {
          selectedScene = scene.scene;
          publishScene();
          scene.inputs.forEach(([lv, muted], i) => {
            const c = channels.get(`ip-${i + 1}`);
            if (!c) return;
            c.lv = lv;
            c.muted = muted;
            publishChannel(c);
          });
        });
        return;
      }

      const c = channels.get(command.entity);
      if (!c) throw unknownEntity(command.entity);
      switch (command.capability) {
        case 'level': {
          if (!c.hasFader) throw new DriverError('unsupported', 'A mute group has no fader');
          // The desk only has 128 fader positions.
          const lv = Math.round(command.params.value * 127);
          env.later(() => {
            c.lv = lv;
            publishChannel(c);
          });
          return;
        }
        case 'mute': {
          const muted = command.action === 'toggle' ? !c.muted : command.params.muted;
          env.later(() => {
            c.muted = muted;
            publishChannel(c);
          });
          return;
        }
        default:
          throw unsupported(command);
      }
    },
  };
};
