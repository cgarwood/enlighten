import path from 'node:path';
import { expect, it } from 'vitest';
import { systemInfo } from './system-info.ts';

it('tells the version, the clock, and the memory and disk that are left', async () => {
  const info = await systemInfo(path.join(import.meta.dirname, 'enlighten.db'));
  expect(info.version).toMatch(/^\d+\.\d+\.\d+/);
  expect(Math.abs(info.now - Date.now())).toBeLessThan(5_000);
  expect(info.memory.free).toBeLessThan(info.memory.total);
  expect(info.disk!.free).toBeGreaterThan(0);
  expect(info.disk!.free).toBeLessThanOrEqual(info.disk!.total);
});

it('leaves the disk out when there is none to look at', async () => {
  expect(await systemInfo(':memory:')).not.toHaveProperty('disk');
  expect(await systemInfo('/no/such/folder/enlighten.db')).not.toHaveProperty('disk');
});
