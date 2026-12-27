/** A driver that is connected while something listens on its port of this computer. */
import { connect, type Socket } from 'node:net';
import { defineDriver, type DriverManifest } from '@enlighten/core';

export const manifest: DriverManifest = {
  id: 'tcp-device',
  name: 'TCP device',
  version: '1.0.0',
  configFields: [{ type: 'number', id: 'port', label: 'Port', default: 1, min: 1, max: 65_535 }],
};

export default defineDriver({
  manifest,
  create(ctx) {
    let socket: Socket | undefined;
    return {
      async init(config) {
        const opened = connect(Number(config.port), '127.0.0.1');
        socket = opened;
        await new Promise<void>((resolve, reject) => {
          opened.once('connect', resolve);
          opened.on('error', reject);
        });
        opened.once('close', () => opened === socket && ctx.connectionLost('Closed'));
        ctx.setEntities([{ key: 'ch1', name: 'Channel 1', capabilities: { mute: {} } }]);
      },
      async destroy() {
        const old = socket;
        socket = undefined;
        old?.destroy();
      },
      async handleCommand() {},
    };
  },
});
