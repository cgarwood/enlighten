import { Server as HttpServer } from 'node:http';
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';

/** Listen on 127.0.0.1, on a free port unless given one. Resolves with the port. */
export async function listenLocally(server: Server, port = 0): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  return (server.address() as AddressInfo).port;
}

/** Stop a server. An HTTP server's connections are dropped; a TCP server's must be already. */
export async function closeServer(server: Server): Promise<void> {
  if (server instanceof HttpServer) server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

/** A TCP port on 127.0.0.1 that nothing listens on, so connections are refused. */
export async function freeTcpPort(): Promise<number> {
  const server = createServer();
  const port = await listenLocally(server);
  await closeServer(server);
  return port;
}

/** A fake device that talks TCP: keeps track of its connections so tests can drop them. */
export abstract class FakeTcpServer {
  protected readonly clients = new Set<Socket>();
  readonly #server = createServer((socket) => {
    this.clients.add(socket);
    socket.on('close', () => this.clients.delete(socket));
    socket.on('error', () => {});
    this.accept(socket);
  });

  protected abstract accept(socket: Socket): void;

  /** Resolves with the port. Give one to come back on the port of an earlier fake. */
  listen(port?: number): Promise<number> {
    return listenLocally(this.#server, port);
  }

  async close(): Promise<void> {
    this.disconnectAll();
    await closeServer(this.#server);
  }

  /** Drop every connection, as a reboot would. */
  disconnectAll(): void {
    for (const client of this.clients) client.destroy();
  }
}
