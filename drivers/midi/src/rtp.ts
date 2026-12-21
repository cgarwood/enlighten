/**
 * RTP-MIDI (AppleMIDI) sessions over UDP: two sockets, a control port and the data port above
 * it. Enlighten either waits for invitations (as a "Network MIDI" session that a Mac or a PC
 * running rtpMIDI connects to) or invites a peer itself.
 *
 * A session is set up with an invitation on each port (IN, answered OK), kept alive with clock
 * sync (CK) exchanges, which the initiator starts, and ended with BY. MIDI travels on the data
 * port in RTP packets.
 */
import { createSocket, type RemoteInfo, type Socket } from 'node:dgram';
import { randomInt } from 'node:crypto';
import {
  APPLEMIDI_VERSION,
  decodeSession,
  encodeExchange,
  encodeFeedback,
  encodeRtpMidi,
  encodeSync,
  isRtpMidi,
  RtpMidiDecoder,
  type ExchangePacket,
} from './protocol.ts';

interface Address {
  address: string;
  port: number;
}

interface Peer {
  ssrc: number;
  name: string;
  control: Address;
  data?: Address;
  decoder: RtpMidiDecoder;
  lastHeard: number;
  lastFeedback: number;
}

export interface RtpSessionEvents {
  /** Complete MIDI messages from a peer. */
  onMessages(messages: number[][]): void;
  /** The set of connected peers changed (their names). */
  onPeers(names: string[]): void;
  log(level: 'debug' | 'info' | 'warn', message: string): void;
}

export interface RtpSessionOptions extends RtpSessionEvents {
  /** The name announced to peers. */
  name: string;
  /** Control port to bind; the data port is the one above. 0 picks a free pair. */
  port: number;
  /** Address to bind; all interfaces by default. */
  bindAddress?: string;
  /** Drop a peer we haven't heard from for this long (it should sync every 10–60 s). */
  peerTimeoutMs?: number;
}

const now = () => performance.now();

export class RtpMidiSession {
  readonly ssrc = randomInt(1, 0xffffffff);
  readonly #options: RtpSessionOptions;
  readonly #started = now();
  #control: Socket | undefined;
  #data: Socket | undefined;
  #peers = new Map<number, Peer>();
  #sequence = randomInt(0, 0xffff);
  #sweepTimer: NodeJS.Timeout | undefined;
  /** Pending answers to our own invitations and syncs, by token or by "CK". */
  #waiters = new Set<(packet: ReturnType<typeof decodeSession>, from: RemoteInfo) => boolean>();
  #closed = false;

  constructor(options: RtpSessionOptions) {
    this.#options = options;
  }

  /** The control port actually bound. */
  get port(): number {
    return this.#control?.address().port ?? 0;
  }

  get peerNames(): string[] {
    return [...this.#peers.values()].filter((p) => p.data).map((p) => p.name);
  }

  get connected(): boolean {
    return this.peerNames.length > 0;
  }

  /** Clock in 100 µs units since the session began, as AppleMIDI counts. */
  timestamp(): bigint {
    return BigInt(Math.floor((now() - this.#started) * 10));
  }

  /** Bind the control and data ports. */
  async open(): Promise<void> {
    const { port, bindAddress } = this.#options;
    if (port !== 0) {
      await this.#bindPair(port, bindAddress);
    } else {
      // Pick a free even port with a free one above it.
      let lastError: unknown;
      for (let attempt = 0; attempt < 20; attempt++) {
        try {
          await this.#bindPair(randomInt(20_000, 30_000) * 2, bindAddress);
          lastError = undefined;
          break;
        } catch (error) {
          lastError = error;
        }
      }
      if (lastError) throw lastError;
    }
    const timeout = this.#options.peerTimeoutMs ?? 90_000;
    this.#sweepTimer = setInterval(
      () => {
        const cutoff = now() - timeout;
        let changed = false;
        for (const [ssrc, peer] of this.#peers) {
          if (peer.lastHeard < cutoff) {
            this.#options.log('info', `MIDI session with ${peer.name} timed out`);
            this.#peers.delete(ssrc);
            changed = true;
          }
        }
        if (changed) this.#announce();
      },
      Math.min(5_000, timeout),
    );
  }

  async #bindPair(port: number, address: string | undefined): Promise<void> {
    const control = await bindSocket(port, address);
    let data: Socket;
    try {
      data = await bindSocket(port + 1, address);
    } catch (error) {
      control.close();
      throw error;
    }
    this.#control = control;
    this.#data = data;
    control.on('message', (msg, from) => this.#receive(msg, from, 'control'));
    data.on('message', (msg, from) => this.#receive(msg, from, 'data'));
    // A socket error (e.g. ICMP unreachable on some platforms) must not crash the driver.
    control.on('error', (e) => this.#options.log('warn', `MIDI control socket: ${e.message}`));
    data.on('error', (e) => this.#options.log('warn', `MIDI data socket: ${e.message}`));
  }

  /** Send messages to every connected peer. Returns how many peers it went to. */
  send(messages: number[][]): number {
    const data = this.#data;
    if (!data) return 0;
    const peers = [...this.#peers.values()].filter((p) => p.data);
    if (peers.length === 0) return 0;
    this.#sequence = (this.#sequence + 1) & 0xffff;
    const packet = encodeRtpMidi(
      this.#sequence,
      Number(this.timestamp() & 0xffffffffn),
      this.ssrc,
      messages,
    );
    for (const peer of peers) data.send(packet, peer.data!.port, peer.data!.address);
    return peers.length;
  }

  /**
   * Invite a peer, as the session initiator: on its control port, then its data port. Rejects
   * if it refuses or doesn't answer.
   */
  async invite(host: string, port: number, attempts = 4, waitMs = 1_000): Promise<string> {
    const token = randomInt(1, 0xffffffff);
    const invitation = encodeExchange({
      command: 'IN',
      version: APPLEMIDI_VERSION,
      token,
      ssrc: this.ssrc,
      name: this.#options.name,
    });
    let answer: ExchangePacket | undefined;
    for (const [socket, to] of [
      [this.#control!, port],
      [this.#data!, port + 1],
    ] as const) {
      answer = await this.#ask(
        () => socket.send(invitation, to, host),
        (packet) =>
          (packet?.command === 'OK' || packet?.command === 'NO') && packet.token === token
            ? packet
            : undefined,
        attempts,
        waitMs,
      );
      if (!answer) throw new Error(`No answer from ${host}:${to}`);
      if (answer.command === 'NO') throw new Error(`${host} refused the MIDI session`);
    }
    const name = answer!.name || host;
    this.#peers.set(answer!.ssrc, {
      ssrc: answer!.ssrc,
      name,
      control: { address: host, port },
      data: { address: host, port: port + 1 },
      decoder: new RtpMidiDecoder(),
      lastHeard: now(),
      lastFeedback: 0,
    });
    this.#announce();
    return name;
  }

  /**
   * As initiator, run one clock sync with the peers we invited. Resolves true if one answered.
   */
  async sync(waitMs = 1_000): Promise<boolean> {
    const peers = [...this.#peers.values()].filter((p) => p.data);
    if (peers.length === 0) return false;
    const answer = await this.#ask(
      () => {
        const packet = encodeSync({
          ssrc: this.ssrc,
          count: 0,
          timestamps: [this.timestamp(), 0n, 0n],
        });
        for (const peer of peers) this.#data?.send(packet, peer.data!.port, peer.data!.address);
      },
      // Our own reply to count 1 (count 2) is sent by #receive.
      (packet) => (packet?.command === 'CK' && packet.count === 1 ? packet : undefined),
      1,
      waitMs,
    );
    return answer !== undefined;
  }

  /** Say goodbye to every peer and close the sockets. */
  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    clearInterval(this.#sweepTimer);
    for (const peer of this.#peers.values()) {
      const bye = encodeExchange({
        command: 'BY',
        version: APPLEMIDI_VERSION,
        token: 0,
        ssrc: this.ssrc,
      });
      try {
        this.#control?.send(bye, peer.control.port, peer.control.address);
      } catch {
        // closing anyway
      }
    }
    this.#peers.clear();
    // Give the goodbyes a moment to leave before closing.
    await new Promise((r) => setTimeout(r, 20));
    await Promise.all([closeSocket(this.#control), closeSocket(this.#data)]);
    this.#control = undefined;
    this.#data = undefined;
  }

  /** Send, then wait for an answer `pick` accepts; retries `attempts` times. */
  async #ask<T>(
    send: () => void,
    pick: (packet: ReturnType<typeof decodeSession>, from: RemoteInfo) => T | undefined,
    attempts: number,
    waitMs: number,
  ): Promise<T | undefined> {
    for (let attempt = 0; attempt < attempts && !this.#closed; attempt++) {
      const result = await new Promise<T | undefined>((resolve) => {
        const waiter = (packet: ReturnType<typeof decodeSession>, from: RemoteInfo) => {
          const value = pick(packet, from);
          if (value === undefined) return false;
          clearTimeout(timer);
          this.#waiters.delete(waiter);
          resolve(value);
          return true;
        };
        const timer = setTimeout(() => {
          this.#waiters.delete(waiter);
          resolve(undefined);
        }, waitMs);
        this.#waiters.add(waiter);
        try {
          send();
        } catch (error) {
          this.#options.log('warn', `Sending failed: ${String(error)}`);
        }
      });
      if (result !== undefined) return result;
    }
    return undefined;
  }

  #receive(msg: Buffer, from: RemoteInfo, port: 'control' | 'data'): void {
    if (port === 'data' && isRtpMidi(msg)) {
      const ssrc = msg.readUInt32BE(8);
      const peer = this.#peers.get(ssrc);
      if (!peer?.data) return; // not in a session with us
      peer.lastHeard = now();
      const packet = peer.decoder.decode(msg);
      if (!packet) return;
      if (packet.messages.length > 0) this.#options.onMessages(packet.messages);
      // Receiver feedback lets the sender trim its journal; once a second is plenty.
      if (peer.lastFeedback < now() - 1_000) {
        peer.lastFeedback = now();
        this.#control?.send(
          encodeFeedback({ ssrc: this.ssrc, sequence: packet.sequence }),
          peer.control.port,
          peer.control.address,
        );
      }
      return;
    }

    const packet = decodeSession(msg);
    if (!packet) return;
    let awaited = false;
    for (const waiter of this.#waiters) if (waiter(packet, from)) awaited = true;
    // A clock sync answer still needs our count-2 reply below.
    if (awaited && packet.command !== 'CK') return;

    const socket = port === 'control' ? this.#control : this.#data;
    switch (packet.command) {
      case 'IN': {
        // Someone wants a session with us: accept on whichever port they asked.
        socket?.send(
          encodeExchange({
            command: 'OK',
            version: APPLEMIDI_VERSION,
            token: packet.token,
            ssrc: this.ssrc,
            name: this.#options.name,
          }),
          from.port,
          from.address,
        );
        const existing = this.#peers.get(packet.ssrc);
        if (port === 'control') {
          this.#peers.set(packet.ssrc, {
            ssrc: packet.ssrc,
            name: packet.name || from.address,
            control: { address: from.address, port: from.port },
            decoder: new RtpMidiDecoder(),
            lastHeard: now(),
            lastFeedback: 0,
          });
          if (existing?.data) this.#announce();
        } else if (existing) {
          existing.data = { address: from.address, port: from.port };
          existing.lastHeard = now();
          this.#options.log('info', `MIDI session with ${existing.name} started`);
          this.#announce();
        }
        return;
      }
      case 'BY': {
        const peer = this.#peers.get(packet.ssrc);
        if (peer) {
          this.#peers.delete(packet.ssrc);
          this.#options.log('info', `${peer.name} ended the MIDI session`);
          this.#announce();
        }
        return;
      }
      case 'CK': {
        const peer = this.#peers.get(packet.ssrc);
        if (peer) peer.lastHeard = now();
        const [t1, t2] = packet.timestamps;
        if (packet.count === 0) {
          socket?.send(
            encodeSync({ ssrc: this.ssrc, count: 1, timestamps: [t1, this.timestamp(), 0n] }),
            from.port,
            from.address,
          );
        } else if (packet.count === 1) {
          socket?.send(
            encodeSync({ ssrc: this.ssrc, count: 2, timestamps: [t1, t2, this.timestamp()] }),
            from.port,
            from.address,
          );
        }
        return;
      }
      default:
        return; // OK/NO nobody waits for, RS
    }
  }

  #announce(): void {
    this.#options.onPeers(this.peerNames);
  }
}

function bindSocket(port: number, address: string | undefined): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = createSocket({ type: 'udp4' });
    const onError = (error: Error) => {
      socket.close();
      reject(error);
    };
    socket.once('error', onError);
    socket.bind(port, address, () => {
      socket.off('error', onError);
      resolve(socket);
    });
  });
}

function closeSocket(socket: Socket | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (!socket) return resolve();
    try {
      socket.close(() => resolve());
    } catch {
      resolve();
    }
  });
}
