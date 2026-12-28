import { describe, expect, it } from 'vitest';
import type { EntityId, EntitySnapshot, EntityState } from '@enlighten/core';
import { healthCounts, onNow, pressOf, running, stateText, underway } from './summary.ts';

const snap = (
  key: string,
  state: EntityState,
  capabilities: Record<string, object> = {},
  online = true,
): EntitySnapshot =>
  ({
    definition: {
      id: `demo/main/d/${key}` as EntityId,
      deviceId: 'd',
      key,
      name: key[0]!.toUpperCase() + key.slice(1),
      capabilities,
    },
    state,
    availability: { online, reason: online ? null : 'Device offline' },
  }) as unknown as EntitySnapshot;

describe('the building overview', () => {
  it('counts devices by health, preferring live statuses', () => {
    const room = {
      devices: [
        { id: 'a', status: 'ok' as const },
        { id: 'b', status: 'ok' as const },
        { id: 'c', status: 'disabled' as const },
        { id: 'd', status: 'connecting' as const },
        { id: 'e', status: 'connection_failure' as const, condition: 'off' as const },
        { id: 'f', status: 'connecting' as const, condition: 'problem' as const },
        { id: 'g', status: 'connecting' as const, condition: 'starting' as const },
      ],
    };
    const live = new Map([['b', { status: 'connection_failure' as const }]]);
    expect(healthCounts(room as never, live)).toEqual({
      online: 1,
      warning: 1,
      starting: 1,
      offline: 2,
      off: 1,
      disabled: 1,
    });
  });

  it('lists what is on, by name, and what is running', () => {
    const entities = new Map(
      [
        snap('projector', { power: { state: 'turning-on' } }),
        snap('amp', { switch: { on: true } }),
        snap('lights', { switch: { on: false } }),
        snap('script', { run: { state: 'running' } } as never),
        snap('other', { run: { state: 'idle' } } as never),
      ].map((s) => [s.definition.id, s]),
    );
    const ids = [...entities.keys()];
    expect(onNow({ entities: ids }, entities).map((s) => s.definition.key)).toEqual([
      'amp',
      'projector',
    ]);
    expect(running({ routines: ids }, entities).map((s) => s.definition.key)).toEqual(['script']);
  });

  it('lists only checklists being worked through', () => {
    const entities = new Map(
      [
        snap('untouched', { checklist: { done: 0, total: 7, complete: false } } as never),
        snap('started', { checklist: { done: 3, total: 7, complete: false } } as never),
        snap('finished', { checklist: { done: 7, total: 7, complete: true } } as never),
      ].map((s) => [s.definition.id, s]),
    );
    const checklists = [...entities.keys()];
    expect(underway({ checklists }, entities).map((s) => s.definition.key)).toEqual(['started']);
  });

  it('knows what a quick action sends and says states plainly', () => {
    expect(pressOf(snap('s', {}, { run: {}, switch: {} }))).toEqual({
      capability: 'run',
      action: 'start',
    });
    expect(pressOf(snap('s', {}, { power: {} }))).toEqual({
      capability: 'power',
      action: 'toggle',
    });
    expect(pressOf(snap('s', {}, { level: {} }))).toBeUndefined();
    expect(stateText(snap('p', { power: { state: 'turning-on' } }))).toBe('Turning on');
    expect(stateText(snap('m', { mute: { muted: true } }))).toBe('Muted');
    expect(stateText(snap('m', { mute: { muted: true } }, {}, false))).toBe('Device offline');
  });
});
