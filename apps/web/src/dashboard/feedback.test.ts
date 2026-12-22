import { effectScope, reactive } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntityId } from '@enlighten/core';

const fake = vi.hoisted(() => ({ live: undefined as unknown as FakeLive }));
interface FakeLive {
  entities: Map<string, { definition: { name: string }; state: Record<string, unknown> }>;
  pending: Map<string, { commandId: string }>;
  failures: Map<string, { commandId: string; message: string }>;
}
vi.mock('../lib/live.ts', () => ({
  get live() {
    return fake.live;
  },
  pendingFor: (id: string, capability: string) => fake.live.pending.get(`${id}#${capability}`),
  failureFor: (id: string, capability: string) => fake.live.failures.get(`${id}#${capability}`),
  serverNow: () => Date.now(),
}));
const { confirmationOf, useFeedback } = await import('./feedback.ts');

const PROJECTOR = 's/r/d/projector' as EntityId;
const SCRIPT = 's/r/d/script' as EntityId;
const power = (commandId: string) => ({
  entityId: PROJECTOR,
  capability: 'power' as const,
  commandId,
});

describe('button feedback', () => {
  const scope = () => effectScope();
  let running: ReturnType<typeof scope>;
  let feedback: ReturnType<typeof useFeedback>;
  const entity = (name: string, state = {}) => ({ definition: { name }, state });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('window', globalThis);
    fake.live = reactive({
      entities: new Map([
        [PROJECTOR as string, entity('Projector')],
        [SCRIPT as string, entity('Room off')],
      ]),
      pending: new Map(),
      failures: new Map(),
    }) as FakeLive;
    running = scope();
    feedback = running.run(() => useFeedback())!;
  });
  afterEach(() => {
    running.stop();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('is pending only for its own command', () => {
    fake.live.pending.set(`${PROJECTOR}#power`, { commandId: 'c1' });
    feedback.follow([power('c1')]);
    expect(feedback.pending.value).toBe(true);
    // Another control's command took over.
    fake.live.pending.set(`${PROJECTOR}#power`, { commandId: 'c2' });
    expect(feedback.pending.value).toBe(false);
    fake.live.failures.set(`${PROJECTOR}#power`, { commandId: 'c2', message: 'No' });
    expect(feedback.failure.value).toBeUndefined();
  });

  it('shows why it failed for a while, naming the device when there were several', () => {
    feedback.follow([power('c1'), { entityId: SCRIPT, capability: 'run', commandId: 'c2' }]);
    fake.live.failures.set(`${PROJECTOR}#power`, { commandId: 'c1', message: 'Offline' });
    expect(feedback.failure.value).toBe('Projector: Offline');
    vi.advanceTimersByTime(10_000);
    expect(feedback.failure.value).toBeUndefined();
  });

  it('keeps saying it failed after the reason has gone', () => {
    fake.live.pending.set(`${PROJECTOR}#power`, { commandId: 'c1' });
    expect(feedback.outcome.value).toBeUndefined();
    feedback.follow([power('c1')]);
    expect(feedback.outcome.value).toBe('sending');
    fake.live.pending.clear();
    fake.live.failures.set(`${PROJECTOR}#power`, { commandId: 'c1', message: 'Offline' });
    expect(feedback.outcome.value).toBe('failed');
    fake.live.failures.clear();
    vi.advanceTimersByTime(10_000);
    expect(feedback.outcome.value).toBe('failed');

    feedback.follow([power('c2')]);
    expect(feedback.outcome.value).toBe('done');
  });

  it('takes the asked-for state as confirmation, not just any', () => {
    const full = confirmationOf('level.set', { value: 1 })!;
    expect([full({ value: 0.4 }), full({ value: 0.998 })]).toEqual([false, true]);
    const on = confirmationOf('power.set', { state: 'on' })!;
    expect([on({ state: 'off' }), on({ state: 'turning-on' })]).toEqual([false, true]);
    expect(confirmationOf('trigger.fire', {})).toBeUndefined();
  });

  it('says when a reference names nothing, on every press', () => {
    const missing = { entityId: undefined, capability: 'mute' as const, commandId: undefined };
    for (let i = 0; i < 2; i++) {
      feedback.follow([missing]);
      expect(feedback.failure.value).toBe('Not set up');
      vi.advanceTimersByTime(10_000);
      expect(feedback.failure.value).toBeUndefined();
    }
  });

  it('follows the script it started to its end, not an earlier run', () => {
    const run = (state: object) => (fake.live.entities.get(SCRIPT)!.state.run = state);
    run({ state: 'failed', message: 'Old', startedAt: Date.now() - 60_000 });
    feedback.follow([{ entityId: SCRIPT, capability: 'run', commandId: 'c1' }]);
    expect(feedback.failure.value).toBeUndefined();
    run({ state: 'running', startedAt: Date.now() });
    expect(feedback.pending.value).toBe(true);
    run({ state: 'failed', message: "1 step didn't finish", startedAt: Date.now() });
    expect(feedback.pending.value).toBe(false);
    expect(feedback.failure.value).toBe("1 step didn't finish");
  });
});
