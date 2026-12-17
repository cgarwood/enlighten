/**
 * Starts the Enlighten server. Configuration comes from environment variables:
 *
 *   PORT                  HTTP port (default 3000)
 *   HOST                  Address to listen on (default 0.0.0.0)
 *   ENLIGHTEN_DB          SQLite file (default ./data/enlighten.db)
 *   ENLIGHTEN_SITE_NAME   Site name on first run (default "Example Church")
 *   ENLIGHTEN_ROOM_NAME   Room name on first run (default "Main Auditorium")
 *   ENLIGHTEN_WEB_DIR     Built web app to serve (default ../../apps/web/dist)
 *   ENLIGHTEN_DEMO        "true" (or the --demo flag) adds a simulator device when there
 *                         are no devices
 *   LOG_LEVEL             pino log level (default info)
 */
import { fileURLToPath } from 'node:url';
import { createServer } from './app.ts';

const env = process.env;

const server = await createServer({
  dbPath: env.ENLIGHTEN_DB ?? 'data/enlighten.db',
  siteName: env.ENLIGHTEN_SITE_NAME ?? 'Example Church',
  roomName: env.ENLIGHTEN_ROOM_NAME ?? 'Main Auditorium',
  webDir:
    env.ENLIGHTEN_WEB_DIR ?? fileURLToPath(new URL('../../../apps/web/dist', import.meta.url)),
  logLevel: env.LOG_LEVEL ?? 'info',
  seedSimulator: env.ENLIGHTEN_DEMO === 'true' || process.argv.includes('--demo'),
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
