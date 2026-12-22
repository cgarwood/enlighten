/**
 * A driver that works as a hosted Companion module would: its settings form comes from its code,
 * and it connects by itself some time after `init`. The entity's mute stands in for the device:
 * sending `mute.set` with `muted: true` makes it lose the connection for a moment.
 */
import { defineDriver, type ConfigField } from '@enlighten/core';

const FIELDS: ConfigField[] = [
  { type: 'static-text', id: 'info', label: 'About', value: 'Made by the driver itself' },
  { type: 'textinput', id: 'host', label: 'IP address', minLength: 1 },
  { type: 'number', id: 'delay', label: 'Connects after (ms)', default: 20, min: 0, max: 60_000 },
  { type: 'secret-text', id: 'password', label: 'Password' },
];

export const manifest = {
  id: 'self-connecting',
  name: 'Self-connecting',
  version: '1.0.0',
  description: 'For tests.',
  configFields: [],
  dynamicConfig: true,
  managesConnection: true,
};

export default defineDriver({
  manifest,
  create(ctx) {
    let timer: NodeJS.Timeout | undefined;
    let initialised = false;
    let delay = 0;
    const connect = () => {
      ctx.updateStatus('connecting');
      timer = setTimeout(() => {
        ctx.updateStatus('ok');
        ctx.updateState('ch1', 'mute', { muted: false });
      }, delay);
    };
    return {
      // Says whether init ran, so a test can tell which process answered.
      getConfigFields: async () =>
        FIELDS.map((f) => (f.id === 'info' && initialised ? { ...f, label: 'Running' } : f)),
      async init(config) {
        initialised = true;
        delay = Number(config.delay);
        ctx.setEntities([{ key: 'ch1', name: 'Channel 1', capabilities: { mute: {} } }]);
        connect();
      },
      async destroy() {
        clearTimeout(timer);
        ctx.updateStatus('disconnected');
      },
      async handleCommand() {
        ctx.updateStatus('disconnected', 'Lost it');
        timer = setTimeout(connect, 50);
      },
    };
  },
});
