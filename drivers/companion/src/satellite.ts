/**
 * Live buttons, over Companion's Satellite protocol: subscribe to a button's location and
 * Companion sends how it looks, now and whenever it is redrawn. Only subscriptions are used, so
 * Enlighten doesn't appear in Companion as a surface. Read-only: presses go over HTTP, which
 * says when there is no button.
 */
import { Socket } from 'node:net';
import {
  formatSatelliteMessage,
  isTruthy,
  parseLineParameters,
  SatelliteLineBuffer,
  splitSatelliteCommand,
  type ParsedParams,
} from '@companion-app/satellite-protocol/codec';
import { MAX_LINE_LENGTH } from '@companion-app/satellite-protocol/constants';
import { getSatelliteFeatures } from '@companion-app/satellite-protocol/versions';
import { connectTcp } from '@enlighten/driver-kit';
import { locationText, type Location } from './lists.ts';

/** Drawn at twice the size of a Stream Deck key, to look sharp on a tablet. */
const BITMAP_SIZE = 144;
/** Companion hangs up after 5 s of silence. */
const PING_MS = 2_000;
const SILENCE_MS = 8_000;

export interface Face {
  text: string;
  color: string;
  background: string;
  pressed: boolean;
  /** Absent when Companion is too old (before 5.0) to send PNG. */
  png?: Buffer;
}

export interface SatelliteEvents {
  face(location: string, face: Face): void;
  /** Once, unless `close` was called first. */
  closed(reason: string): void;
  debug(text: string): void;
}

const hexColor = (value: string | true | undefined, fallback: string) =>
  typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : fallback;

export function readFace(params: ParsedParams): Face {
  const png = /^data:image\/png;base64,(.+)$/.exec(String(params.BITMAP ?? ''))?.[1];
  return {
    text: typeof params.TEXT === 'string' ? Buffer.from(params.TEXT, 'base64').toString() : '',
    color: hexColor(params.TEXTCOLOR, '#ffffff'),
    background: hexColor(params.COLOR, '#000000'),
    pressed: isTruthy(params.PRESSED),
    ...(png ? { png: Buffer.from(png, 'base64') } : {}),
  };
}

export class SatelliteConnection {
  readonly #socket = new Socket();
  readonly #events: SatelliteEvents;
  readonly #locations: Location[];
  #apiVersion = '';
  #timers: NodeJS.Timeout[] = [];
  #lastHeard = Date.now();
  #done = false;
  /** Settles `connect` once Companion has said whether it allows subscriptions. */
  #ready: { resolve: () => void; reject: (error: Error) => void } | undefined;

  constructor(locations: Location[], events: SatelliteEvents) {
    this.#locations = locations;
    this.#events = events;
  }

  /** Connect and subscribe. Rejects with a reason to show if live buttons can't work. */
  async connect(address: { host: string; port: number; timeoutMs: number }): Promise<void> {
    const lines = new SatelliteLineBuffer(MAX_LINE_LENGTH);
    this.#socket.setEncoding('utf8');
    this.#socket.on('data', (data) => {
      this.#lastHeard = Date.now();
      const { lines: complete, overflow } = lines.push(String(data));
      for (const line of complete) this.#receive(line);
      if (overflow) this.#finish('Companion sent something that isn’t the Satellite protocol');
    });
    try {
      await connectTcp(this.#socket, address);
      this.#socket.on('error', (error) => this.#finish(error.message));
      this.#socket.on('close', () => this.#finish('Companion closed the connection'));
      await new Promise<void>((resolve, reject) => {
        this.#ready = { resolve, reject };
        this.#timers.push(
          setTimeout(
            () => reject(new Error('Companion’s Satellite port didn’t answer')),
            address.timeoutMs,
          ),
        );
      });
      this.#timers.push(
        setInterval(() => {
          if (Date.now() - this.#lastHeard > SILENCE_MS)
            this.#finish('Companion stopped answering');
          else this.#socket.write('PING enlighten\n');
        }, PING_MS),
      );
    } catch (error) {
      this.close();
      throw error;
    }
  }

  close(): void {
    this.#done = true;
    for (const timer of this.#timers) clearTimeout(timer);
    this.#timers = [];
    this.#socket.on('error', () => {});
    this.#socket.destroy();
  }

  #finish(reason: string): void {
    if (this.#done) return;
    // While connecting, `connect` reports it instead.
    const connecting = this.#ready;
    this.close();
    if (connecting) connecting.reject(new Error(reason));
    else this.#events.closed(reason);
  }

  #receive(line: string): void {
    if (this.#done) return;
    const { command, body } = splitSatelliteCommand(line);
    if (command === 'PONG') return;
    const params = parseLineParameters(body);
    switch (command) {
      case 'BEGIN': {
        this.#apiVersion = String(params.ApiVersion ?? '');
        this.#events.debug(
          `Companion ${String(params.CompanionVersion)}, Satellite API ${this.#apiVersion}`,
        );
        // Older versions send no CAPS, so there would be nothing to wait for.
        if (!getSatelliteFeatures(this.#apiVersion, null).caps) {
          this.#finish('Live buttons need Companion 4.3 or later');
        }
        return;
      }
      case 'CAPS':
        this.#subscribe(params);
        return;
      case 'SUB-STATE':
        if (typeof params.SUBID === 'string') this.#events.face(params.SUBID, readFace(params));
        return;
      default:
        if (params.ERROR !== undefined || command === 'ERROR') {
          this.#events.debug(`Companion refused ${command}: ${String(params.MESSAGE)}`);
        }
    }
  }

  #subscribe(caps: ParsedParams): void {
    if (!this.#ready) return;
    const features = getSatelliteFeatures(this.#apiVersion, caps);
    if (!features.subscriptions) {
      this.#finish(
        'Turn on “Enable Button Subscriptions API” in Companion’s settings, under Satellite',
      );
      return;
    }
    const png = features.bitmapFormats && String(caps.BITMAP_FORMATS).split(',').includes('png');
    for (const location of this.#locations) {
      const id = locationText(location);
      this.#socket.write(
        formatSatelliteMessage('ADD-SUB', null, null, {
          SUBID: id,
          LOCATION: id,
          TEXT: true,
          COLORS: 'hex',
          ...(png ? { BITMAP: BITMAP_SIZE, BITMAP_FORMAT: 'png' } : {}),
        }),
      );
    }
    this.#ready.resolve();
    this.#ready = undefined;
  }
}
