/**
 * Generic MIDI: sends the `midi` capability's actions (notes, control changes, program
 * changes, raw bytes) and reports every incoming message as a `midi` event, which automations
 * trigger on with `trigger: midi`. Nothing is configured per message: what to send is written
 * in automations and on buttons, and what to listen for is the automations' triggers.
 *
 * Three ways to reach MIDI gear:
 * - `rtp-listen`: a network MIDI (RTP-MIDI / AppleMIDI) session that a Mac or a PC running
 *   rtpMIDI connects to. Works from Docker with no native code.
 * - `rtp-connect`: Enlighten starts the network session with a host.
 * - `port`: the computer's own MIDI ports (USB interfaces), through the native
 *   `@julusian/midi` module, loaded only in this mode so the driver still runs where the
 *   module can't load.
 */
import {
  DriverError,
  defineDriver,
  type DeviceConfig,
  type Driver,
  type DriverContext,
  type DriverInstance,
  type LocalCommand,
} from '@enlighten/core';
import { manifest } from './manifest.ts';
import {
  controlChange,
  describeEvent,
  noteOff,
  noteOn,
  pitchBend,
  programChange,
  splitMessages,
  toEvent,
  ValueTracker,
} from './protocol.ts';
import { RtpMidiSession } from './rtp.ts';

/** The computer's MIDI ports, as the driver needs them; see {@link loadNativePorts}. */
export interface MidiPorts {
  inputNames(): string[];
  outputNames(): string[];
  openInput(index: number, onMessage: (message: number[]) => void): { close(): void };
  openOutput(index: number): { send(message: number[]): void; close(): void };
  /** Release anything held for listing ports. */
  dispose(): void;
}

/** The ports through `@julusian/midi`. Throws if the native module can't load. */
export async function loadNativePorts(): Promise<MidiPorts> {
  const midi = await import('@julusian/midi');
  // Constructing a port is what loads the native library; this throws if it can't.
  const probeIn = new midi.Input();
  const probeOut = new midi.Output();
  const names = (port: { getPortCount(): number; getPortName(i: number): string }) =>
    Array.from({ length: port.getPortCount() }, (_, i) => port.getPortName(i));
  return {
    inputNames: () => names(probeIn),
    outputNames: () => names(probeOut),
    openInput(index, onMessage) {
      const input = new midi.Input();
      // Keep SysEx; drop timing clock and active sensing, which no one triggers on.
      input.ignoreTypes(false, true, true);
      input.on('message', (_delta: number, message: number[]) => onMessage(message));
      input.openPort(index);
      return {
        close() {
          input.closePort();
          input.destroy();
        },
      };
    },
    openOutput(index) {
      const output = new midi.Output();
      output.openPort(index);
      return {
        send: (message) => output.sendMessage(message),
        close() {
          output.closePort();
          output.destroy();
        },
      };
    },
    dispose() {
      probeIn.destroy();
      probeOut.destroy();
    },
  };
}

export interface MidiDriverOptions {
  /** How port mode reaches the ports; tests pass a fake. */
  loadPorts?: () => Promise<MidiPorts>;
  /** Connect mode: clock sync interval once settled (the first three are a second apart). */
  syncIntervalMs?: number;
  /** Connect mode: the peer is gone when no sync has been answered for this long. */
  syncTimeoutMs?: number;
  /** Connect mode: how long to wait for each invitation answer (four tries). */
  inviteWaitMs?: number;
  /** Port mode: how often to check that the ports are still there. */
  portCheckMs?: number;
}

const ENTITY = 'midi';
const LAST = 'last-message';
/** The last-message entity changes at most this often, however busy the input is. */
const LAST_MESSAGE_INTERVAL_MS = 250;

/** Find a port by part of its name, ignoring case. */
function findPort(names: string[], wanted: string, kind: string): number {
  const needle = wanted.toLowerCase();
  const index = names.findIndex((n) => n.toLowerCase().includes(needle));
  if (index === -1) {
    const available = names.length > 0 ? names.map((n) => `"${n}"`).join(', ') : 'none';
    throw new Error(`No MIDI ${kind} port matches "${wanted}". Available: ${available}`);
  }
  return index;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The messages a command sends. */
function messagesFor(command: LocalCommand): number[][] {
  if (command.capability !== 'midi') {
    throw new DriverError('unsupported', 'This device only sends MIDI');
  }
  switch (command.action) {
    case 'noteOn': {
      const p = command.params;
      return [noteOn(p.channel, p.note, p.velocity ?? 127)];
    }
    case 'noteOff': {
      const p = command.params;
      return [noteOff(p.channel, p.note, p.velocity ?? 0)];
    }
    case 'controlChange': {
      const p = command.params;
      return [controlChange(p.channel, p.controller, p.value)];
    }
    case 'programChange':
      return [programChange(command.params.channel, command.params.program)];
    case 'pitchBend':
      return [pitchBend(command.params.channel, command.params.value)];
    case 'send': {
      const messages = splitMessages(command.params.bytes);
      if (messages.length === 0) {
        throw new DriverError('invalid_params', 'The bytes hold no complete MIDI message');
      }
      return messages;
    }
  }
}

class MidiInstance implements DriverInstance {
  readonly #ctx: DriverContext;
  readonly #options: MidiDriverOptions;
  #session: RtpMidiSession | undefined;
  #ports: MidiPorts | undefined;
  #input: { close(): void } | undefined;
  #output: { send(message: number[]): void; close(): void } | undefined;
  #timers: NodeJS.Timeout[] = [];
  #tracker = new ValueTracker();
  #lastText: string | undefined;
  #lastTimer: NodeJS.Timeout | undefined;
  #destroyed = false;

  constructor(ctx: DriverContext, options: MidiDriverOptions) {
    this.#ctx = ctx;
    this.#options = options;
  }

  async init(config: DeviceConfig): Promise<void> {
    this.#destroyed = false;
    this.#tracker = new ValueTracker();
    this.#ctx.setEntities([
      { key: ENTITY, name: 'MIDI', capabilities: { midi: {} } },
      { key: LAST, name: 'Last message received', capabilities: { status: {} } },
    ]);
    this.#ctx.updateState(LAST, 'status', { value: 'Nothing received yet', severity: 'ok' });

    const mode = String(config.mode ?? 'rtp-listen');
    const name = String(config.name || 'Enlighten');
    const port = Number(config.port ?? 5004);
    switch (mode) {
      case 'rtp-connect':
        return this.#connect(name, String(config.host ?? '').trim(), port);
      case 'port':
        return this.#openPorts(
          String(config.inputPort ?? '').trim(),
          String(config.outputPort ?? '').trim(),
        );
      default:
        return this.#listen(name, port);
    }
  }

  async #listen(name: string, port: number): Promise<void> {
    const waiting = `Waiting for a session on port ${port}`;
    const session = this.#newSession(name, port, (peers) =>
      this.#ctx.updateStatus('ok', peers.length > 0 ? `Connected: ${peers.join(', ')}` : waiting),
    );
    await this.#open(session);
    this.#ctx.updateStatus('ok', waiting);
  }

  async #connect(name: string, host: string, port: number): Promise<void> {
    if (host === '') {
      this.#ctx.updateStatus('bad_config', 'Enter the host to connect to');
      throw new Error('No host to connect to');
    }
    let started = false;
    const session = this.#newSession(name, 0, (peers) => {
      if (started && peers.length === 0) this.#ctx.connectionLost(`${host} ended the session`);
    });
    await this.#open(session);
    const peer = await session.invite(host, port, 4, this.#options.inviteWaitMs ?? 1_000);
    started = true;
    this.#ctx.updateStatus('ok', `Connected: ${peer}`);

    // The initiator keeps the session alive with clock syncs: three quickly, then steadily.
    let answeredAt = performance.now();
    let count = 0;
    const timeoutMs = this.#options.syncTimeoutMs ?? 30_000;
    const schedule = () => {
      const interval = this.#options.syncIntervalMs ?? 10_000;
      const delay = count < 3 ? Math.min(1_000, interval) : interval;
      this.#timers.push(
        setTimeout(() => {
          void (async () => {
            count++;
            if (await session.sync()) answeredAt = performance.now();
            if (this.#destroyed || this.#session !== session) return;
            if (performance.now() - answeredAt > timeoutMs) {
              this.#ctx.connectionLost(`${host} stopped answering`);
              return;
            }
            schedule();
          })();
        }, delay),
      );
    };
    schedule();
  }

  #newSession(name: string, port: number, onPeers: (names: string[]) => void): RtpMidiSession {
    return new RtpMidiSession({
      name,
      port,
      onMessages: (messages) => this.#receive(messages),
      onPeers,
      log: (level, message) => this.#ctx.log(level, message),
    });
  }

  async #open(session: RtpMidiSession): Promise<void> {
    this.#session = session;
    try {
      await session.open();
    } catch (error) {
      throw new Error(`Can't open the network MIDI port: ${describeError(error)}`, {
        cause: error,
      });
    }
  }

  async #openPorts(inputName: string, outputName: string): Promise<void> {
    if (inputName === '' && outputName === '') {
      this.#ctx.updateStatus('bad_config', 'Enter an input port, an output port or both');
      throw new Error('No MIDI port named');
    }
    let ports: MidiPorts;
    try {
      ports = await (this.#options.loadPorts ?? loadNativePorts)();
    } catch (error) {
      this.#ctx.updateStatus(
        'bad_config',
        `MIDI ports are unavailable here: ${describeError(error)}`,
      );
      throw error;
    }
    this.#ports = ports;
    let openedIn: string | undefined;
    let openedOut: string | undefined;
    if (inputName) {
      const names = ports.inputNames();
      const index = findPort(names, inputName, 'input');
      openedIn = names[index];
      this.#input = ports.openInput(index, (message) => this.#receive([message]));
    }
    if (outputName) {
      const names = ports.outputNames();
      const index = findPort(names, outputName, 'output');
      openedOut = names[index];
      this.#output = ports.openOutput(index);
    }
    const opened = [openedIn && `in: ${openedIn}`, openedOut && `out: ${openedOut}`];
    this.#ctx.updateStatus('ok', opened.filter(Boolean).join(', '));

    // A USB interface that is unplugged disappears from the list.
    this.#timers.push(
      setInterval(() => {
        try {
          if (openedIn && !ports.inputNames().includes(openedIn)) {
            this.#ctx.connectionLost(`The MIDI port "${openedIn}" went away`);
          } else if (openedOut && !ports.outputNames().includes(openedOut)) {
            this.#ctx.connectionLost(`The MIDI port "${openedOut}" went away`);
          }
        } catch (error) {
          this.#ctx.connectionLost(`Listing MIDI ports failed: ${describeError(error)}`);
        }
      }, this.#options.portCheckMs ?? 5_000),
    );
  }

  #receive(messages: number[][]): void {
    for (const message of messages) {
      const event = toEvent(message, this.#tracker);
      if (!event) continue;
      this.#ctx.emitEvent(ENTITY, 'midi', event);
      this.#showLast(describeEvent(event));
    }
  }

  /** Show the latest message, at most a few times a second. */
  #showLast(text: string): void {
    this.#lastText = text;
    if (this.#lastTimer) return;
    const flush = () => {
      if (this.#lastText === undefined) {
        this.#lastTimer = undefined;
        return;
      }
      this.#ctx.updateState(LAST, 'status', { value: this.#lastText, severity: 'ok' });
      this.#lastText = undefined;
      this.#lastTimer = setTimeout(flush, LAST_MESSAGE_INTERVAL_MS);
    };
    flush();
  }

  async handleCommand(command: LocalCommand): Promise<void> {
    const messages = messagesFor(command);
    if (this.#session) {
      if (this.#session.send(messages) === 0) {
        throw new DriverError('unavailable', 'No network MIDI session is connected');
      }
      return;
    }
    if (!this.#output) {
      throw new DriverError('unavailable', 'No MIDI output port is configured');
    }
    try {
      for (const message of messages) this.#output.send(message);
    } catch (error) {
      throw new DriverError('device_error', `Sending MIDI failed: ${describeError(error)}`);
    }
  }

  async destroy(): Promise<void> {
    this.#destroyed = true;
    for (const timer of this.#timers) clearTimeout(timer);
    this.#timers = [];
    clearTimeout(this.#lastTimer);
    this.#lastTimer = undefined;
    this.#lastText = undefined;
    const session = this.#session;
    this.#session = undefined;
    await session?.close().catch(() => {});
    for (const closable of [this.#input, this.#output]) {
      try {
        closable?.close();
      } catch {
        // already gone
      }
    }
    this.#input = undefined;
    this.#output = undefined;
    try {
      this.#ports?.dispose();
    } catch {
      // already gone
    }
    this.#ports = undefined;
  }
}

export function createMidiDriver(options: MidiDriverOptions = {}): Driver {
  return defineDriver({ manifest, create: (ctx) => new MidiInstance(ctx, options) });
}

export default createMidiDriver();
