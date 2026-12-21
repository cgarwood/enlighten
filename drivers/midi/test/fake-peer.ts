/**
 * A fake AppleMIDI peer for tests: a Mac's Network MIDI session, or rtpMIDI on Windows, as
 * far as the driver can tell. It can start a session with the driver (as initiator) or accept
 * one (as responder), answers clock syncs, and records the MIDI it receives.
 *
 * What it can't prove: it is built from the same reading of the AppleMIDI and RFC 6295
 * documents as the driver (and reuses its packet encoders, which protocol.test.ts checks
 * against hand-written bytes). Timing tolerances, journal handling, Bonjour and the quirks
 * of Apple's and Tobias Erichsen's implementations only show up against the real thing.
 */
import { createSocket, type RemoteInfo, type Socket } from 'node:dgram';
import {
  decodeSession,
  encodeExchange,
  encodeRtpMidi,
  encodeSync,
  isRtpMidi,
  RtpMidiDecoder,
} from '../src/protocol.ts';

const SSRC = 0x0badcafe;

function bind(port: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = createSocket('udp4');
    socket.once('error', reject);
    socket.bind(port, '127.0.0.1', () => {
      socket.off('error', reject);
      resolve(socket);
    });
  });
}

export class FakePeer {
  readonly name = 'Fake Mac';
  control!: Socket;
  data!: Socket;
  /** MIDI messages received from the driver. */
  received: number[][] = [];
  /** Clock syncs (count 0) the driver started. */
  syncs = 0;
  /** Clock sync replies (count 1) we got from the driver. */
  syncReplies = 0;
  byes = 0;
  /** As responder: refuse invitations. */
  refuse = false;
  /** As responder: stop answering clock syncs. */
  silent = false;
  #driverSsrc: number | undefined;
  #driverData: RemoteInfo | undefined;
  #driverControl: RemoteInfo | undefined;
  #decoder = new RtpMidiDecoder();
  #sequence = 0;
  #waiting: ((packet: ReturnType<typeof decodeSession>) => void) | undefined;

  get port(): number {
    return this.control.address().port;
  }

  async start(): Promise<void> {
    for (;;) {
      const port = 40_000 + Math.floor(Math.random() * 10_000) * 2;
      try {
        this.control = await bind(port);
        try {
          this.data = await bind(port + 1);
          break;
        } catch {
          this.control.close();
        }
      } catch {
        // try another pair
      }
    }
    this.control.on('message', (msg, from) => this.#receive(msg, from, this.control));
    this.data.on('message', (msg, from) => this.#receive(msg, from, this.data));
  }

  /** Start a session with a driver waiting on `port` (control) and `port + 1` (data). */
  async invite(port: number): Promise<void> {
    const invitation = encodeExchange({
      command: 'IN',
      version: 2,
      token: 1234,
      ssrc: SSRC,
      name: this.name,
    });
    for (const [socket, to] of [
      [this.control, port],
      [this.data, port + 1],
    ] as const) {
      const answer = new Promise<ReturnType<typeof decodeSession>>((resolve) => {
        this.#waiting = resolve;
      });
      socket.send(invitation, to, '127.0.0.1');
      const packet = await answer;
      if (packet?.command !== 'OK' || packet.token !== 1234) {
        throw new Error(`Unexpected answer ${JSON.stringify(packet)}`);
      }
      this.#driverSsrc = packet.ssrc;
    }
    this.#driverData = { address: '127.0.0.1', port: port + 1, family: 'IPv4', size: 0 };
    this.#driverControl = { address: '127.0.0.1', port, family: 'IPv4', size: 0 };
  }

  /** As initiator: one clock sync with the driver. */
  sync(): void {
    const { address, port } = this.#driverData!;
    this.data.send(encodeSync({ ssrc: SSRC, count: 0, timestamps: [1n, 0n, 0n] }), port, address);
  }

  sendMidi(messages: number[][]): void {
    const { address, port } = this.#driverData!;
    this.data.send(encodeRtpMidi(++this.#sequence, 0, SSRC, messages), port, address);
  }

  bye(): void {
    const { address, port } = this.#driverControl!;
    this.control.send(
      encodeExchange({ command: 'BY', version: 2, token: 0, ssrc: SSRC }),
      port,
      address,
    );
  }

  get driverSsrc(): number | undefined {
    return this.#driverSsrc;
  }

  #receive(msg: Buffer, from: RemoteInfo, socket: Socket): void {
    if (isRtpMidi(msg)) {
      this.received.push(...(this.#decoder.decode(msg)?.messages ?? []));
      return;
    }
    const packet = decodeSession(msg);
    if (!packet) return;
    if (this.#waiting && (packet.command === 'OK' || packet.command === 'NO')) {
      const resolve = this.#waiting;
      this.#waiting = undefined;
      resolve(packet);
      return;
    }
    switch (packet.command) {
      case 'IN':
        // As responder.
        this.#driverSsrc = packet.ssrc;
        if (socket === this.control) this.#driverControl = from;
        else this.#driverData = from;
        socket.send(
          encodeExchange({
            command: this.refuse ? 'NO' : 'OK',
            version: 2,
            token: packet.token,
            ssrc: SSRC,
            name: this.name,
          }),
          from.port,
          from.address,
        );
        return;
      case 'CK':
        if (packet.count === 0) {
          this.syncs++;
          if (this.silent) return;
          socket.send(
            encodeSync({
              ssrc: SSRC,
              count: 1,
              timestamps: [packet.timestamps[0], 5n, 0n],
            }),
            from.port,
            from.address,
          );
        } else if (packet.count === 1) {
          this.syncReplies++;
        }
        return;
      case 'BY':
        this.byes++;
        return;
      default:
        return;
    }
  }

  async stop(): Promise<void> {
    await Promise.all(
      [this.control, this.data].map(
        (s) => new Promise<void>((resolve) => (s ? s.close(() => resolve()) : resolve())),
      ),
    );
  }
}
