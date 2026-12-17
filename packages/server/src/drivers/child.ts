/**
 * Entry point of a driver's child process. The server forks this file once per device.
 * It wires the driver host to Node's IPC channel and makes sure the process ends when the
 * server goes away or the driver crashes.
 */
import type { Driver } from '@enlighten/core';
import { DriverHost } from './host.ts';
import type { ChildMessage, ParentMessage } from './ipc.ts';

if (!process.send) {
  console.error('child.ts must be started by the Enlighten server with an IPC channel');
  process.exit(1);
}

const send = (message: ChildMessage): void => {
  if (process.connected) process.send?.(message);
};

const host = new DriverHost({
  send,
  load: async (entry) => {
    const module = (await import(entry)) as { default?: Driver };
    if (!module.default?.manifest || typeof module.default.create !== 'function') {
      throw new Error(`${entry} does not export a driver as default`);
    }
    return module.default;
  },
  onStopped: () => process.disconnect(),
});

process.on('message', (message: ParentMessage) => {
  void host.handle(message);
});

// The server went away: nothing left to report to.
process.on('disconnect', () => process.exit(0));

const crash = (kind: string) => (error: unknown) => {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
  send({ t: 'log', level: 'error', message: `${kind}: ${message}` });
  // Give the log message a moment to reach the server, then exit so it restarts us.
  setTimeout(() => process.exit(1), 50);
};
process.on('uncaughtException', crash('Uncaught exception'));
process.on('unhandledRejection', crash('Unhandled rejection'));
