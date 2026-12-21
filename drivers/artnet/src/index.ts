/**
 * Generic Art-Net driver: sends DMX and reports DMX received from a lighting console.
 *
 * It has one entity, `dmx`, with the `dmx` capability. What it sends is written in automations
 * and on dashboard buttons (`dmx.set`, `dmx.blackout`), so the device itself needs no list of
 * channels. Received DMX becomes events (`trigger: dmx` in an automation); the driver diffs only
 * the channels some trigger watches, as `subscriptionsChanged` tells it, so a console streaming
 * 44 frames a second of several universes costs a few comparisons per frame.
 *
 * Sending: every universe sent to has a 512-channel buffer here, sent whole. A change is sent
 * within one frame interval (at most ~44 frames a second per universe) and the buffer is
 * resent every `refresh` seconds, as Art-Net nodes expect, even when nothing changes. Enlighten
 * therefore owns the whole universe it sends to: channels never set are sent as 0.
 *
 * Receiving: a socket on UDP 6454 takes ArtDmx from anywhere and answers ArtPoll, so consoles
 * that send only to nodes they have discovered (unicast) include this server.
 */
import dgram from 'node:dgram';
import { isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';
import {
  DriverError,
  defineDriver,
  type DeviceConfig,
  type Driver,
  type DriverContext,
  type DriverInstance,
  type EventSubscription,
  type LocalCommand,
} from '@enlighten/core';
import { manifest } from './manifest.ts';
import {
  ARTNET_PORT,
  decodeArtDmx,
  encodeArtDmx,
  encodeArtPollReply,
  isArtPoll,
  opcodeOf,
  OP_DMX,
  pollReplyGroups,
} from './protocol.ts';

export { manifest };

export interface ArtNetOptions {
  /** The port to listen on (default 6454). Tests use a free port. */
  listenPort?: number;
  /** The port ArtDmx is sent to (default 6454). */
  sendPort?: number;
  /** The port ArtPollReply is sent to (default 6454, as the spec says). */
  pollReplyPort?: number;
  /** Shortest time between two frames of one universe (default 23 ms, ~44 Hz). */
  frameIntervalMs?: number;
  /** Fade step (default 25 ms, 40 steps a second). */
  fadeIntervalMs?: number;
}

const ENTITY = 'dmx';
/** A universe that sent nothing for this long is no longer shown as active in poll replies. */
const ACTIVE_FOR_MS = 3_000;
/** Received universes remembered, at most; a stray sender can't grow memory without bound. */
const MAX_RECEIVED_UNIVERSES = 256;

interface Fade {
  from: number;
  to: number;
  start: number;
  durationMs: number;
}

interface Settings {
  target: string;
  universe: number;
  listen: boolean;
  bind: string;
  refreshMs: number;
  name: string;
}

function readSettings(config: DeviceConfig): Settings {
  const text = (key: string, fallback: string) =>
    typeof config[key] === 'string' ? (config[key] as string).trim() : fallback;
  const number = (key: string, fallback: number) =>
    typeof config[key] === 'number' ? (config[key] as number) : fallback;
  return {
    target: text('target', ''),
    universe: number('universe', 0),
    listen: config.listen !== false,
    bind: text('bind', ''),
    refreshMs: Math.round(number('refresh', 1) * 1000),
    name: text('name', 'Enlighten') || 'Enlighten',
  };
}

/** Every IPv4 address of this machine, to recognise our own packets. */
function localAddresses(): { all: Set<string>; first: string | undefined } {
  const all = new Set<string>(['127.0.0.1']);
  let first: string | undefined;
  for (const list of Object.values(networkInterfaces())) {
    for (const address of list ?? []) {
      if (address.family !== 'IPv4') continue;
      all.add(address.address);
      if (!address.internal) first ??= address.address;
    }
  }
  return { all, first };
}

/** One number, or a list of them, from a trigger filter. */
function numbers(value: unknown): number[] {
  const list = Array.isArray(value) ? value : [value];
  return list.filter((n): n is number => typeof n === 'number' && Number.isInteger(n));
}

function bindSocket(socket: dgram.Socket, port: number, address: string | undefined) {
  return new Promise<void>((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException) => {
      socket.close();
      const where = `${address || 'all interfaces'}, UDP port ${port}`;
      if (error.code === 'EADDRINUSE') {
        reject(new Error(`Another program is already receiving Art-Net (${where})`));
      } else if (error.code === 'EACCES') {
        reject(new Error(`Not allowed to listen on ${where}`));
      } else if (error.code === 'EADDRNOTAVAIL') {
        reject(new Error(`This server has no address ${address}`));
      } else reject(error);
    };
    socket.once('error', onError);
    socket.bind({ port, ...(address ? { address } : {}) }, () => {
      socket.off('error', onError);
      resolve();
    });
  });
}

class ArtNetNode implements DriverInstance {
  readonly #ctx: DriverContext;
  readonly #listenPort: number;
  readonly #sendPort: number;
  readonly #pollReplyPort: number;
  readonly #frameIntervalMs: number;
  readonly #fadeIntervalMs: number;

  #settings: Settings = readSettings({});
  #sender: dgram.Socket | undefined;
  #receiver: dgram.Socket | undefined;
  #locals = new Set<string>();
  #announceIp = '0.0.0.0';

  // Output
  readonly #buffers = new Map<number, Uint8Array>();
  readonly #fades = new Map<number, Map<number, Fade>>();
  readonly #dirty = new Set<number>();
  readonly #lastSent = new Map<number, number>();
  #sequence = 0;
  #flushTimer: NodeJS.Timeout | undefined;
  #fadeTimer: NodeJS.Timeout | undefined;
  #refreshTimer: NodeJS.Timeout | undefined;

  // Input
  /** Watched channels by universe; -1 holds channels watched on any universe. */
  #watched = new Map<number, Set<number>>();
  /** Universes announced in ArtPollReply. */
  #announced: number[] = [];
  readonly #lastFrames = new Map<number, Uint8Array>();
  readonly #receivedAt = new Map<number, number>();

  constructor(ctx: DriverContext, options: ArtNetOptions) {
    this.#ctx = ctx;
    this.#listenPort = options.listenPort ?? ARTNET_PORT;
    this.#sendPort = options.sendPort ?? ARTNET_PORT;
    this.#pollReplyPort = options.pollReplyPort ?? ARTNET_PORT;
    this.#frameIntervalMs = options.frameIntervalMs ?? 23;
    this.#fadeIntervalMs = options.fadeIntervalMs ?? 25;
  }

  async init(config: DeviceConfig): Promise<void> {
    const settings = readSettings(config);
    this.#settings = settings;
    for (const [key, value] of [
      ['Send to', settings.target],
      ['Local address', settings.bind],
    ] as const) {
      if (value !== '' && !isIPv4(value)) {
        this.#ctx.updateStatus('bad_config', `${key} is not an IPv4 address`);
        throw new Error(`${key} "${value}" is not an IPv4 address`);
      }
    }

    const locals = localAddresses();
    this.#locals = locals.all;
    this.#announceIp = settings.bind || locals.first || '0.0.0.0';

    this.#ctx.setEntities([{ key: ENTITY, name: 'DMX', capabilities: { dmx: {} } }]);
    this.#announced = [settings.universe];

    if (settings.target) {
      const sender = dgram.createSocket({ type: 'udp4' });
      this.#sender = sender;
      await bindSocket(sender, 0, settings.bind || undefined);
      sender.setBroadcast(true);
      sender.on('error', (error) => this.#ctx.connectionLost(`Sending failed: ${error.message}`));
      this.#refreshTimer = setInterval(
        () => this.#refresh(),
        Math.max(50, Math.min(250, settings.refreshMs / 4)),
      );
    }

    if (settings.listen) {
      const receiver = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      this.#receiver = receiver;
      await bindSocket(receiver, this.#listenPort, settings.bind || undefined);
      receiver.on('message', (packet, from) => this.#receive(packet, from));
      receiver.on('error', (error) =>
        this.#ctx.connectionLost(`Receiving failed: ${error.message}`),
      );
    }

    if (!settings.target && !settings.listen) {
      this.#ctx.updateStatus(
        'bad_config',
        'Give an address to send to, turn on receiving, or both',
      );
    }
  }

  async destroy(): Promise<void> {
    clearTimeout(this.#flushTimer);
    clearInterval(this.#fadeTimer);
    clearInterval(this.#refreshTimer);
    this.#flushTimer = this.#fadeTimer = this.#refreshTimer = undefined;
    for (const socket of [this.#sender, this.#receiver]) {
      try {
        socket?.close();
      } catch {
        // Already closed.
      }
    }
    this.#sender = this.#receiver = undefined;
    this.#buffers.clear();
    this.#fades.clear();
    this.#dirty.clear();
    this.#lastSent.clear();
    this.#lastFrames.clear();
    this.#receivedAt.clear();
  }

  async handleCommand(command: LocalCommand): Promise<void> {
    if (command.capability !== 'dmx') {
      throw new DriverError('unsupported', 'This device only sends DMX');
    }
    if (!this.#sender) {
      throw new DriverError('unavailable', 'No address to send to: set "Send to" on the device');
    }
    if (command.action === 'set') {
      const { universe, channel, value, values, fade } = command.params;
      this.#set(universe ?? this.#settings.universe, channel, values ?? [value ?? 0], fade ?? 0);
    } else {
      const { universe, fade } = command.params;
      this.#set(universe ?? this.#settings.universe, 1, new Array<number>(512).fill(0), fade ?? 0);
    }
  }

  subscriptionsChanged(subscriptions: readonly EventSubscription[]): void {
    const watched = new Map<number, Set<number>>();
    const announced = new Set<number>([this.#settings.universe]);
    for (const subscription of subscriptions) {
      if (subscription.key !== ENTITY || subscription.capability !== 'dmx') continue;
      for (const filter of subscription.filters) {
        const channels = numbers(filter.channel).filter((c) => c >= 1 && c <= 512);
        const universes = filter.universe === undefined ? [-1] : numbers(filter.universe);
        for (const universe of universes) {
          if (universe >= 0) announced.add(universe);
          let set = watched.get(universe);
          if (!set) watched.set(universe, (set = new Set()));
          for (const channel of channels) set.add(channel);
        }
      }
    }
    this.#watched = watched;
    this.#announced = [...announced];
  }

  // ---------- Output ----------

  #buffer(universe: number): Uint8Array {
    let buffer = this.#buffers.get(universe);
    if (!buffer) this.#buffers.set(universe, (buffer = new Uint8Array(512)));
    return buffer;
  }

  #set(universe: number, channel: number, values: number[], fadeSeconds: number): void {
    const buffer = this.#buffer(universe);
    let fades = this.#fades.get(universe);
    const now = Date.now();
    values.forEach((value, i) => {
      const index = channel - 1 + i;
      if (index >= 512) return;
      fades?.delete(index); // a new value replaces a running fade
      if (fadeSeconds > 0 && buffer[index] !== value) {
        if (!fades) this.#fades.set(universe, (fades = new Map()));
        fades.set(index, {
          from: buffer[index]!,
          to: value,
          start: now,
          durationMs: fadeSeconds * 1000,
        });
      } else buffer[index] = value;
    });
    if (fades?.size) this.#startFading();
    this.#markDirty(universe);
  }

  #startFading(): void {
    this.#fadeTimer ??= setInterval(() => this.#stepFades(), this.#fadeIntervalMs);
  }

  #stepFades(): void {
    const now = Date.now();
    for (const [universe, fades] of this.#fades) {
      const buffer = this.#buffer(universe);
      let changed = false;
      for (const [index, fade] of fades) {
        const t = Math.min(1, (now - fade.start) / fade.durationMs);
        const value = Math.round(fade.from + (fade.to - fade.from) * t);
        if (buffer[index] !== value) {
          buffer[index] = value;
          changed = true;
        }
        if (t >= 1) fades.delete(index);
      }
      if (fades.size === 0) this.#fades.delete(universe);
      if (changed) this.#markDirty(universe);
    }
    if (this.#fades.size === 0) {
      clearInterval(this.#fadeTimer);
      this.#fadeTimer = undefined;
    }
  }

  #markDirty(universe: number): void {
    this.#dirty.add(universe);
    this.#scheduleFlush();
  }

  #scheduleFlush(): void {
    if (this.#flushTimer || this.#dirty.size === 0) return;
    const now = Date.now();
    let due = Infinity;
    for (const universe of this.#dirty) {
      due = Math.min(due, (this.#lastSent.get(universe) ?? -Infinity) + this.#frameIntervalMs);
    }
    this.#flushTimer = setTimeout(() => this.#flush(), Math.max(0, due - now));
  }

  #flush(): void {
    this.#flushTimer = undefined;
    const now = Date.now();
    for (const universe of [...this.#dirty]) {
      if (now - (this.#lastSent.get(universe) ?? -Infinity) < this.#frameIntervalMs) continue;
      this.#dirty.delete(universe);
      this.#send(universe);
    }
    this.#scheduleFlush();
  }

  /** Keep-alive: resend any universe not sent for `refresh` seconds. */
  #refresh(): void {
    const now = Date.now();
    for (const universe of this.#buffers.keys()) {
      if (now - (this.#lastSent.get(universe) ?? 0) >= this.#settings.refreshMs) {
        this.#dirty.delete(universe);
        this.#send(universe);
      }
    }
  }

  #send(universe: number): void {
    const sender = this.#sender;
    if (!sender) return;
    this.#sequence = (this.#sequence % 255) + 1; // 1–255; 0 would mean "not sequenced"
    const packet = encodeArtDmx({
      sequence: this.#sequence,
      physical: 0,
      universe,
      data: this.#buffer(universe),
    });
    this.#lastSent.set(universe, Date.now());
    sender.send(packet, this.#sendPort, this.#settings.target);
  }

  // ---------- Input ----------

  #receive(packet: Buffer, from: dgram.RemoteInfo): void {
    const opcode = opcodeOf(packet);
    if (opcode === OP_DMX) {
      // Our own frames come back when sending to a broadcast address.
      const own = this.#sender?.address();
      if (own && from.port === own.port && this.#locals.has(from.address)) return;
      const dmx = decodeArtDmx(packet);
      if (dmx) this.#frame(dmx.universe, dmx.data);
    } else if (isArtPoll(packet)) {
      this.#replyToPoll(from.address);
    }
  }

  #frame(universe: number, data: Uint8Array): void {
    const last = this.#lastFrames.get(universe);
    if (!last && this.#lastFrames.size >= MAX_RECEIVED_UNIVERSES) return;
    this.#receivedAt.set(universe, Date.now());
    this.#lastFrames.set(universe, data);
    // The first frame of a universe is where it starts, not a change.
    if (!last) return;
    const report = (channels: Set<number> | undefined, seen: Set<number>) => {
      for (const channel of channels ?? []) {
        if (seen.has(channel)) continue;
        seen.add(channel);
        const value = data[channel - 1];
        const previous = last[channel - 1];
        if (value === undefined || previous === undefined || value === previous) continue;
        this.#ctx.emitEvent(ENTITY, 'dmx', { universe, channel, value, previous });
      }
    };
    const seen = new Set<number>();
    report(this.#watched.get(universe), seen);
    report(this.#watched.get(-1), seen);
  }

  #replyToPoll(address: string): void {
    const receiver = this.#receiver;
    if (!receiver) return;
    const now = Date.now();
    pollReplyGroups(this.#announced).forEach((group, i) => {
      const packet = encodeArtPollReply({
        ip: this.#announceIp,
        shortName: this.#settings.name,
        longName: `${this.#settings.name} (Enlighten Art-Net)`,
        net: group.net,
        sub: group.sub,
        outputs: group.outputs,
        bindIndex: i + 1,
        active: group.universes.map(
          (u) => now - (this.#receivedAt.get(u) ?? -Infinity) < ACTIVE_FOR_MS,
        ),
      });
      receiver.send(packet, this.#pollReplyPort, address);
    });
  }
}

export function createArtNetDriver(options: ArtNetOptions = {}): Driver {
  return defineDriver({ manifest, create: (ctx) => new ArtNetNode(ctx, options) });
}

export default createArtNetDriver();
