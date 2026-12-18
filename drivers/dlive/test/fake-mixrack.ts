/**
 * A fake dLive MixRack for tests, behaving as the dLive MIDI over TCP/IP document describes,
 * plus one forum report: changes are sent to every other connection, never echoed back to the
 * connection that made them. Queries are answered on the asking connection.
 *
 * It is built from the same document as the driver (and reuses its MIDI parser), so it can't
 * catch a misreading of that document; only a real MixRack can.
 */
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { MidiParser } from '../src/protocol.ts';

const HEADER = [0xf0, 0x00, 0x00, 0x1a, 0x50, 0x10, 0x01, 0x00];

interface ChannelState {
  fader: number;
  muted: boolean;
  name: string;
}

export class FakeMixRack {
  /** Keyed "midi:note", as in protocol.ts. */
  readonly channels = new Map<string, ChannelState>();
  /** Every complete message received, as hex strings, for assertions. */
  readonly received: string[] = [];
  recalledScenes: number[] = [];
  /** Stop answering anything (a hung MixRack). */
  silent = false;
  /** Scene number → channel changes it applies when recalled. */
  readonly scenes = new Map<number, [string, Partial<ChannelState>][]>();
  #server: Server;
  #clients = new Set<Socket>();

  constructor() {
    this.#server = createServer((socket) => this.#accept(socket));
  }

  channel(key: string): ChannelState {
    let c = this.channels.get(key);
    if (!c) {
      c = { fader: 0, muted: false, name: '' };
      this.channels.set(key, c);
    }
    return c;
  }

  async listen(): Promise<number> {
    await new Promise<void>((resolve) => this.#server.listen(0, '127.0.0.1', resolve));
    return (this.#server.address() as AddressInfo).port;
  }

  async close(): Promise<void> {
    for (const client of this.#clients) client.destroy();
    await new Promise((resolve) => this.#server.close(resolve));
  }

  disconnectAll(): void {
    for (const client of this.#clients) client.destroy();
  }

  /** A change made on the Surface: applied, and sent to every connection. */
  surfaceChange(key: string, change: Partial<ChannelState>): void {
    this.#apply(key, change, undefined);
  }

  /** A scene recalled on the Surface's screen. */
  surfaceRecall(scene: number, base: number): void {
    this.#recall(scene, base, undefined);
  }

  #accept(socket: Socket) {
    this.#clients.add(socket);
    socket.on('close', () => this.#clients.delete(socket));
    socket.on('error', () => {});
    const parser = new MidiParser();
    const nrpn = new Map<number, { note?: number; param?: number }>();
    let bank = 0;
    socket.on('data', (chunk: Buffer) => {
      if (this.silent) return;
      for (const m of parser.push(chunk)) {
        const bytes = m.kind === 'sysex' ? m.data : [m.status, ...m.data];
        this.received.push(Buffer.from(bytes).toString('hex'));
        if (m.kind === 'sysex') {
          this.#query(socket, m.data);
          continue;
        }
        const midi = m.status & 0x0f;
        const [d1 = 0, d2 = 0] = m.data;
        switch (m.status & 0xf0) {
          case 0x90:
            if (d2 > 0) this.#apply(`${midi}:${d1}`, { muted: d2 >= 0x40 }, socket);
            break;
          case 0xb0: {
            if (d1 === 0x00) {
              bank = d2;
              break;
            }
            const n = nrpn.get(midi) ?? {};
            nrpn.set(midi, n);
            if (d1 === 0x63) n.note = d2;
            else if (d1 === 0x62) n.param = d2;
            else if (d1 === 0x06 && n.param === 0x17 && n.note !== undefined) {
              this.#apply(`${midi}:${n.note}`, { fader: d2 }, socket);
            }
            break;
          }
          case 0xc0:
            this.#recall(bank * 128 + d1 + 1, midi, socket);
            break;
        }
      }
    });
  }

  #query(socket: Socket, data: number[]) {
    const [midi = 0, command, a, b, c] = data.slice(8);
    if (command === 0x01 && a !== undefined) {
      const name = this.channel(`${midi}:${a}`).name;
      socket.write(Buffer.from([...HEADER, midi, 0x02, a, ...Buffer.from(name, 'ascii'), 0xf7]));
    } else if (command === 0x05 && a === 0x0b && b === 0x17 && c !== undefined) {
      socket.write(this.#faderBytes(midi, c));
    } else if (command === 0x05 && a === 0x09 && b !== undefined) {
      socket.write(this.#muteBytes(midi, b));
    }
  }

  #faderBytes(midi: number, note: number) {
    const s = 0xb0 | midi;
    const lv = this.channel(`${midi}:${note}`).fader;
    // Running status, as the document says the dLive uses.
    return Buffer.from([s, 0x63, note, 0x62, 0x17, 0x06, lv]);
  }

  #muteBytes(midi: number, note: number) {
    const muted = this.channel(`${midi}:${note}`).muted;
    return Buffer.from([0x90 | midi, note, muted ? 0x7f : 0x3f, note, 0x00]);
  }

  #apply(key: string, change: Partial<ChannelState>, from: Socket | undefined) {
    Object.assign(this.channel(key), change);
    const [midi, note] = key.split(':').map(Number) as [number, number];
    for (const client of this.#clients) {
      if (client === from) continue;
      if (change.fader !== undefined) client.write(this.#faderBytes(midi, note));
      if (change.muted !== undefined) client.write(this.#muteBytes(midi, note));
    }
  }

  #recall(scene: number, base: number, from: Socket | undefined) {
    this.recalledScenes.push(scene);
    // Scene changes are applied quietly; a client sees them by re-reading.
    for (const [key, change] of this.scenes.get(scene) ?? [])
      Object.assign(this.channel(key), change);
    const index = scene - 1;
    for (const client of this.#clients) {
      if (client === from) continue;
      client.write(Buffer.from([0xb0 | base, 0x00, index >> 7, 0xc0 | base, index & 0x7f]));
    }
  }
}
