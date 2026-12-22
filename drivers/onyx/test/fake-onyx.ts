/**
 * A fake ONYX telnet server for tests, in two flavours:
 *
 * - `manager`: greets with ONYX Manager's banner and answers commands and queries as recorded
 *   in protocol.ts's sources, including the lag the driver works around: a cuelist shows in
 *   `QLActive` only `fadeMs` after its go, and leaves it only `fadeMs` after its release.
 * - `onyx`: ONYX's own server as far as it's known: no banner, "400" for queries, and
 *   (unknown, so the worst case) no reply to commands.
 *
 * It is built from the same sources as the driver, so it can't catch a misreading of them; in
 * particular the reply to a command (`MxCmd:…`) is a guess from one forum post. Only a real
 * ONYX Manager can settle that.
 */
import type { Socket } from 'node:net';
import { FakeTcpServer } from '@enlighten/driver-kit/testing';

export class FakeOnyx extends FakeTcpServer {
  readonly cuelists = new Map<number, string>();
  /** Cuelists Manager currently reports active. */
  readonly active = new Set<number>();
  /** Every line received, for assertions. */
  readonly received: string[] = [];
  /** How long a go or release takes to show in QLActive. */
  fadeMs = 0;
  onyxRunning = true;
  /** Stop answering anything (a hung Manager). */
  silent = false;
  /** Leave off the "." after data replies, as Manager sometimes does. */
  dropTerminator = false;
  #timers = new Set<NodeJS.Timeout>();

  readonly flavour: 'manager' | 'onyx';

  constructor(flavour: 'manager' | 'onyx' = 'manager') {
    super();
    this.flavour = flavour;
  }

  override async close(): Promise<void> {
    for (const timer of this.#timers) clearTimeout(timer);
    await super.close();
  }

  /** A go or release made on the console itself. */
  later(fn: () => void): void {
    const timer = setTimeout(() => {
      this.#timers.delete(timer);
      fn();
    }, this.fadeMs);
    this.#timers.add(timer);
  }

  protected accept(socket: Socket): void {
    if (this.flavour === 'manager') {
      socket.write(
        '200-*************Welcome to Onyx Manager v4.0.1010 build 0!*************\r\n' +
          '200-Type HELP for a list of available commands\r\n' +
          '200\r\n',
      );
    }
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk.toString('latin1');
      const lines = buffer.split('\r\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) this.#command(socket, line.trim());
    });
  }

  #data(socket: Socket, lines: string[], status = '200 Ok') {
    const end = this.dropTerminator ? '' : '.\r\n';
    socket.write([status, ...lines].map((l) => `${l}\r\n`).join('') + end);
  }

  #unknown(socket: Socket, line: string) {
    if (this.flavour === 'onyx') {
      socket.write('400\r\n');
      return;
    }
    socket.write(
      '400-I never heard that command before... are you sure?\r\n' +
        '400-Type HELP for a list of commands\r\n' +
        `400 ${line}\r\n`,
    );
  }

  #ack(socket: Socket, text: string, status?: string) {
    if (this.flavour === 'manager') this.#data(socket, [text], status);
  }

  /** The reply to a go or release, as a real Manager 4.0.1010 words it. */
  #cuelistAck(socket: Socket, status: string, n: number, what: string) {
    const name = `[${String(n).padStart(4, '0')}] ${this.cuelists.get(n) ?? ''}`;
    this.#ack(socket, `QList:${name} - [${what}] `, status);
  }

  #command(socket: Socket, line: string) {
    if (!line) return;
    this.received.push(line);
    if (this.silent) return;
    const [word = '', arg = ''] = line.split(/\s+/, 2);
    const [a = NaN, b = NaN] = arg.split(',').map(Number);
    const pad = (n: number) => String(n).padStart(5, '0');
    const manager = this.flavour === 'manager';

    switch (word.toUpperCase()) {
      case 'QLLIST':
        if (!manager) return this.#unknown(socket, line);
        return this.#data(
          socket,
          [...this.cuelists].map(([n, name]) => `${pad(n)} - ${name}`),
        );
      case 'QLACTIVE':
        if (!manager) return this.#unknown(socket, line);
        return this.#data(
          socket,
          this.active.size === 0
            ? ['No Active Qlist in List']
            : [...this.active]
                .sort((x, y) => x - y)
                .map((n) => `${pad(n)} - ${this.cuelists.get(n) ?? ''}`),
        );
      case 'ISMXRUN':
        if (!manager) return this.#unknown(socket, line);
        return this.#data(socket, [this.onyxRunning ? 'Yes' : 'No']);
      case 'GQL':
        this.later(() => this.active.add(a));
        return this.#cuelistAck(socket, '200 ', a, 'Go');
      case 'RQL':
        this.later(() => this.active.delete(a));
        // Really 222, where a go answers 200.
        return this.#cuelistAck(socket, '222 Ok', a, 'Rel');
      case 'PQL':
        return this.#ack(socket, `MxCmd:[0004] PAUSE - CueListId:${a}`);
      case 'SETQLLEVEL':
        return this.#ack(socket, `MxCmd:[0005] LEVEL - CueListId:${a} Level:${b}`);
      case 'RAQL':
      case 'RAQLDF':
      case 'RAQLO':
        this.later(() => this.active.clear());
        return this.#ack(socket, `MxCmd:[0006] ${word.toUpperCase()}`);
      case 'RAO':
      case 'CLRCLR':
        return this.#ack(socket, `MxCmd:[0007] ${word.toUpperCase()}`);
      default:
        return this.#unknown(socket, line);
    }
  }
}
