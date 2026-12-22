/**
 * Runs in a 2.x module's process: hosts the module's class with Bitfocus's own library and speaks
 * the messages of a 1.x module, so that `process.ts` needs to know only those.
 */
import { pathToFileURL } from 'node:url';
import type {
  ExecuteActionMessage,
  HostToModuleEventsV0,
  InitMessage,
  ModuleToHostEventsV0,
  UpdateFeedbackInstancesMessage,
} from '@companion-module/base-v1/dist/host-api/api.js';
import { IpcWrapper } from '@companion-module/base-v1/dist/host-api/ipc-wrapper.js';
import type { ModuleToHostEventsInit } from '@companion-module/base-v1/dist/host-api/versions.js';
import {
  InstanceWrapper,
  registerLoggingSink,
  type ModuleHostContext,
} from '@companion-module/host';
import { readFileSync } from 'node:fs';

const { MODULE_ENTRY, MODULE_MANIFEST, CONNECTION_ID, VERIFICATION_TOKEN } = process.env;
if (!MODULE_ENTRY || !MODULE_MANIFEST || !CONNECTION_ID || !VERIFICATION_TOKEN || !process.send) {
  throw new Error('runner-v2.ts must be started by the module host');
}
const { runtime } = JSON.parse(readFileSync(MODULE_MANIFEST, 'utf8')) as {
  runtime: { apiVersion: string };
};

// The module's messages carry whatever its own version of the library allows; the driver checks
// what it uses. Hence the casts to the 1.x types.
const loaded = Promise.withResolvers<InstanceWrapper<never>>();
loaded.promise.catch(() => {});
let upgradeScripts: unknown[] = [];

const ipc = new IpcWrapper<ModuleToHostEventsV0 & ModuleToHostEventsInit, HostToModuleEventsV0>(
  {
    init: async (message: InitMessage) =>
      (await loaded.promise).init({ ...message, lastUpgradeIndex: upgradeScripts.length - 1 }),
    destroy: async () => (await loaded.promise).destroy(),
    getConfigFields: async () => ({
      fields: (await (await loaded.promise).getConfigFields()) as unknown,
    }),
    executeAction: async ({ action, surfaceId }: ExecuteActionMessage) => {
      const result = await (
        await loaded.promise
      ).executeActionWithSignal(action as never, surfaceId, new AbortController().signal);
      return {
        success: result.success,
        errorMessage: result.success ? undefined : result.errorMessage,
      };
    },
    updateFeedbacks: async ({ feedbacks }: UpdateFeedbackInstancesMessage) =>
      (await loaded.promise).updateFeedbacks(feedbacks as never),
  } satisfies Partial<Record<keyof HostToModuleEventsV0, unknown>> as never,
  (message) => {
    if (process.connected) process.send!(message);
  },
  5_000,
);
process.on('message', (message) => ipc.receivedMessage(message as never));

registerLoggingSink((_source, level, message) =>
  ipc.sendWithNoCb('log-message', { level: level as never, message }),
);

const host: ModuleHostContext<unknown, unknown> = {
  setStatus: (status, message) =>
    ipc.sendWithNoCb('set-status', { status: status as never, message }),
  setActionDefinitions: (actions) =>
    ipc.sendWithNoCb('setActionDefinitions', { actions: actions as never }),
  setFeedbackDefinitions: (feedbacks) =>
    ipc.sendWithNoCb('setFeedbackDefinitions', { feedbacks: feedbacks as never }),
  setVariableDefinitions: (variables, newValues) =>
    ipc.sendWithNoCb('setVariableDefinitions', { variables, newValues: newValues as never }),
  setVariableValues: (newValues) =>
    ipc.sendWithNoCb('setVariableValues', { newValues: newValues as never }),
  updateFeedbackValues: (values) =>
    ipc.sendWithNoCb('updateFeedbackValues', { values: values as never }),
  setPresetDefinitions: () => {},
  setCompositeElementDefinitions: () => {},
  saveConfig: (config, secrets) => ipc.sendWithNoCb('saveConfig', { config, secrets } as never),
  sendOSC: (address, port, path) =>
    ipc.sendWithNoCb('send-osc', { host: address, port, path, args: [] }),
  recordAction: () => {},
  setCustomVariable: (controlId, customVariableId) =>
    ipc.sendWithNoCb('setCustomVariable', { controlId, customVariableId, value: '' }),
  sharedUdpSocketJoin: (message) => ipc.sendWithCb('sharedUdpSocketJoin', message),
  sharedUdpSocketLeave: async () => {},
  sharedUdpSocketSend: async () => {},
};

await ipc.sendWithCb('register', {
  apiVersion: runtime.apiVersion,
  connectionId: CONNECTION_ID,
  verificationToken: VERIFICATION_TOKEN,
});
const exported = (await import(pathToFileURL(MODULE_ENTRY).href)) as Record<string, unknown>;
// A CommonJS module's exports arrive as the default export.
const inner = exported.default as Record<string, unknown> | undefined;
const factory = typeof inner === 'function' ? inner : inner?.default;
if (typeof factory !== 'function') throw new Error('The module exports no class to run');
upgradeScripts = (exported.UpgradeScripts ?? inner?.UpgradeScripts ?? []) as unknown[];
loaded.resolve(
  new InstanceWrapper<never>(
    CONNECTION_ID,
    host as never,
    factory as never,
    upgradeScripts as never,
    runtime.apiVersion,
  ),
);
