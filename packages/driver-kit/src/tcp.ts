import type { Socket } from 'node:net';

/**
 * Connect a socket the driver has already created (so that it can destroy it meanwhile) and
 * attached its `data` listener to. Rejects if the device refuses or doesn't answer in time.
 * `error` and `close` listeners for the life of the connection are the driver's to add after.
 */
export async function connectTcp(
  socket: Socket,
  { host, port, timeoutMs }: { host: string; port: number; timeoutMs: number },
): Promise<void> {
  socket.setNoDelay(true);
  socket.setKeepAlive(true, 5_000);
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => fail(new Error(`No connection to ${host}:${port} within ${timeoutMs} ms`)),
      timeoutMs,
    );
    const fail = (error: Error) => {
      clearTimeout(timer);
      reject(error);
    };
    socket.once('error', fail);
    socket.once('connect', () => {
      clearTimeout(timer);
      socket.off('error', fail);
      resolve();
    });
    socket.connect(port, host);
  });
}
