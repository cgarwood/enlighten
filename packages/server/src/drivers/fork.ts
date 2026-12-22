/** Starts the process a driver runs in (child.ts). */
import { fork, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import type { Logger } from '../logger.ts';

const CHILD_ENTRY = fileURLToPath(new URL('./child.ts', import.meta.url));

/** Start a driver host with nothing loaded yet. What it prints goes to the log. */
export function forkDriverHost(log: Logger): ChildProcess {
  // `node --watch` (used by `pnpm dev`) sets this so its process reports every import; a
  // driver child would send those reports to us over IPC instead, so don't pass it on.
  const { WATCH_REPORT_DEPENDENCIES: _watch, ...env } = process.env;
  const child = fork(CHILD_ENTRY, [], {
    // Node runs the TypeScript sources directly; don't inherit the parent's loaders.
    execArgv: [],
    env,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    serialization: 'json',
  });
  const pipeLines = (stream: NodeJS.ReadableStream | null, level: 'info' | 'warn') => {
    if (!stream) return;
    createInterface({ input: stream }).on('line', (line) => log[level](line));
  };
  pipeLines(child.stdout, 'info');
  pipeLines(child.stderr, 'warn');
  return child;
}
