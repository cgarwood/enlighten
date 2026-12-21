/**
 * The `roku` profile: a Roku TV with the entities drivers/roku gives a real one (the shared TV
 * layout from core's tv.ts):
 *
 * - `tv`: power, source-select of inputs (`hdmi1` "ProPresenter", `hdmi2`, `av1`, `tuner`),
 *   remote with Roku's keys
 * - `apps`: source-select of apps plus `home`
 *
 * Like a real Roku TV, nothing is selected while it is off, an app on screen deselects the
 * input, and the input keys turn it on.
 */
import { DriverError, TV_ENTITY, TV_HOME_OPTION, tvEntities } from '@enlighten/core';
import { readBoolean, unknownEntity, unsupported, type ProfileFactory } from './shared.ts';

const INPUTS = [
  { id: 'hdmi1', label: 'ProPresenter' },
  { id: 'hdmi2', label: 'HDMI 2' },
  { id: 'av1', label: 'AV' },
  { id: 'tuner', label: 'Live TV' },
];
const APPS = [
  { id: '12', label: 'Netflix' },
  { id: '837', label: 'YouTube' },
  { id: '2285', label: 'Hulu' },
];
/** The keys drivers/roku offers on a Roku TV that can find its remote. */
const KEYS = [
  'power',
  'power-on',
  'power-off',
  'home',
  'back',
  'info',
  'search',
  'up',
  'down',
  'left',
  'right',
  'select',
  'enter',
  'backspace',
  'play-pause',
  'rewind',
  'fast-forward',
  'replay',
  'volume-up',
  'volume-down',
  'mute',
  'channel-up',
  'channel-down',
  'find-remote',
];
const POWER_KEYS = new Set(['power', 'power-on', 'power-off']);

export const rokuProfile: ProfileFactory = (env) => {
  const { ctx } = env;
  let on = false;
  /** An input id, an app id, or `home`. */
  let showing = 'hdmi1';
  let withApps = true;

  const publish = () => {
    ctx.updateState(TV_ENTITY.tv, 'power', { state: on ? 'on' : 'off' });
    ctx.updateState(TV_ENTITY.tv, 'source-select', {
      selected: on && INPUTS.some((i) => i.id === showing) ? showing : null,
      options: INPUTS,
    });
    if (withApps) {
      const app = showing === TV_HOME_OPTION || APPS.some((a) => a.id === showing);
      ctx.updateState(TV_ENTITY.apps, 'source-select', {
        selected: on && app ? showing : null,
        options: [{ id: TV_HOME_OPTION, label: 'Home' }, ...APPS],
      });
    }
  };

  const show = (what: string, wake = false) =>
    env.later(() => {
      if (wake) on = true;
      if (on) showing = what;
      publish();
    });

  return {
    start(config) {
      withApps = readBoolean(config, 'apps', true);
      ctx.setEntities(tvEntities({ remoteKeys: KEYS, apps: withApps }));
      publish();
      ctx.log('info', 'Simulating a Roku TV');
    },

    handleCommand(command) {
      if (command.entity !== TV_ENTITY.tv && command.entity !== TV_ENTITY.apps) {
        throw unknownEntity(command.entity);
      }
      switch (command.capability) {
        case 'power': {
          if (command.entity !== TV_ENTITY.tv) throw unsupported(command);
          const next = command.action === 'toggle' ? !on : command.params.state === 'on';
          env.later(() => {
            on = next;
            publish();
          }, 1_000);
          return;
        }
        case 'source-select': {
          const { option } = command.params;
          if (command.entity === TV_ENTITY.tv) {
            if (!INPUTS.some((i) => i.id === option)) {
              throw new DriverError('invalid_params', `The TV has no input "${option}"`);
            }
            show(option, true); // Roku's input keys wake the TV
          } else {
            if (!withApps) throw unknownEntity(command.entity);
            if (option !== TV_HOME_OPTION && !APPS.some((a) => a.id === option)) {
              throw new DriverError('invalid_params', `No app "${option}" is installed`);
            }
            show(option);
          }
          return;
        }
        case 'remote': {
          if (command.entity !== TV_ENTITY.tv) throw unsupported(command);
          const { key } = command.params;
          if (!KEYS.includes(key)) {
            throw new DriverError('invalid_params', `This Roku has no "${key}" key`);
          }
          if (key === 'home') show(TV_HOME_OPTION);
          else if (POWER_KEYS.has(key)) {
            const next = key === 'power' ? !on : key === 'power-on';
            env.later(() => {
              on = next;
              publish();
            }, 1_000);
          }
          return;
        }
        default:
          throw unsupported(command);
      }
    },
  };
};
