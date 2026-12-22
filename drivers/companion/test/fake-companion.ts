/**
 * A fake Companion, written from the source of Companion 5.1.5: its HTTP API and the button
 * subscriptions of its Satellite API.
 */
import http from 'node:http';
import type { Socket } from 'node:net';
import {
  formatSatelliteMessage,
  parseLineParameters,
  SatelliteLineBuffer,
  splitSatelliteCommand,
} from '@companion-app/satellite-protocol/codec';
import { closeServer, FakeTcpServer, listenLocally } from '@enlighten/driver-kit/testing';

export interface FakeButton {
  text: string;
  color?: string;
  background?: string;
  pressed?: boolean;
  png?: Buffer;
}

class FakeSatellite extends FakeTcpServer {
  apiVersion = '1.14.0';
  subscriptionsEnabled = true;
  readonly requested: Record<string, unknown>[] = [];
  readonly #subs = new Map<Socket, Set<string>>();
  readonly #buttons: Map<string, FakeButton>;

  constructor(buttons: Map<string, FakeButton>) {
    super();
    this.#buttons = buttons;
  }

  protected accept(socket: Socket): void {
    this.#subs.set(socket, new Set());
    socket.on('close', () => this.#subs.delete(socket));
    const send = (name: string, status: 'OK' | 'ERROR' | null, args: Record<string, string>) =>
      socket.write(formatSatelliteMessage(name, status, null, args));
    send('BEGIN', null, { CompanionVersion: '5.1.5+fake', ApiVersion: this.apiVersion });
    if (!this.apiVersion.startsWith('1.8')) {
      socket.write(
        `CAPS SUBSCRIPTIONS=${this.subscriptionsEnabled ? 1 : 0} NONSQUARE=1 BITMAP_FORMATS="rgb,png,webp" ROTARY_AMOUNT=1 \n`,
      );
    }
    const buffer = new SatelliteLineBuffer(100_000);
    socket.on('data', (data) => {
      for (const line of buffer.push(String(data)).lines) {
        const { command, body } = splitSatelliteCommand(line);
        const params = parseLineParameters(body);
        if (command === 'PING') socket.write(`PONG ${body} \n`);
        else if (command === 'ADD-SUB' && !this.subscriptionsEnabled) {
          send(command, 'ERROR', { MESSAGE: 'Subscriptions not enabled' });
        } else if (command === 'ADD-SUB') {
          const id = String(params.SUBID);
          this.requested.push({ ...params });
          this.#subs.get(socket)!.add(id);
          send(command, 'OK', { SUBID: id });
          this.#draw(socket, id);
        } else send('ERROR', null, { MESSAGE: `Unknown command: ${command}` });
      }
    });
  }

  draw(location: string): void {
    for (const [socket, subs] of this.#subs) if (subs.has(location)) this.#draw(socket, location);
  }

  #draw(socket: Socket, location: string): void {
    const button = this.#buttons.get(location) ?? { text: '' };
    socket.write(
      formatSatelliteMessage('SUB-STATE', null, null, {
        SUBID: location,
        PRESSED: button.pressed ?? false,
        TYPE: 'BUTTON',
        ...(button.png ? { BITMAP: `data:image/png;base64,${button.png.toString('base64')}` } : {}),
        COLOR: button.background ?? '#000000',
        TEXTCOLOR: button.color ?? '#ffffff',
        TEXT: Buffer.from(button.text).toString('base64'),
      }),
    );
  }
}

export class FakeCompanion {
  /** By location, `1/0/2`. */
  readonly buttons = new Map<string, FakeButton>();
  readonly satellite = new FakeSatellite(this.buttons);
  /** By `connection:name`, custom variables as `custom:name`. */
  readonly variables = new Map<string, unknown>();
  connections: unknown[] = [];
  httpEnabled = true;
  /** Everything asked for with POST, without the `/api`. */
  readonly posts: string[] = [];
  /** Answer `down` requests this much later. */
  downDelayMs = 0;
  readonly #http = http.createServer((req, res) => void this.#answer(req, res));

  async start(port?: number): Promise<{ port: number; satellitePort: number }> {
    return {
      port: await listenLocally(this.#http, port),
      satellitePort: await this.satellite.listen(),
    };
  }

  async stop(): Promise<void> {
    await Promise.allSettled([closeServer(this.#http), this.satellite.close()]);
  }

  set(location: string, button: FakeButton): void {
    this.buttons.set(location, button);
    this.satellite.draw(location);
  }

  async #answer(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url!, 'http://companion');
    const parts = url.pathname.split('/').slice(2).map(decodeURIComponent);
    const reply = (status: number, body = '', type = 'text/html; charset=utf-8') =>
      res.writeHead(status, { 'content-type': type }).end(status === 204 ? undefined : body);
    if (!this.httpEnabled) return void reply(403);
    if (req.method === 'POST') {
      if (parts.at(-1) === 'down' && this.downDelayMs) {
        await new Promise((resolve) => setTimeout(resolve, this.downDelayMs));
      }
      this.posts.push(`/${parts.join('/')}${url.search}`);
    }

    if (parts[0] === 'location') {
      return void (this.buttons.has(parts.slice(1, 4).join('/')) ? reply(200, 'ok') : reply(204));
    }
    if (parts[0] === 'connections') {
      if (parts.length === 1) {
        return void reply(200, JSON.stringify(this.connections), 'application/json');
      }
      return void reply(200, '{}', 'application/json');
    }
    const custom = parts[0] === 'custom-variable';
    const key = custom ? `custom:${parts[1]}` : `${parts[1]}:${parts[2]}`;
    if (!this.variables.has(key)) return void reply(404, 'Not found');
    if (req.method === 'POST') {
      this.variables.set(key, url.searchParams.get('value'));
      return void reply(200, 'ok');
    }
    const value = this.variables.get(key);
    if (typeof value === 'string' || typeof value === 'number') return void reply(200, `${value}`);
    reply(200, JSON.stringify(value), 'application/json; charset=utf-8');
  }
}
