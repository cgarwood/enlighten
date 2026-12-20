import { describe, expect, it, vi } from 'vitest';
import type { AssetReply, CommandTarget } from '../commands/router.ts';
import { AssetCache } from './assets.ts';

function setup(options: { maxBytes?: number } = {}) {
  let now = 0;
  const fetchAsset = vi.fn(async (path: string): Promise<AssetReply> =>
    path === 'missing'
      ? { ok: false, error: { code: 'not_found', message: 'No such asset' } }
      : { ok: true, contentType: 'image/jpeg', data: Buffer.from(`jpeg:${path}`) },
  );
  const target: CommandTarget = { sendCommand: async () => ({ ok: true }), fetchAsset };
  const cache = new AssetCache({
    targetFor: (id) => (id === 'pp' ? target : undefined),
    maxAgeMs: 1_000,
    now: () => now,
    ...options,
  });
  return { cache, fetchAsset, advance: (ms: number) => (now += ms) };
}

describe('AssetCache', () => {
  it('fetches through the driver once, then serves from memory until it ages out', async () => {
    const { cache, fetchAsset, advance } = setup();
    const first = await cache.get('pp', 'slide/1');
    expect(first).toMatchObject({ ok: true, contentType: 'image/jpeg' });
    await cache.get('pp', 'slide/1');
    expect(fetchAsset).toHaveBeenCalledTimes(1);
    advance(1_001);
    await cache.get('pp', 'slide/1');
    expect(fetchAsset).toHaveBeenCalledTimes(2);
  });

  it('shares one fetch between requests that arrive together', async () => {
    const { cache, fetchAsset } = setup();
    await Promise.all([cache.get('pp', 'a'), cache.get('pp', 'a'), cache.get('pp', 'a')]);
    expect(fetchAsset).toHaveBeenCalledTimes(1);
  });

  it('does not cache failures, and refuses paths that are not asset paths', async () => {
    const { cache, fetchAsset } = setup();
    await expect(cache.get('pp', 'missing')).resolves.toMatchObject({ ok: false });
    await cache.get('pp', 'missing');
    expect(fetchAsset).toHaveBeenCalledTimes(2);
    for (const path of ['../etc/passwd', 'a/../b', '/abs', 'a//b', '.hidden', 'a b']) {
      await expect(cache.get('pp', path)).resolves.toMatchObject({
        ok: false,
        error: { code: 'not_found' },
      });
    }
    expect(fetchAsset).toHaveBeenCalledTimes(2);
  });

  it('reports a device that is not running', async () => {
    const { cache } = setup();
    await expect(cache.get('other', 'a')).resolves.toMatchObject({
      ok: false,
      error: { code: 'unavailable' },
    });
  });

  it('drops the least recently used entries beyond its size', async () => {
    const { cache, fetchAsset } = setup({ maxBytes: 20 });
    await cache.get('pp', 'a'); // 6 bytes each: "jpeg:a"
    await cache.get('pp', 'b');
    await cache.get('pp', 'c');
    await cache.get('pp', 'a'); // a is now the most recent
    await cache.get('pp', 'd'); // evicts b
    fetchAsset.mockClear();
    await cache.get('pp', 'a');
    await cache.get('pp', 'b');
    expect(fetchAsset.mock.calls.map(([path]) => path)).toEqual(['b']);
  });
});
