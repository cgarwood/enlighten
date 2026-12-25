/**
 * The `wireless` profile: wireless microphone receivers, with the same entities as drivers/shure.
 * Another brand's driver (Sennheiser, …) should follow the same shape.
 *
 * An entity has at most one capability of each type, so each receiver is several entities:
 *
 * - `rx-<n>`: the receiver's own `mute`, and the audio `meter`
 * - `rx-<n>-battery`: sensor `{ unit: '%', deviceClass: 'battery' }`, 0–100; drains slowly
 * - `rx-<n>-runtime`: sensor `{ unit: 'min' }`, what is left of the battery
 * - `rx-<n>-pack`: sensor, the body pack's own mute switch: `'live'` or `'muted'`; flipped every
 *   30–60 s here, as a presenter fiddling with it would. `'off'` once its battery is empty
 *   (a real one can also be `'on'`, when it doesn't say whether it is muted)
 * - `rx-<n>-rf`: sensor `{ unit: 'bars' }`, 0–4 signal bars; jitters
 * - `rx-<n>-rf-level`: sensor `{ unit: 'dBm' }`
 * - `rx-<n>-frequency`: sensor `{ unit: 'MHz' }`
 *
 * Names are the receiver's name plus "battery", "RF" or "pack", e.g. "VIP 1 battery".
 */
import type { LocalEntityDefinition } from '@enlighten/core';
import {
  METER_FLOOR,
  randomInt,
  readNumber,
  unknownEntity,
  unsupported,
  type ProfileFactory,
} from './shared.ts';

const NAMES = ['VIP 1', 'VIP 2', 'Headset'];
const START_BATTERY = [82, 14, 61];
const START_RF = [4, 3, 4];
const BATTERY_EVERY_MS = 20_000;
const RF_EVERY_MS = 1_000;
const METER_EVERY_MS = 200;
/** Battery time per percent: about eight hours from full. */
const MINUTES_PER_PERCENT = 5;

interface Receiver {
  name: string;
  battery: number;
  /** The usual signal, which the reading jitters around. */
  baseRf: number;
  rf: number;
  pack: 'live' | 'muted';
  /** The receiver's own mute. */
  muted: boolean;
  /** When the pack's mute switch next flips (epoch ms). */
  flipAt: number;
}

export const wirelessProfile: ProfileFactory = (env) => {
  const { ctx } = env;
  const receivers = new Map<number, Receiver>();
  let count = 3;

  const nextFlip = () => Date.now() + randomInt(30_000, 60_000);

  const publish = (n: number) => {
    const rx = receivers.get(n);
    if (!rx) return;
    const on = rx.battery > 0;
    const sensors = {
      battery: on ? rx.battery : null,
      runtime: on ? rx.battery * MINUTES_PER_PERCENT : null,
      pack: on ? rx.pack : 'off',
      rf: rx.rf,
      'rf-level': -100 + rx.rf * 12,
      frequency: 578.35 + (n - 1) * 1.125,
    };
    ctx.updateState(`rx-${n}`, 'mute', { muted: rx.muted });
    for (const [key, value] of Object.entries(sensors)) {
      ctx.updateState(`rx-${n}-${key}`, 'sensor', { value });
    }
  };

  const drain = () => {
    for (const [n, rx] of receivers) {
      if (rx.battery > 0 && Math.random() < 0.5) {
        rx.battery--;
        publish(n);
      }
    }
  };

  const jitter = () => {
    const now = Date.now();
    for (const [n, rx] of receivers) {
      rx.rf = rx.battery === 0 ? 0 : Math.max(0, Math.min(4, rx.baseRf + randomInt(-1, 1)));
      if (now >= rx.flipAt) {
        rx.pack = rx.pack === 'live' ? 'muted' : 'live';
        rx.flipAt = nextFlip();
      }
      publish(n);
    }
  };

  const meter = () => {
    for (const [n, rx] of receivers) {
      const heard = rx.battery > 0 && rx.pack === 'live';
      ctx.publishTelemetry(`rx-${n}`, 'meter', [heard ? randomInt(-30, -12) : METER_FLOOR]);
    }
  };

  return {
    start(config) {
      count = readNumber(config, 'receivers', 3);
      for (const n of [...receivers.keys()]) if (n > count) receivers.delete(n);
      const entities: LocalEntityDefinition[] = [];
      for (let n = 1; n <= count; n++) {
        if (!receivers.has(n)) {
          const rf = START_RF[n - 1] ?? 4;
          receivers.set(n, {
            name: NAMES[n - 1] ?? `Mic ${n}`,
            battery: START_BATTERY[n - 1] ?? 90,
            baseRf: rf,
            rf,
            pack: 'live',
            muted: false,
            flipAt: nextFlip(),
          });
        }
        const { name } = receivers.get(n)!;
        const sensor = (key: string, label: string, meta: object = {}) => ({
          key: `rx-${n}-${key}`,
          name: `${name} ${label}`,
          capabilities: { sensor: meta },
        });
        entities.push(
          {
            key: `rx-${n}`,
            name,
            capabilities: {
              mute: {},
              meter: { channels: ['Level'], unit: 'dBFS', range: { min: METER_FLOOR, max: 0 } },
            },
          },
          sensor('battery', 'battery', { unit: '%', deviceClass: 'battery' }),
          sensor('runtime', 'battery time', { unit: 'min', deviceClass: 'duration' }),
          sensor('pack', 'pack'),
          sensor('rf', 'RF', { unit: 'bars' }),
          sensor('rf-level', 'RF level', { unit: 'dBm', deviceClass: 'signal_strength' }),
          sensor('frequency', 'frequency', { unit: 'MHz', deviceClass: 'frequency' }),
        );
      }
      ctx.setEntities(entities);
      for (const n of receivers.keys()) publish(n);
      env.every(drain, BATTERY_EVERY_MS);
      env.every(jitter, RF_EVERY_MS);
      env.every(meter, METER_EVERY_MS);
      ctx.log('info', `Simulating ${count} wireless receivers`);
    },

    handleCommand(command) {
      const match = /^rx-(\d+)(-[a-z-]+)?$/.exec(command.entity);
      const n = Number(match?.[1]);
      const rx = receivers.get(n);
      if (!rx) throw unknownEntity(command.entity);
      if (match?.[2] || command.capability !== 'mute') throw unsupported(command);
      env.later(() => {
        rx.muted = command.action === 'toggle' ? !rx.muted : command.params.muted;
        publish(n);
      });
    },
  };
};
