/**
 * The `atem` profile: a one-M/E Blackmagic ATEM with the same entity keys, names and
 * capabilities as drivers/atem.
 *
 * - `me1-program`, `me1-preview`: source-select over `in-<ATEM input id>`
 * - `me1-cut` (swaps program and preview), `me1-auto` (swaps them after a one-second mix)
 */
import { DriverError } from '@enlighten/core';
import { unknownEntity, unsupported, type ProfileFactory } from './shared.ts';

const AUTO_MS = 1_000;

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

export const atemProfile: ProfileFactory = (env) => {
  const { ctx } = env;
  let program = 'in-1';
  let preview = 'in-2';
  let inTransition = false;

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
      ]);
      publish();
      ctx.log('info', 'Simulating an ATEM with 1 M/E');
    },

    handleCommand(command) {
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
