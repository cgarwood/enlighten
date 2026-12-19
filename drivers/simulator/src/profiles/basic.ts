/**
 * The `basic` profile, the simulator's original devices:
 *
 * - `ch1`…`chN`: mixer channels with a fader, mute and (optionally) a stereo meter
 * - `switcher`: a video switcher's program bus (source-select)
 * - `projector`: power that passes through turning-on / turning-off
 * - `countdown`: a controllable countdown clock
 */
import {
  DriverError,
  clockValueAt,
  type ClockState,
  type LocalEntityDefinition,
  type PowerStateValue,
} from '@enlighten/core';
import {
  METER_FLOOR,
  STEREO_METER,
  readBoolean,
  readNumber,
  stepMeter,
  type ProfileFactory,
} from './shared.ts';

interface Channel {
  level: number;
  muted: boolean;
  /** Smoothed meter reading per side, in dBFS. */
  meter: [number, number];
}

const POWER_TRANSITION_MS = 3_000;
const DEFAULT_COUNTDOWN_MS = 5 * 60_000;

/** Fader position to dB: 0.75 is unity, the top is +5 dB, the bottom is silence. */
export function positionToDb(value: number): number {
  if (value <= 0) return -90;
  return Math.max(-90, Math.round(40 * Math.log10(value / 0.75) * 10) / 10);
}

const sourceLabel = (index: number) => (index === 1 ? 'ProPresenter' : `Camera ${index - 1}`);

export const basicProfile: ProfileFactory = (env) => {
  const { ctx } = env;
  let channelCount = 6;
  let sources = 4;
  let meters = true;
  const channels = new Map<string, Channel>();
  let program = 'src1';
  let power: PowerStateValue = 'off';
  let countdown: ClockState = {
    kind: 'countdown',
    ms: DEFAULT_COUNTDOWN_MS,
    at: Date.now(),
    rate: 0,
    durationMs: DEFAULT_COUNTDOWN_MS,
  };
  let overrunTimer: NodeJS.Timeout | undefined;

  const entities = (): LocalEntityDefinition[] => {
    const list: LocalEntityDefinition[] = [];
    for (let i = 1; i <= channelCount; i++) {
      list.push({
        key: `ch${i}`,
        name: `Channel ${i}`,
        capabilities: {
          level: { hasDb: true },
          mute: {},
          ...(meters ? { meter: STEREO_METER } : {}),
        },
      });
    }
    list.push(
      { key: 'switcher', name: 'Program', capabilities: { 'source-select': {} } },
      { key: 'projector', name: 'Projector', capabilities: { power: { standby: true } } },
      { key: 'countdown', name: 'Countdown', capabilities: { clock: { controllable: true } } },
    );
    return list;
  };

  const reportChannel = (key: string) => {
    const channel = channels.get(key);
    if (!channel) return;
    ctx.updateState(key, 'level', { value: channel.level, db: positionToDb(channel.level) });
    ctx.updateState(key, 'mute', { muted: channel.muted });
  };

  const reportSwitcher = () => {
    const options = Array.from({ length: sources }, (_, i) => ({
      id: `src${i + 1}`,
      label: sourceLabel(i + 1),
    }));
    ctx.updateState('switcher', 'source-select', { selected: program, options });
  };

  const reportCountdown = () => {
    ctx.updateState('countdown', 'clock', countdown);
    env.cancel(overrunTimer);
    overrunTimer = undefined;
    // Tell panels the moment a running countdown passes zero.
    if (countdown.rate === -1 && !countdown.overrun) {
      const untilZero = clockValueAt(countdown, Date.now());
      overrunTimer = env.later(
        () => {
          countdown = { ...countdown, ms: 0, at: Date.now(), overrun: true };
          ctx.updateState('countdown', 'clock', countdown);
        },
        Math.max(0, untilZero),
      );
    }
  };

  const setPower = (target: 'on' | 'off' | 'standby') => {
    if (power === target) return;
    const transition: PowerStateValue = target === 'on' ? 'turning-on' : 'turning-off';
    power = transition;
    ctx.updateState('projector', 'power', { state: power });
    env.later(() => {
      if (power !== transition) return;
      power = target;
      ctx.updateState('projector', 'power', { state: power });
    }, POWER_TRANSITION_MS);
  };

  const tickMeters = () => {
    for (const [key, channel] of channels) {
      const target =
        channel.muted || channel.level === 0
          ? METER_FLOOR
          : Math.min(0, positionToDb(channel.level) - 18);
      channel.meter = stepMeter(channel.meter, target);
      ctx.publishTelemetry(key, 'meter', channel.meter);
    }
  };

  return {
    start(config) {
      channelCount = readNumber(config, 'channels', 6);
      sources = readNumber(config, 'sources', 4);
      meters = readBoolean(config, 'meters', true);
      for (let i = 1; i <= channelCount; i++) {
        const key = `ch${i}`;
        if (!channels.has(key)) {
          channels.set(key, { level: 0.75, muted: false, meter: [METER_FLOOR, METER_FLOOR] });
        }
      }
      for (const key of channels.keys()) {
        if (Number(key.slice(2)) > channelCount) channels.delete(key);
      }
      if (Number(program.slice(3)) > sources) program = 'src1';
      overrunTimer = undefined;

      ctx.setEntities(entities());
      for (const key of channels.keys()) reportChannel(key);
      reportSwitcher();
      ctx.updateState('projector', 'power', { state: power });
      reportCountdown();
      if (meters) env.every(tickMeters, 50);
      ctx.log('info', `Simulating ${channelCount} channels and ${sources} sources`);
    },

    handleCommand(command) {
      const { entity } = command;
      switch (command.capability) {
        case 'level':
        case 'mute': {
          const channel = channels.get(entity);
          if (!channel) throw new DriverError('unknown_entity', `No channel ${entity}`);
          if (command.capability === 'level') {
            const { value } = command.params;
            env.later(() => {
              channel.level = value;
              reportChannel(entity);
            });
          } else {
            const muted = command.action === 'toggle' ? !channel.muted : command.params.muted;
            env.later(() => {
              channel.muted = muted;
              reportChannel(entity);
            });
          }
          return;
        }
        case 'source-select': {
          const option = command.params.option;
          const index = Number(option.replace(/^src/, ''));
          if (!/^src\d+$/.test(option) || index < 1 || index > sources) {
            throw new DriverError('invalid_params', `No source "${option}"`);
          }
          env.later(() => {
            program = option;
            reportSwitcher();
          });
          return;
        }
        case 'power': {
          const target =
            command.action === 'toggle'
              ? power === 'on' || power === 'turning-on'
                ? 'off'
                : 'on'
              : command.params.state;
          env.later(() => setPower(target));
          return;
        }
        case 'clock': {
          const now = Date.now();
          const value = clockValueAt(countdown, now);
          const duration = countdown.durationMs ?? DEFAULT_COUNTDOWN_MS;
          switch (command.action) {
            case 'start':
              countdown = { ...countdown, ms: value, at: now, rate: -1 };
              break;
            case 'stop':
              countdown = { ...countdown, ms: value, at: now, rate: 0 };
              break;
            case 'reset':
              countdown = {
                kind: 'countdown',
                ms: duration,
                at: now,
                rate: 0,
                durationMs: duration,
              };
              break;
            case 'setDuration': {
              const ms = command.params.ms;
              countdown =
                countdown.rate === 0
                  ? { kind: 'countdown', ms, at: now, rate: 0, durationMs: ms }
                  : { ...countdown, durationMs: ms };
              break;
            }
          }
          env.later(reportCountdown);
          return;
        }
        default:
          throw new DriverError('unsupported', `The simulator cannot ${command.capability}`);
      }
    },
  };
};
