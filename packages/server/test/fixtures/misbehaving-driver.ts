/**
 * A driver for supervisor tests. Its config decides how it misbehaves:
 * - mode "normal": one entity with mute; toggling it reports the new state
 * - mode "crash-on-command": the process dies when it receives a command
 * - mode "hang-on-command": the event loop blocks forever, so heartbeats stop
 * - mode "crash-on-start": the process dies straight away, every time
 */
import { defineDriver } from '@enlighten/core';

export default defineDriver({
  manifest: { id: 'misbehaving', name: 'Misbehaving', version: '1.0.0', configFields: [] },
  create(ctx) {
    let muted = false;
    let mode = 'normal';
    return {
      async init(config) {
        mode = String(config.mode ?? 'normal');
        if (mode === 'crash-on-start') process.exit(3);
        ctx.setEntities([{ key: 'ch1', name: 'Channel 1', capabilities: { mute: {} } }]);
        ctx.updateState('ch1', 'mute', { muted });
      },
      async destroy() {},
      async handleCommand() {
        if (mode === 'crash-on-command') {
          // Thrown outside the command call, so nothing catches it: a real crash.
          setImmediate(() => {
            throw new Error('boom');
          });
          return;
        }
        if (mode === 'hang-on-command') for (;;);
        muted = !muted;
        ctx.updateState('ch1', 'mute', { muted });
      },
    };
  },
});
