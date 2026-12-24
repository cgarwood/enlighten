/**
 * The live video endpoints (see docs/protocol.md, "Live video"):
 *
 * - `GET /api/video/:entity/stream?format=h264|jpeg`, a WebSocket of its own per picture, so
 *   video never delays the state connection;
 * - `GET /api/video/:entity/snapshot`, the latest still as JPEG.
 *
 * Both take the same sign-in as everything else: any signed-in person or panel, as for the state
 * WebSocket and device pictures.
 */
import type { WebSocket } from '@fastify/websocket';
import type { FastifyInstance } from 'fastify';
import { VIDEO_CLOSE, type VideoFormat, type VideoStreamMessage } from '@enlighten/core';
import { actorOf, CLOSE_UNAUTHORIZED, type ConnectionRegistry } from '../auth/principal.ts';
import type { Logger } from '../logger.ts';
import type { VideoRelay, Viewer } from './relay.ts';

export interface VideoRoutesOptions {
  relay: VideoRelay;
  connections: ConnectionRegistry;
  log: Logger;
  /** How often idle sockets are pinged; one that misses a round is dropped. */
  pingMs?: number;
}

export async function registerVideoRoutes(
  app: FastifyInstance,
  options: VideoRoutesOptions,
): Promise<void> {
  const { relay, connections, log } = options;
  const sockets = new Map<WebSocket, boolean>();
  const pingTimer = setInterval(() => {
    for (const [socket, alive] of sockets) {
      if (!alive) {
        socket.terminate();
        continue;
      }
      sockets.set(socket, false);
      socket.ping();
    }
  }, options.pingMs ?? 15_000);
  pingTimer.unref();
  app.addHook('onClose', async () => {
    clearInterval(pingTimer);
    for (const socket of sockets.keys()) socket.terminate();
  });

  // Public at the HTTP level, like the state WebSocket, so a client that isn't signed in gets
  // a close code it can act on rather than a failed upgrade.
  app.get<{ Params: { entity: string }; Querystring: { format?: string } }>(
    '/api/video/:entity/stream',
    { websocket: true, config: { access: 'public' } },
    (socket, request) => {
      const principal = request.principal;
      if (!principal) {
        socket.close(CLOSE_UNAUTHORIZED, 'Sign in first');
        return;
      }
      const format: VideoFormat = request.query.format === 'jpeg' ? 'jpeg' : 'h264';
      const entityId = request.params.entity;
      const viewer: Viewer = {
        format,
        get bufferedAmount() {
          return socket.bufferedAmount;
        },
        sendText: (message: VideoStreamMessage) => {
          if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
        },
        sendBinary: (data) => {
          if (socket.readyState === socket.OPEN) socket.send(data, { binary: true });
        },
        close: (code, reason) => socket.close(code, reason),
      };
      const result = relay.attach(entityId, viewer);
      if (!result.ok) {
        viewer.sendText({ type: 'refused', reason: result.reason, message: result.message });
        socket.close(VIDEO_CLOSE[result.reason], result.reason);
        return;
      }
      const who = actorOf(principal).name;
      log.debug(`${who} is watching ${entityId} (${format})`);
      sockets.set(socket, true);
      socket.on('pong', () => sockets.set(socket, true));
      const untrack = connections.add({
        principal,
        close: (code, reason) => socket.close(code, reason),
      });
      // Panels only listen.
      socket.on('message', () => {});
      socket.on('close', () => {
        sockets.delete(socket);
        untrack();
        result.detach();
        log.debug(`${who} stopped watching ${entityId}`);
      });
    },
  );

  app.get<{ Params: { entity: string } }>(
    '/api/video/:entity/snapshot',
    { config: { access: 'signed-in' } },
    async (request, reply) => {
      const result = await relay.snapshot(request.params.entity);
      if (!result.ok) {
        const status =
          result.reason === 'not-found'
            ? 404
            : result.reason === 'stream-limit'
              ? 429
              : result.reason === 'timeout'
                ? 504
                : 503;
        return reply.code(status).send({ error: result.message });
      }
      return reply
        .type('image/jpeg')
        .header('cache-control', 'no-store')
        .header('x-content-type-options', 'nosniff')
        .send(result.data);
    },
  );
}
