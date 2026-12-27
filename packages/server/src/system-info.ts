/** The condition of the server and the computer it runs on, for the admin home page. */
import { readFileSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { SystemInfo } from '@enlighten/core';

const { version } = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as { version: string };

/** `dbPath` says which disk matters: the one the configuration is on. */
export async function systemInfo(dbPath: string): Promise<SystemInfo> {
  const disk =
    dbPath === ':memory:'
      ? undefined
      : await statfs(path.dirname(path.resolve(dbPath))).catch(() => undefined);
  return {
    version,
    hostname: os.hostname(),
    uptime: Math.round(process.uptime()),
    now: Date.now(),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    memory: { total: os.totalmem(), free: os.freemem() },
    ...(disk ? { disk: { total: disk.blocks * disk.bsize, free: disk.bavail * disk.bsize } } : {}),
  };
}
