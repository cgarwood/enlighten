/**
 * The `onyx` profile: an Obsidian ONYX reached through ONYX Manager, with the same entity keys,
 * names and capabilities as drivers/onyx.
 *
 * - `cuelist-<n>`: switch (on = go, off = release), level (reported once set, as the real
 *   console can't be read), transport with next and previous
 * - `release-all`, `release-all-dimmer-first`, `release-all-and-overrides`, `release-overrides`,
 *   `clear-programmer`: triggers
 * - `onyx`: status, whether ONYX is running. With "ONYX is running" unticked, every cuelist and
 *   trigger is offline, as the real driver shows it.
 */
import { DriverError, type LocalEntityDefinition } from '@enlighten/core';
import {
  readBoolean,
  readNumber,
  unknownEntity,
  unsupported,
  type ProfileFactory,
} from './shared.ts';

const CUELIST_NAMES = [
  'House Lights',
  'Walk-in',
  'Worship',
  'Sermon',
  'Baptism',
  'Stage Wash',
  'Blue Back',
  'Haze',
];

const TRIGGERS = [
  { key: 'release-all', name: 'Release all cuelists', releasesAll: true },
  {
    key: 'release-all-dimmer-first',
    name: 'Release all cuelists, dimmers first',
    releasesAll: true,
  },
  {
    key: 'release-all-and-overrides',
    name: 'Release all cuelists and overrides',
    releasesAll: true,
  },
  { key: 'release-overrides', name: 'Release overrides', releasesAll: false },
  { key: 'clear-programmer', name: 'Clear programmer', releasesAll: false },
];

const STATUS_KEY = 'onyx';
const cuelistKey = (n: number) => `cuelist-${n}`;

export const onyxProfile: ProfileFactory = (env) => {
  const { ctx } = env;
  let count = 8;
  let running = true;
  /** Active cuelists; House Lights starts on. */
  const active = new Set<number>([1]);
  /** Levels sent, 0-255; a cuelist has none until one is sent. */
  const levels = new Map<number, number>();

  const publishCuelist = (n: number) => {
    const key = cuelistKey(n);
    const on = active.has(n);
    ctx.updateState(key, 'switch', { on });
    ctx.updateState(key, 'transport', { state: on ? 'playing' : 'stopped' });
    const level = levels.get(n);
    if (level !== undefined) ctx.updateState(key, 'level', { value: level / 255 });
  };

  const publishRunning = () => {
    ctx.updateState(
      STATUS_KEY,
      'status',
      running ? { value: 'Running', severity: 'ok' } : { value: 'Not running', severity: 'error' },
    );
    const availability = running
      ? { online: true }
      : { online: false, reason: 'ONYX is not running' };
    for (let n = 1; n <= count; n++) ctx.setEntityAvailability(cuelistKey(n), availability);
    for (const trigger of TRIGGERS) ctx.setEntityAvailability(trigger.key, availability);
  };

  const set = (n: number, on: boolean) =>
    env.later(() => {
      if (on) active.add(n);
      else active.delete(n);
      publishCuelist(n);
    });

  return {
    start(config) {
      count = readNumber(config, 'cuelists', 8);
      running = readBoolean(config, 'runningOnyx', true);
      for (const n of [...active]) if (n > count) active.delete(n);
      const entities: LocalEntityDefinition[] = [];
      for (let n = 1; n <= count; n++) {
        entities.push({
          key: cuelistKey(n),
          name: CUELIST_NAMES[n - 1] ?? `Cuelist ${n}`,
          capabilities: { switch: {}, level: {}, transport: { actions: ['next', 'previous'] } },
        });
      }
      for (const trigger of TRIGGERS) {
        entities.push({ key: trigger.key, name: trigger.name, capabilities: { trigger: {} } });
      }
      entities.push({ key: STATUS_KEY, name: 'ONYX', capabilities: { status: {} } });
      ctx.setEntities(entities);
      for (let n = 1; n <= count; n++) publishCuelist(n);
      publishRunning();
    },

    handleCommand(command) {
      if (!running) throw new DriverError('unavailable', 'ONYX is not running');

      const match = /^cuelist-(\d+)$/.exec(command.entity);
      if (match) {
        const n = Number(match[1]);
        if (n < 1 || n > count) {
          throw new DriverError('unknown_entity', `No cuelist ${n} on this device`);
        }
        switch (command.capability) {
          case 'switch':
            set(n, command.action === 'toggle' ? !active.has(n) : command.params.on);
            return;
          case 'transport':
            if (command.action === 'next' || command.action === 'play') set(n, true);
            else if (command.action === 'stop') set(n, false);
            else env.later(() => publishCuelist(n)); // pause/back: nothing visible changes
            return;
          case 'level': {
            const level = Math.round(command.params.value * 255);
            env.later(() => {
              levels.set(n, level);
              publishCuelist(n);
            });
            return;
          }
          default:
            throw unsupported(command);
        }
      }

      const trigger = TRIGGERS.find((t) => t.key === command.entity);
      if (trigger) {
        if (command.capability !== 'trigger') {
          throw new DriverError('unsupported', `${trigger.name} can only be fired`);
        }
        if (trigger.releasesAll) {
          env.later(() => {
            active.clear();
            for (let n = 1; n <= count; n++) publishCuelist(n);
          });
        }
        return;
      }

      if (command.entity === STATUS_KEY) {
        throw new DriverError('unsupported', 'The ONYX status is read-only');
      }
      throw unknownEntity(command.entity);
    },
  };
};
