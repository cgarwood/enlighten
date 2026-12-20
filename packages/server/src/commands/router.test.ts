import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommandResult, LocalCommand } from '@enlighten/core';
import { StateStore } from '../state/store.ts';
import { CommandRouter, type BrowseReply, type CommandTarget } from './router.ts';

const ORIGIN = { kind: 'client', connectionId: 'test' } as const;
const CH1 = 'demo/main/mixer/ch1';

/** A target that records commands and resolves each one when told to. */
class ManualTarget implements CommandTarget {
  sent: LocalCommand[] = [];
  browse?: CommandTarget['browse'];
  #pending: ((result: CommandResult) => void)[] = [];

  sendCommand(command: LocalCommand): Promise<CommandResult> {
    this.sent.push(command);
    return new Promise((resolve) => this.#pending.push(resolve));
  }

  /** Resolve the oldest outstanding command, then let queued work run. */
  async answer(result: CommandResult = { ok: true }): Promise<void> {
    this.#pending.shift()?.(result);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

describe('CommandRouter', () => {
  let store: StateStore;
  let target: ManualTarget;
  let router: CommandRouter;

  beforeEach(() => {
    store = new StateStore({ site: 'demo', room: 'main' });
    store.setDeviceEntities('mixer', [
      { key: 'ch1', name: 'Pastor mic', capabilities: { level: {}, mute: {} } },
    ]);
    store.setDeviceStatus('mixer', 'ok');
    target = new ManualTarget();
    router = new CommandRouter({
      store,
      targetFor: (deviceId) => (deviceId === 'mixer' ? target : undefined),
      timeoutMs: 1_000,
    });
  });

  it('sends a valid command to the device addressed by entity key', async () => {
    const result = router.execute(
      { entityId: CH1, capability: 'mute', action: 'set', params: { muted: true } },
      ORIGIN,
    );
    await target.answer();
    await expect(result).resolves.toEqual({ ok: true });
    expect(target.sent).toEqual([
      { entity: 'ch1', capability: 'mute', action: 'set', params: { muted: true } },
    ]);
  });

  it('fills in empty params for actions that take none', async () => {
    const result = router.execute({ entityId: CH1, capability: 'mute', action: 'toggle' }, ORIGIN);
    await target.answer();
    await expect(result).resolves.toEqual({ ok: true });
    expect(target.sent[0]?.params).toEqual({});
  });

  it.each([
    [{ entityId: 'demo/main/mixer/ch9', capability: 'mute', action: 'toggle' }, 'unknown_entity'],
    [{ entityId: 'not an id', capability: 'mute', action: 'toggle' }, 'unknown_entity'],
    [{ entityId: CH1, capability: 'power', action: 'toggle' }, 'unsupported'],
    [{ entityId: CH1, capability: 'volume', action: 'set' }, 'unsupported'],
    [{ entityId: CH1, capability: 'mute', action: 'explode' }, 'unsupported'],
    [{ entityId: CH1, capability: 'level', action: 'set', params: { value: 3 } }, 'invalid_params'],
  ])('rejects %o with %s without contacting the device', async (raw, code) => {
    const result = await router.execute(raw, ORIGIN);
    expect(result).toMatchObject({ ok: false, error: { code } });
    expect(target.sent).toEqual([]);
  });

  it('refuses commands for an offline device, giving the reason', async () => {
    store.setDeviceStatus('mixer', 'connection_failure', 'No route to host');
    const result = await router.execute(
      { entityId: CH1, capability: 'mute', action: 'toggle' },
      ORIGIN,
    );
    expect(result).toEqual({
      ok: false,
      error: { code: 'unavailable', message: 'No route to host' },
    });
  });

  it('reports unavailable when the device has no running process', async () => {
    router = new CommandRouter({ store, targetFor: () => undefined });
    const result = await router.execute(
      { entityId: CH1, capability: 'mute', action: 'toggle' },
      ORIGIN,
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'unavailable' } });
  });

  it('passes on a device rejection and turns a thrown error into device_error', async () => {
    const rejected = router.execute(
      { entityId: CH1, capability: 'mute', action: 'toggle' },
      ORIGIN,
    );
    await target.answer({ ok: false, error: { code: 'device_error', message: 'NAK' } });
    await expect(rejected).resolves.toEqual({
      ok: false,
      error: { code: 'device_error', message: 'NAK' },
    });

    const throwing: CommandTarget = { sendCommand: () => Promise.reject(new Error('socket gone')) };
    router = new CommandRouter({ store, targetFor: () => throwing });
    await expect(
      router.execute({ entityId: CH1, capability: 'mute', action: 'toggle' }, ORIGIN),
    ).resolves.toMatchObject({ ok: false, error: { code: 'device_error' } });
  });

  it('times out when the device never answers', async () => {
    vi.useFakeTimers();
    try {
      const result = router.execute(
        { entityId: CH1, capability: 'mute', action: 'toggle' },
        ORIGIN,
      );
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(result).resolves.toMatchObject({ ok: false, error: { code: 'timeout' } });
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends only the newest fader value while one is in flight', async () => {
    const send = (value: number) =>
      router.execute(
        { entityId: CH1, capability: 'level', action: 'set', params: { value } },
        ORIGIN,
      );

    const first = send(0.1);
    const second = send(0.2);
    const third = send(0.3);
    expect(target.sent.map((c) => c.params)).toEqual([{ value: 0.1 }]);

    await target.answer();
    await expect(first).resolves.toEqual({ ok: true });
    // 0.2 was replaced by 0.3 before it was sent.
    expect(target.sent.map((c) => c.params)).toEqual([{ value: 0.1 }, { value: 0.3 }]);

    await target.answer();
    await expect(second).resolves.toEqual({ ok: true });
    await expect(third).resolves.toEqual({ ok: true });

    // The lane is idle again, so the next value goes straight out.
    const fourth = send(0.4);
    expect(target.sent).toHaveLength(3);
    await target.answer();
    await expect(fourth).resolves.toEqual({ ok: true });
  });

  it('does not coalesce actions where every command matters', async () => {
    void router.execute({ entityId: CH1, capability: 'mute', action: 'toggle' }, ORIGIN);
    void router.execute({ entityId: CH1, capability: 'mute', action: 'toggle' }, ORIGIN);
    expect(target.sent).toHaveLength(2);
    await target.answer();
    await target.answer();
  });

  describe('browse', () => {
    const LIBRARY = 'demo/main/mixer/library';
    let reply: BrowseReply;

    beforeEach(() => {
      store.setDeviceEntities('mixer', [
        { key: 'ch1', name: 'Pastor mic', capabilities: { level: {}, mute: {} } },
        { key: 'library', name: 'Library', capabilities: { browse: {} } },
      ]);
      reply = { ok: true, result: { path: null, title: 'Library', items: [] } };
      target.browse = vi.fn(async () => reply);
    });

    it('asks the device by entity key, top level when no path is given', async () => {
      await expect(router.browse({ entityId: LIBRARY }, ORIGIN)).resolves.toEqual({
        ok: true,
        result: { path: null, title: 'Library', items: [] },
      });
      expect(target.browse).toHaveBeenCalledWith({ entity: 'library', path: null });
    });

    it('refuses entities without the browse capability, and unknown ones', async () => {
      await expect(router.browse({ entityId: CH1 }, ORIGIN)).resolves.toMatchObject({
        ok: false,
        error: { code: 'unsupported' },
      });
      await expect(
        router.browse({ entityId: 'demo/main/mixer/nope' }, ORIGIN),
      ).resolves.toMatchObject({ ok: false, error: { code: 'unknown_entity' } });
    });

    it('turns an invalid driver answer into a device error', async () => {
      reply = { ok: true, result: { path: null, title: 'Library', items: [{ label: 'x' }] } };
      await expect(router.browse({ entityId: LIBRARY }, ORIGIN)).resolves.toMatchObject({
        ok: false,
        error: { code: 'device_error' },
      });
    });

    it('passes driver errors on', async () => {
      reply = { ok: false, error: { code: 'not_found', message: 'Gone' } };
      await expect(router.browse({ entityId: LIBRARY, path: 'x' }, ORIGIN)).resolves.toEqual(reply);
    });
  });
});
