/**
 * The `wireless` profile: wireless microphone receivers. There is no real driver for these yet,
 * so this profile defines the shape a future one (Shure, Sennheiser, …) should follow.
 *
 * An entity has at most one capability of each type, so each receiver `rx-<n>` is three
 * read-only sensor entities:
 *
 * - `rx-<n>-battery`: sensor `{ unit: '%', deviceClass: 'battery' }`, 0–100; drains slowly
 * - `rx-<n>-rf`: sensor `{ unit: 'bars' }`, 0–4 signal bars; jitters
 * - `rx-<n>-pack`: sensor, the body pack's own mute switch: `'live'` or `'muted'`; flipped every
 *   30–60 s here, as a presenter fiddling with it would
 *
 * Names are the receiver's name plus "battery", "RF" or "pack", e.g. "VIP 1 battery".
 */
import { DriverError, type LocalEntityDefinition } from '@enlighten/core';
import { randomInt, readNumber, type ProfileFactory } from './shared.ts';

const NAMES = ['VIP 1', 'VIP 2', 'Headset'];
const START_BATTERY = [82, 14, 61];
const START_RF = [4, 3, 4];
const BATTERY_EVERY_MS = 20_000;
const RF_EVERY_MS = 1_000;

interface Receiver {
  name: string;
  battery: number;
  /** The usual signal, which the reading jitters around. */
  baseRf: number;
  rf: number;
  pack: 'live' | 'muted';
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
    ctx.updateState(`rx-${n}-battery`, 'sensor', { value: rx.battery });
    ctx.updateState(`rx-${n}-rf`, 'sensor', { value: rx.rf });
    ctx.updateState(`rx-${n}-pack`, 'sensor', { value: rx.pack });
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
            flipAt: nextFlip(),
          });
        }
        const { name } = receivers.get(n)!;
        entities.push(
          {
            key: `rx-${n}-battery`,
            name: `${name} battery`,
            capabilities: { sensor: { unit: '%', deviceClass: 'battery' } },
          },
          { key: `rx-${n}-rf`, name: `${name} RF`, capabilities: { sensor: { unit: 'bars' } } },
          { key: `rx-${n}-pack`, name: `${name} pack`, capabilities: { sensor: {} } },
        );
      }
      ctx.setEntities(entities);
      for (const n of receivers.keys()) publish(n);
      env.every(drain, BATTERY_EVERY_MS);
      env.every(jitter, RF_EVERY_MS);
      ctx.log('info', `Simulating ${count} wireless receivers`);
    },

    handleCommand() {
      throw new DriverError('unsupported', 'Wireless receivers are read-only');
    },
  };
};
