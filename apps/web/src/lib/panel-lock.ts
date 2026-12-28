import { variableKey, type PanelInfo, type VariableInfo } from '@enlighten/core';
import { api } from './api.ts';

/** The built-in device variables belong to. */
const SYSTEM_DEVICE_ID = 'enlighten';
const variableRef = (id: string) => `${SYSTEM_DEVICE_ID}/${variableKey(id)}`;

/** Something that can lock a panel: a variable or an entity with states to choose from. */
export interface LockSource {
  /** `<device id>/<entity key>`, which stays the same when a label changes. */
  ref: string;
  entityId: string;
  name: string;
  /** Its device; undefined for a variable. */
  device?: string;
  /** Goes by one of its options rather than on and off. */
  byOption: boolean;
  /** A choice variable's; another entity's are in its state. */
  options?: string[];
  /** What a variable was called before. */
  formerRefs: string[];
}

function fromVariable(v: VariableInfo): LockSource[] {
  if (v.type !== 'boolean' && v.type !== 'choice') return [];
  return [
    {
      ref: variableRef(v.id),
      entityId: v.entityId,
      name: v.name,
      byOption: v.type === 'choice',
      ...(v.type === 'choice' ? { options: v.options } : {}),
      formerRefs: v.formerIds.map(variableRef),
    },
  ];
}

/** Variables first, in their own order, then every device's entities. */
export async function loadLockSources(): Promise<LockSource[]> {
  const [{ entities }, variables] = await Promise.all([api.entities(), api.variables()]);
  return [
    ...variables.flatMap(fromVariable),
    ...entities
      .filter((e) => ['switch', 'power', 'source-select'].some((c) => e.capabilities.includes(c)))
      .map((e) => ({
        ref: `${e.deviceId}/${e.key}`,
        entityId: e.id,
        name: e.name ?? e.driverName ?? e.key,
        device: e.deviceLabel,
        byOption: !e.capabilities.includes('switch') && !e.capabilities.includes('power'),
        formerRefs: [],
      })),
  ];
}

export const findLockSource = (sources: LockSource[], ref: string) =>
  sources.find((s) => s.ref === ref) ?? sources.find((s) => s.formerRefs.includes(ref));

/** What locks a panel, in words. */
export function lockedBy(panel: PanelInfo, sources: LockSource[]): string {
  if (!panel.lock) return 'Lock not set';
  if (!panel.lock.when) return 'Never locks';
  const { entity, is } = panel.lock.when;
  const name = findLockSource(sources, entity)?.name ?? entity;
  return `Locks when ${name} is ${typeof is === 'string' ? is : is ? 'on' : 'off'}`;
}
