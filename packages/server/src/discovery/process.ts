/** Keeps the discovery process (child.ts) running, and carries messages to and from it. */
import type { ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Backoff } from '../drivers/backoff.ts';
import { forkChild } from '../drivers/fork.ts';
import type { Logger } from '../logger.ts';
import type { DiscoveryReport, DiscoveryRequest } from './sighting.ts';

const ENTRY = fileURLToPath(new URL('./child.ts', import.meta.url));
/** One that ran this long was fine: the next restart is quick again. */
const STEADY_MS = 60_000;

/** Where sightings come from: the discovery process, or a fake in tests. */
export interface DiscoverySource {
  send(request: DiscoveryRequest): void;
  stop(): void;
}

export interface SourceEvents {
  report(report: DiscoveryReport): void;
  /** It started, again perhaps: it knows nothing yet. */
  started(): void;
}

export function discoveryProcess(events: SourceEvents, log: Logger): DiscoverySource {
  const backoff = new Backoff({ maxMs: 5 * 60_000 });
  let child: ChildProcess | undefined;
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;

  const start = () => {
    const started = Date.now();
    const current = forkChild(ENTRY, log);
    child = current;
    let ended = false;
    const end = (reason: string) => {
      if (ended) return;
      ended = true;
      if (child === current) child = undefined;
      if (stopped) return;
      if (Date.now() - started > STEADY_MS) backoff.reset();
      const delay = backoff.next();
      log.warn(`Discovery stopped (${reason}); starting it again in ${Math.round(delay / 1000)} s`);
      timer = setTimeout(start, delay);
      timer.unref();
    };
    current.on('message', (report: DiscoveryReport) => {
      if (!stopped) events.report(report);
    });
    current.on('error', (error) => end(error.message));
    current.once('exit', (code, signal) => end(signal ?? `code ${code}`));
    events.started();
  };
  // Not at once, so that the caller has this object when `started` is called.
  timer = setTimeout(start, 0);

  return {
    send: (request) => {
      if (child?.connected) child.send(request, () => {});
    },
    stop: () => {
      stopped = true;
      clearTimeout(timer);
      child?.kill();
    },
  };
}
