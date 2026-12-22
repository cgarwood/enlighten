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
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';

export class FakeOnyx {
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
  #server: Server;
  #clients = new Set<Socket>();
  #timers = new Set<NodeJS.Timeout>();

  readonly flavour: 'manager' | 'onyx';

  constructor(flavour: 'manager' | 'onyx' = 'manager') {
    this.flavour = flavour;
    this.#server = createServer((socket) => this.#accept(socket));
  }

  async listen(port = 0): Promise<number> {
    await new Promise<void>((resolve) => this.#server.listen(port, '127.0.0.1', resolve));
    return (this.#server.address() as AddressInfo).port;
  }

  async close(): Promise<void> {
    for (const timer of this.#timers) clearTimeout(timer);
    for (const client of this.#clients) client.destroy();
    await new Promise((resolve) => this.#server.close(resolve));
  }

  disconnectAll(): void {
    for (const client of this.#clients) client.destroy();
  }

  /** A go or release made on the console itself. */
  later(fn: () => void): void {
    const timer = setTimeout(() => {
      this.#timers.delete(timer);
      fn();
    }, this.fadeMs);
    this.#timers.add(timer);
  }

  #accept(socket: Socket) {
    this.#clients.add(socket);
    socket.on('close', () => this.#clients.delete(socket));
    socket.on('error', () => {});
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

  #data(socket: Socket, lines: string[]) {
    const end = this.dropTerminator ? '' : '.\r\n';
    socket.write(['200 Ok', ...lines].map((l) => `${l}\r\n`).join('') + end);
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

  #ack(socket: Socket, text: string) {
    if (this.flavour === 'manager') this.#data(socket, [text]);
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
        return this.#ack(socket, `MxCmd:[0001] GO - CueListId:${a}`);
      case 'RQL':
        this.later(() => this.active.delete(a));
        return this.#ack(socket, `MxCmd:[0002] RELEASE - CueListId:${a}`);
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
