import type { Socket } from 'node:net';
import { FakeTcpServer } from '@enlighten/driver-kit/testing';

/** The made-up lamp box the test modules control. */
export class FakeLamps extends FakeTcpServer {
  readonly lamps = new Map([
    ['1', 'off'],
    ['2', 'on'],
    ['3', 'off'],
  ]);

  protected accept(socket: Socket): void {
    for (const [id, state] of this.lamps) socket.write(`lamp ${id} ${state}\n`);
    socket.on('data', (data) => {
      for (const line of String(data).trim().split('\n')) {
        const [, id, state] = line.split(' ');
        this.lamps.set(id!, state!);
        for (const client of this.clients) client.write(`lamp ${id} ${state}\n`);
      }
    });
  }
}
