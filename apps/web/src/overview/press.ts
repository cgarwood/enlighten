/** Quick actions: pressing one, and how that is going. */
import type { EntitySnapshot } from '@enlighten/core';
import { failureFor, live, pendingFor, sendCommand } from '../lib/live.ts';
import { pressOf } from './summary.ts';

const snapshot = (id: string) => live.entities.get(id) as EntitySnapshot | undefined;

export function press(entityId: string) {
  const target = snapshot(entityId);
  const how = pressOf(target);
  if (!how) return;
  sendCommand({ entityId, capability: how.capability, action: how.action, params: {} } as never);
}
export const busy = (entityId: string) => {
  const how = pressOf(snapshot(entityId));
  return (
    (how && pendingFor(entityId, how.capability) !== undefined) ||
    snapshot(entityId)?.state.run?.state === 'running'
  );
};
export const failed = (entityId: string) => {
  const how = pressOf(snapshot(entityId));
  return how ? failureFor(entityId, how.capability)?.message : undefined;
};
