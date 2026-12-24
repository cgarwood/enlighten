/**
 * Starts the Enlighten server. Configuration comes from environment variables:
 *
 *   PORT                  HTTP port (default 3000)
 *   HOST                  Address to listen on (default 0.0.0.0)
 *   ENLIGHTEN_DATA        Folder for everything the server keeps (default ./data). The paths
 *                         below that start with <data> are in it unless set themselves.
 *   ENLIGHTEN_DB          SQLite file (default <data>/enlighten.db)
 *   ENLIGHTEN_SITE_NAME   Site name on first run (default "My Site")
 *   ENLIGHTEN_ROOM_NAME   Room name on first run (default "Main Room")
 *   ENLIGHTEN_WEB_DIR     Built web app to serve (default ../../apps/web/dist)
 *   ENLIGHTEN_DASHBOARDS  Folder of dashboard YAML (default <data>/dashboards; in demo mode
 *                         <data>/demo-dashboards, copied from examples/dashboards on first
 *                         start so the editor never rewrites the examples; delete it to reset)
 *   ENLIGHTEN_MODULES     Folder of installed Companion modules (default <data>/companion-modules)
 *   ENLIGHTEN_DEMO        "true" (or the --demo flag) adds any missing simulated devices,
 *                         one per simulator profile
 *   ENLIGHTEN_SETUP_CODE  Code for creating the first admin (default: random, written to the
 *                         log while there are no accounts)
 *   ENLIGHTEN_TRUSTED_ORIGINS  Comma-separated origins, besides the server's own, that may
 *                         send changes, e.g. https://enlighten.example.org behind a proxy
 *   ENLIGHTEN_TRUST_PROXY "true", or the reverse proxy's address(es), to trust its
 *                         X-Forwarded-* headers (needed behind an HTTPS proxy)
 *   ENLIGHTEN_FFMPEG      ffmpeg for live video (default: ffmpeg on the PATH)
 *   ENLIGHTEN_VIDEO_MAX_STREAMS  Video sources encoding at once, server-wide (default 4)
 *   ENLIGHTEN_VIDEO_MAX_VIEWERS  Panels watching video at once, server-wide (default 24)
 *   TZ                    Time zone automations run in, e.g. America/New_York (default: the
 *                         system's, which in a container is UTC)
 *   LOG_LEVEL             pino log level (default info)
 *
 * Locked out? See src/cli.ts.
 */
import { cpSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from './app.ts';

const env = process.env;
const dataDir = env.ENLIGHTEN_DATA ?? 'data';
const demo = env.ENLIGHTEN_DEMO === 'true' || process.argv.includes('--demo');

/** Demo mode edits a copy of the example dashboards, never the examples themselves. */
function demoDashboards(): string {
  const dir = path.join(dataDir, 'demo-dashboards');
  if (!existsSync(dir)) {
    cpSync(fileURLToPath(new URL('../../../examples/dashboards', import.meta.url)), dir, {
      recursive: true,
    });
  }
  return dir;
}

/** A positive whole number from the environment, or undefined. */
function count(name: string): number | undefined {
  const value = Number(env[name]);
  return Number.isInteger(value) && value > 0 ? value : undefined;
}
const maxStreams = count('ENLIGHTEN_VIDEO_MAX_STREAMS');
const maxViewers = count('ENLIGHTEN_VIDEO_MAX_VIEWERS');

const server = await createServer({
  dbPath: env.ENLIGHTEN_DB ?? path.join(dataDir, 'enlighten.db'),
  siteName: env.ENLIGHTEN_SITE_NAME ?? 'My Site',
  roomName: env.ENLIGHTEN_ROOM_NAME ?? 'Main Room',
  webDir:
    env.ENLIGHTEN_WEB_DIR ?? fileURLToPath(new URL('../../../apps/web/dist', import.meta.url)),
  logLevel: env.LOG_LEVEL ?? 'info',
  dashboardsDir:
    env.ENLIGHTEN_DASHBOARDS ?? (demo ? demoDashboards() : path.join(dataDir, 'dashboards')),
  modulesDir: env.ENLIGHTEN_MODULES ?? path.join(dataDir, 'companion-modules'),
  seedSimulator: demo,
  video: {
    limits: {
      ...(maxStreams ? { maxStreams } : {}),
      ...(maxViewers ? { maxViewers } : {}),
    },
  },
  ...(env.ENLIGHTEN_TRUST_PROXY
    ? { trustProxy: env.ENLIGHTEN_TRUST_PROXY === 'true' ? true : env.ENLIGHTEN_TRUST_PROXY }
    : {}),
  ...(env.ENLIGHTEN_SETUP_CODE ? { setupCode: env.ENLIGHTEN_SETUP_CODE } : {}),
  ...(env.ENLIGHTEN_TRUSTED_ORIGINS
    ? {
        trustedOrigins: env.ENLIGHTEN_TRUSTED_ORIGINS.split(',')
          .map((o) => o.trim())
          .filter(Boolean),
      }
    : {}),
});

let closing = false;
const shutdown = async (signal: string) => {
  if (closing) return;
  closing = true;
  server.app.log.info(`${signal} received; stopping`);
  await server.close();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

await server.app.listen({ port: Number(env.PORT ?? 3000), host: env.HOST ?? '0.0.0.0' });
