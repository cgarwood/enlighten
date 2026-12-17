/**
 * A fake Videohub server for tests, behaving as Blackmagic's protocol document describes:
 * a full status dump on connect, ACK then a partial status block for each change, ACK for
 * PING. It is built from the same document as the driver, so it can't catch a misreading of
 * that document; only a real router can.
 */
import { createServer, type Server, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';

export interface FakeVideohubOptions {
  inputs?: string[];
  outputs?: string[];
  routes?: number[];
  locks?: string[];
  /** Answer route changes with NAK instead of applying them. */
  refuseChanges?: boolean;
  /** Stop answering anything (simulates a hung router). */
  silent?: boolean;
}

export class FakeVideohub {
  readonly inputs: string[];
  readonly outputs: string[];
  readonly routes: number[];
  readonly locks: string[];
  refuseChanges: boolean;
  silent: boolean;
  readonly received: string[] = [];
  #server: Server;
  #clients = new Set<Socket>();

  constructor(options: FakeVideohubOptions = {}) {
    this.inputs = options.inputs ?? ['ProPresenter', 'Camera 1', 'Camera 2', 'Camera 3'];
    this.outputs = options.outputs ?? ['Side screens', 'LED wall', 'Stream'];
    this.routes = options.routes ?? this.outputs.map(() => 0);
    this.locks = options.locks ?? this.outputs.map(() => 'U');
    this.refuseChanges = options.refuseChanges ?? false;
    this.silent = options.silent ?? false;
    this.#server = createServer((socket) => this.#accept(socket));
  }

  async listen(): Promise<number> {
    await new Promise<void>((resolve) => this.#server.listen(0, '127.0.0.1', resolve));
    return (this.#server.address() as AddressInfo).port;
  }

  async close(): Promise<void> {
    for (const client of this.#clients) client.destroy();
    await new Promise((resolve) => this.#server.close(resolve));
  }

  /** Drop every client connection, as a router reboot would. */
  disconnectAll(): void {
    for (const client of this.#clients) client.destroy();
  }

  /** Send a block to every client, as the router does when its state changes. */
  broadcast(header: string, lines: string[]): void {
    const text = `${header}:\n${lines.map((l) => `${l}\n`).join('')}\n`;
    for (const client of this.#clients) client.write(text);
  }

  #accept(socket: Socket): void {
    this.#clients.add(socket);
    socket.on('close', () => this.#clients.delete(socket));
    socket.setEncoding('utf8');
    socket.write(this.#dump());

    let buffer = '';
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      let end: number;
      while ((end = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        this.received.push(block);
        if (!this.silent) this.#handle(socket, block);
      }
    });
  }

  #handle(socket: Socket, block: string): void {
    const [header, ...lines] = block.split('\n');
    if (header === 'PING:') {
      socket.write('ACK\n\n');
      return;
    }
    if (header !== 'VIDEO OUTPUT ROUTING:') {
      socket.write('NAK\n\n');
      return;
    }
    if (this.refuseChanges) {
      socket.write('NAK\n\n');
      return;
    }
    socket.write('ACK\n\n');
    const changed: string[] = [];
    for (const line of lines) {
      const [output, input] = line.split(' ').map(Number) as [number, number];
      if (this.locks[output] === 'L') continue;
      this.routes[output] = input;
      changed.push(`${output} ${input}`);
    }
    if (changed.length > 0) this.broadcast('VIDEO OUTPUT ROUTING', changed);
  }

  #dump(): string {
    const block = (header: string, lines: string[]) =>
      `${header}:\n${lines.map((l) => `${l}\n`).join('')}\n`;
    return [
      block('PROTOCOL PREAMBLE', ['Version: 2.3']),
      block('VIDEOHUB DEVICE', [
        'Device present: true',
        'Model name: Blackmagic Smart Videohub',
        `Video inputs: ${this.inputs.length}`,
        'Video processing units: 0',
        `Video outputs: ${this.outputs.length}`,
        'Video monitoring outputs: 0',
        'Serial ports: 0',
      ]),
      block(
        'INPUT LABELS',
        this.inputs.map((label, i) => `${i} ${label}`),
      ),
      block(
        'OUTPUT LABELS',
        this.outputs.map((label, i) => `${i} ${label}`),
      ),
      block(
        'VIDEO OUTPUT ROUTING',
        this.routes.map((input, i) => `${i} ${input}`),
      ),
      block(
        'VIDEO OUTPUT LOCKS',
        this.locks.map((lock, i) => `${i} ${lock}`),
      ),
    ].join('');
  }
}
