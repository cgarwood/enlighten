/** Shared by the driver tests: a recording driver context and small helpers. */
import type { DriverContext, LocalCommand, LocalEntityDefinition } from '@enlighten/core';

export function recordingContext() {
  const record = {
    entities: [] as LocalEntityDefinition[],
    entityCalls: 0,
    state: new Map<string, unknown>(),
    statuses: [] as string[],
    logs: [] as string[],
    lost: [] as string[],
  };
  const ctx: DriverContext = {
    deviceId: 'pp',
    log: (level, message) => record.logs.push(`${level}: ${message}`),
    updateStatus: (status, message) =>
      record.statuses.push(message ? `${status}: ${message}` : status),
    setEntities: (entities) => {
      record.entities = entities;
      record.entityCalls++;
    },
    updateState: (key, capability, state) => record.state.set(`${key}/${capability}`, state),
    setEntityAvailability: () => {},
    publishTelemetry: () => {},
    emitEvent: () => {},
    connectionLost: (reason) => record.lost.push(reason),
  };
  return { ctx, record };
}

export async function eventually(check: () => void, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      check();
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((r) => setTimeout(r, 10));
    }
  }
}

export const command = (c: Omit<LocalCommand, 'params'> & { params?: object }) =>
  ({ params: {}, ...c }) as LocalCommand;
