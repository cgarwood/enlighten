/**
 * Read-only check of the driver against a real Home Assistant. Sends no commands.
 *
 *   $env:HA_URL = "http://homeassistant.local:8123"
 *   $env:HA_TOKEN = Read-Host "Token"
 *   node drivers/homeassistant/scripts/live-check.ts
 *
 * Optional: HA_INCLUDE, HA_EXCLUDE, HA_LABEL (as in the device settings), HA_WATCH_SECONDS
 * (default 60), HA_REPORT (report path; default in the system temp folder).
 *
 * 1. Maps every state from `get_states` and validates each definition and state against the
 *    capability catalog, as the server would. Failures keep the raw Home Assistant state.
 * 2. Runs the real driver with a recording context and watches live updates for a while,
 *    validating everything it sends.
 *
 * The report never contains the token. It does contain entity names and states.
 */
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  validateCapabilityState,
  validateLocalEntityDefinition,
  type Availability,
  type DriverContext,
  type LocalEntityDefinition,
} from '@enlighten/core';
import { HassConnection } from '../src/connection.ts';
import { describeEntity, domainOf, type HassState } from '../src/entities.ts';
import { createHomeAssistantDriver } from '../src/index.ts';

const url = process.env.HA_URL ?? 'http://homeassistant.local:8123';
const token = process.env.HA_TOKEN ?? '';
const watchSeconds = Number(process.env.HA_WATCH_SECONDS ?? 60);
const reportPath = process.env.HA_REPORT ?? join(tmpdir(), 'enlighten-ha-live-report.json');

process.on('uncaughtException', (error) => {
  console.error(`Failed: ${error.message}`);
  process.exit(1);
});

if (!token) {
  console.error('Set HA_TOKEN first (see the top of this file).');
  process.exit(1);
}

const count = (map: Record<string, number>, key: string) => (map[key] = (map[key] ?? 0) + 1);

// --- 1. mapping every state ---------------------------------------------------------------

console.log(`Connecting to ${url} ...`);
const conn = await HassConnection.connect({
  url,
  token,
  allowSelfSigned: process.env.HA_SELF_SIGNED === '1',
  timeoutMs: 10_000,
  pingIntervalMs: 60_000,
  onClose: (reason) => console.error(`Mapping connection closed: ${reason}`),
});
const states = await conn.request<HassState[]>({ type: 'get_states' });
conn.close();
console.log(`Home Assistant ${conn.haVersion}: ${states.length} states`);

const mapping = {
  supported: 0,
  unsupportedByDomain: {} as Record<string, number>,
  byDomain: {} as Record<string, number>,
  capabilityCombos: {} as Record<string, number>,
  unavailable: 0,
  noStateReported: [] as string[],
  failures: [] as { entityId: string; error: string; raw: HassState }[],
};

for (const raw of states) {
  const domain = domainOf(raw.entity_id);
  let description;
  try {
    description = describeEntity(raw, url);
  } catch (error) {
    mapping.failures.push({ entityId: raw.entity_id, error: `threw: ${String(error)}`, raw });
    continue;
  }
  if (!description) {
    count(mapping.unsupportedByDomain, domain);
    continue;
  }
  mapping.supported++;
  count(mapping.byDomain, domain);
  const caps = Object.keys(description.definition.capabilities).sort().join('+');
  count(mapping.capabilityCombos, `${domain}: ${caps}`);
  if (!description.availability.online) mapping.unavailable++;
  else if (description.states.length === 0) mapping.noStateReported.push(raw.entity_id);

  const definition = validateLocalEntityDefinition(description.definition);
  if (!definition.ok) {
    mapping.failures.push({ entityId: raw.entity_id, error: definition.error, raw });
  }
  for (const update of description.states) {
    const result = validateCapabilityState(update.capability, update.state);
    if (!result.ok) {
      mapping.failures.push({
        entityId: raw.entity_id,
        error: `${update.capability}: ${result.error}`,
        raw,
      });
    }
  }
}
console.log(
  `Mapped ${mapping.supported} supported entities; ${mapping.failures.length} failed validation`,
);

// --- 2. the real driver, watching live --------------------------------------------------------

const live = {
  statuses: [] as string[],
  logs: [] as string[],
  lost: [] as string[],
  setEntitiesCalls: 0,
  entityCount: 0,
  invalidEntities: [] as string[],
  stateUpdates: 0,
  updatesAfterConnect: {} as Record<string, number>,
  invalidStates: [] as string[],
  offline: {} as Record<string, Availability>,
  connectMs: 0,
};
let connected = false;

const ctx: DriverContext = {
  deviceId: 'live-check',
  log: (level, message) => live.logs.push(`${level}: ${message}`),
  updateStatus: (status, message) => live.statuses.push(message ? `${status}: ${message}` : status),
  setEntities: (entities: LocalEntityDefinition[]) => {
    live.setEntitiesCalls++;
    live.entityCount = entities.length;
    for (const entity of entities) {
      const result = validateLocalEntityDefinition(entity);
      if (!result.ok) live.invalidEntities.push(`${entity.key}: ${result.error}`);
    }
  },
  updateState: (key, capability, state) => {
    live.stateUpdates++;
    if (connected) count(live.updatesAfterConnect, `${key} ${capability}`);
    const result = validateCapabilityState(capability, state);
    if (!result.ok) live.invalidStates.push(`${key} ${capability}: ${result.error}`);
  },
  setEntityAvailability: (key, availability) => {
    if (availability.online) delete live.offline[key];
    else live.offline[key] = availability;
  },
  publishTelemetry: () => {},
  emitEvent: () => {},
  saveConfig: () => {},
  connectionLost: (reason) => live.lost.push(reason),
};

const driver = createHomeAssistantDriver().create(ctx);
const started = Date.now();
await driver.init(
  {
    url,
    include: process.env.HA_INCLUDE ?? '',
    exclude: process.env.HA_EXCLUDE ?? '',
    label: process.env.HA_LABEL ?? '',
    allowSelfSigned: process.env.HA_SELF_SIGNED === '1',
  },
  { token },
);
live.connectMs = Date.now() - started;
connected = true;
console.log(
  `Driver connected in ${live.connectMs} ms with ${live.entityCount} entities. ` +
    `Watching for ${watchSeconds} s; change things in Home Assistant now if you like.`,
);

await new Promise((resolve) => setTimeout(resolve, watchSeconds * 1000));
await driver.destroy();

const busiest = Object.entries(live.updatesAfterConnect)
  .sort((a, b) => b[1] - a[1])
  .slice(0, 25);

writeFileSync(
  reportPath,
  JSON.stringify(
    {
      haVersion: conn.haVersion,
      totalStates: states.length,
      mapping,
      live: { ...live, offline: Object.keys(live.offline).length, busiest },
    },
    null,
    2,
  ),
);
console.log(
  `Done: ${live.invalidEntities.length + live.invalidStates.length} invalid messages from the ` +
    `driver, ${live.lost.length} connection losses.\nReport: ${reportPath}`,
);
process.exit(0);
