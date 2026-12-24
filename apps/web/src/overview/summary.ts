/**
 * What the building overview says about a room, from its devices' statuses and its entities'
 * live state. Kept apart from the page so it can be tested.
 */
import type { DeviceStatus, EntitySnapshot, OverviewRoom } from '@enlighten/core';

export type Health = 'online' | 'warning' | 'offline' | 'disabled';

/** How a device status counts on the overview. */
export function healthOf(status: DeviceStatus): Health {
  if (status === 'ok') return 'online';
  if (status === 'disabled') return 'disabled';
  if (status === 'connecting' || status === 'unknown_warning') return 'warning';
  return 'offline';
}

export interface HealthCounts {
  online: number;
  warning: number;
  offline: number;
  disabled: number;
}

/** A room's devices by health, with live statuses where the connection has them. */
export function healthCounts(
  room: Pick<OverviewRoom, 'devices'>,
  live: ReadonlyMap<string, { status: DeviceStatus }>,
): HealthCounts {
  const counts: HealthCounts = { online: 0, warning: 0, offline: 0, disabled: 0 };
  for (const device of room.devices) {
    counts[healthOf(live.get(device.id)?.status ?? device.status)]++;
  }
  return counts;
}

/** Whether an entity is on: power on (or turning on), or a switch that is on. */
export function isOn(snapshot: EntitySnapshot | undefined): boolean {
  if (!snapshot) return false;
  const { power, switch: sw } = snapshot.state;
  if (power) return power.state === 'on' || power.state === 'turning-on';
  return sw?.on === true;
}

/** The room's entities that are on, by name. */
export function onNow(
  room: Pick<OverviewRoom, 'entities'>,
  entities: ReadonlyMap<string, EntitySnapshot>,
): EntitySnapshot[] {
  return room.entities
    .map((id) => entities.get(id))
    .filter((s): s is EntitySnapshot => isOn(s))
    .sort((a, b) => a.definition.name.localeCompare(b.definition.name));
}

/** Scripts and automations of the room that are running now. */
export function running(
  room: Pick<OverviewRoom, 'routines'>,
  entities: ReadonlyMap<string, EntitySnapshot>,
): EntitySnapshot[] {
  return room.routines
    .map((id) => entities.get(id))
    .filter((s): s is EntitySnapshot => s?.state.run?.state === 'running');
}

/** What pressing a quick action sends, by what its entity can do; undefined if nothing. */
export function pressOf(
  snapshot: EntitySnapshot | undefined,
): { capability: 'run' | 'trigger' | 'switch' | 'power'; action: string } | undefined {
  const caps = snapshot?.definition.capabilities ?? {};
  if ('run' in caps) return { capability: 'run', action: 'start' };
  if ('trigger' in caps) return { capability: 'trigger', action: 'fire' };
  if ('switch' in caps) return { capability: 'switch', action: 'toggle' };
  if ('power' in caps) return { capability: 'power', action: 'toggle' };
  return undefined;
}

/** A short state for people: "On", "Off", "Muted", "Running", a level, a selected source... */
export function stateText(snapshot: EntitySnapshot | undefined): string {
  if (!snapshot) return '';
  const s = snapshot.state;
  if (!snapshot.availability.online) return snapshot.availability.reason ?? 'Offline';
  if (s.power) return s.power.state.replace('-', ' ').replace(/^./, (c) => c.toUpperCase());
  if (s.switch) return s.switch.on ? 'On' : 'Off';
  if (s.run) return s.run.state === 'running' ? 'Running' : '';
  if (s.checklist) return `${s.checklist.done} of ${s.checklist.total}`;
  if (s.mute) return s.mute.muted ? 'Muted' : 'Live';
  if (s['source-select']) {
    const sel = s['source-select'];
    return sel.options.find((o) => o.id === sel.selected)?.label ?? sel.selected ?? '';
  }
  if (s.transport) return s.transport.state;
  if (s.status) return s.status.value;
  if (s.sensor) return String(s.sensor.value ?? '');
  if (s.level) return `${Math.round(s.level.value * 100)}%`;
  return '';
}
