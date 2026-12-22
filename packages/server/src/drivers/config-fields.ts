/**
 * Gets the settings form of a driver with `dynamicConfig` that isn't running, which is always
 * the case when adding a device. The driver is loaded in a process of its own, like any other,
 * but never initialised: without settings from an admin it must not contact anything.
 */
import type { Logger } from '../logger.ts';
import { forkDriverHost } from './fork.ts';
import type { ChildMessage, ConfigFieldsOutcome, ParentMessage } from './ipc.ts';

const failed = (message: string): ConfigFieldsOutcome => ({
  ok: false,
  error: { code: 'unavailable', message },
});

export function askConfigFields(options: {
  driverEntry: string;
  log: Logger;
  timeoutMs?: number;
}): Promise<ConfigFieldsOutcome> {
  const { driverEntry, log, timeoutMs = 10_000 } = options;
  return new Promise((resolve) => {
    const child = forkDriverHost(log);
    const finish = (outcome: ConfigFieldsOutcome) => {
      clearTimeout(timer);
      resolve(outcome);
      child.kill('SIGKILL');
    };
    const timer = setTimeout(() => finish(failed('The driver did not answer')), timeoutMs);
    child.on('message', (message: ChildMessage) => {
      if (message.t === 'log') log[message.level](message.message);
      else if (message.t === 'config-fields-result') finish(message.result);
    });
    child.on('error', (error) => finish(failed(error.message)));
    child.once('exit', () => finish(failed('The driver process stopped')));
    const ask: ParentMessage = {
      t: 'config-fields',
      id: 1,
      load: { deviceId: 'new-device', driverEntry },
    };
    child.send(ask);
  });
}
