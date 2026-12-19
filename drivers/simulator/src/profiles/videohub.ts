/**
 * The `videohub` profile: a Blackmagic Videohub router with the same entity keys, names and
 * capabilities as drivers/videohub.
 *
 * - `out-<n>`: source-select over `in-<n>`, labelled as on the router
 *
 * "Locked output" takes one output offline, as if another user had locked it on the router.
 */
import { DriverError } from '@enlighten/core';
import { readNumber, type ProfileFactory } from './shared.ts';

const INPUT_LABELS = [
  'Camera 1',
  'Camera 2',
  'Camera 3',
  'ProPresenter Screens',
  'ProPresenter LED',
  'ATEM PGM',
  'ATEM Multiview',
  'Stage PC',
  'Stream Graphics',
  'Kids Theater',
  'Apple TV',
  'Color Bars',
];
const OUTPUT_LABELS = [
  'Side screens',
  'LED wall',
  'Lobby TV',
  'Stream',
  'Stage confidence',
  'Kids Theater',
  'Recorder',
  'ATEM In 6',
];
/** Each output's starting input (1-based). */
const START_ROUTES = [4, 5, 6, 6, 4, 6, 6, 12];

export const videohubProfile: ProfileFactory = (env) => {
  const { ctx } = env;
  let inputs = 12;
  let outputs = 8;
  let locked = 0;
  const routes = new Map<number, number>();

  const options = () =>
    Array.from({ length: inputs }, (_, i) => ({
      id: `in-${i + 1}`,
      label: INPUT_LABELS[i] ?? `Input ${i + 1}`,
    }));

  const publishRoute = (output: number, opts = options()) => {
    const input = routes.get(output);
    ctx.updateState(`out-${output}`, 'source-select', {
      selected: input === undefined ? null : `in-${input}`,
      options: opts,
    });
  };

  return {
    start(config) {
      inputs = readNumber(config, 'routerInputs', 12);
      outputs = readNumber(config, 'routerOutputs', 8);
      locked = readNumber(config, 'lockedOutput', 0);
      for (let o = 1; o <= outputs; o++) {
        const current = routes.get(o);
        if (current === undefined || current > inputs) {
          const start = START_ROUTES[o - 1] ?? 1;
          routes.set(o, start <= inputs ? start : 1);
        }
      }
      ctx.setEntities(
        Array.from({ length: outputs }, (_, i) => ({
          key: `out-${i + 1}`,
          name: OUTPUT_LABELS[i] ?? `Output ${i + 1}`,
          capabilities: { 'source-select': {} },
        })),
      );
      const opts = options();
      for (let o = 1; o <= outputs; o++) {
        publishRoute(o, opts);
        ctx.setEntityAvailability(
          `out-${o}`,
          o === locked
            ? { online: false, reason: 'Locked on the router by another user' }
            : { online: true },
        );
      }
      ctx.log('info', `Simulating a ${inputs}x${outputs} Videohub`);
    },

    handleCommand(command) {
      if (command.capability !== 'source-select') {
        throw new DriverError('unsupported', 'A Videohub output can only select a source');
      }
      const output = Number(/^out-(\d+)$/.exec(command.entity)?.[1]);
      const input = Number(/^in-(\d+)$/.exec(command.params.option)?.[1]);
      if (!(output >= 1 && output <= outputs)) {
        throw new DriverError('unknown_entity', `No output "${command.entity}"`);
      }
      if (!(input >= 1 && input <= inputs)) {
        throw new DriverError('invalid_params', `No input "${command.params.option}"`);
      }
      if (output === locked) {
        throw new DriverError('unavailable', 'This output is locked by another user');
      }
      env.later(() => {
        routes.set(output, input);
        publishRoute(output);
      });
    },
  };
};
