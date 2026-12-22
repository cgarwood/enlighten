/**
 * Fake Shelly devices, built from Shelly's API documentation, so they can't catch a misreading
 * of it: only real devices can. `FakeGen2` is a two-relay metered device speaking JSON-RPC
 * over a WebSocket; `FakeGen1` is a Shelly 2.5 speaking HTTP.
 */
import { createHash } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

abstract class FakeHttp {
  /** Take connections but never answer, like a device that lost power. */
  silent = false;
  protected readonly server = http.createServer((req, res) => {
    if (!this.silent) this.handle(req, res);
  });

  protected abstract handle(req: http.IncomingMessage, res: http.ServerResponse): void;

  async start(): Promise<number> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    return this.port;
  }

  get port(): number {
    return (this.server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const REALM = 'shellypro2pm-aabbccddeeff';

export class FakeGen2 extends FakeHttp {
  password = '';
  /** Sign-in as before firmware 2.0: a numeric nonce, and an `nc` in the challenge. */
  legacyAuth = false;
  config: Json = {
    'input:0': { id: 0, name: 'Booth switch', type: 'switch', enable: true },
    'input:1': { id: 1, name: null, type: 'button', enable: true },
    'switch:0': { id: 0, name: 'Amp rack', in_mode: 'follow' },
    'switch:1': { id: 1, name: null, in_mode: 'detached' },
    sys: { device: { name: 'Rack Shelly' } },
  };
  status: Json = {
    'input:0': { id: 0, state: false },
    'input:1': { id: 1, state: null },
    'switch:0': { id: 0, source: 'init', output: false, apower: 0, voltage: 121.4 },
    'switch:1': { id: 1, source: 'init', output: true, apower: 38.24, voltage: 121.4 },
    sys: { uptime: 100 },
  };
  /** Refuse to switch on, as with a voltage fault. */
  refuse = false;
  readonly calls: { method: string; params?: Json }[] = [];
  challenges = 0;
  readonly #sockets = new Map<WebSocket, string>();
  readonly #wss = new WebSocketServer({ server: this.server, path: '/rpc' });
  #nonce: string | number = '';
  #lastNc = 0;

  constructor() {
    super();
    this.#wss.on('connection', (socket) => {
      socket.on('close', () => this.#sockets.delete(socket));
      socket.on('message', (data) => {
        if (!this.silent) this.#request(socket, JSON.parse(String(data)) as Json);
      });
    });
  }

  override async stop() {
    this.dropConnections();
    this.#wss.close();
    await super.stop();
  }

  dropConnections() {
    for (const socket of this.#wss.clients) socket.terminate();
  }

  /** Forget the nonce, as a device does after an hour. */
  expireNonce() {
    this.#nonce = '';
  }

  /** Change the status and push only what changed. */
  change(delta: Json) {
    for (const [key, value] of Object.entries(delta)) {
      if (value === null) delete this.status[key];
      else this.status[key] = { ...this.status[key], ...value };
    }
    this.notify('NotifyStatus', { ts: Date.now() / 1000, ...delta });
  }

  notify(method: string, params: Json) {
    for (const [socket, dst] of this.#sockets) {
      socket.send(JSON.stringify({ src: REALM, dst, method, params }));
    }
  }

  protected handle(req: http.IncomingMessage, res: http.ServerResponse) {
    if (req.url !== '/shelly') return void res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(
      JSON.stringify({
        id: REALM,
        mac: 'AABBCCDDEEFF',
        model: 'SPSW-202PE16EU',
        gen: 2,
        ver: this.legacyAuth ? '1.4.4' : '2.0.0',
        app: 'Pro2PM',
        auth_en: this.password !== '',
        auth_domain: this.password === '' ? null : REALM,
      }),
    );
  }

  #authorized(auth: Json | undefined): boolean {
    if (this.password === '') return true;
    if (!auth || auth.nonce !== this.#nonce || auth.username !== 'admin') return false;
    if (!this.legacyAuth) {
      if (!/^[0-9a-f]{8}$/.test(String(auth.nc)) || parseInt(auth.nc, 16) <= this.#lastNc) {
        return false;
      }
    }
    const ha1 = sha256(`admin:${REALM}:${this.password}`);
    const ha2 = sha256('dummy_method:dummy_uri');
    const nc = this.legacyAuth ? 1 : auth.nc;
    if (auth.response !== sha256(`${ha1}:${auth.nonce}:${nc}:${auth.cnonce}:auth:${ha2}`)) {
      return false;
    }
    if (!this.legacyAuth) this.#lastNc = parseInt(auth.nc, 16);
    return true;
  }

  #request(socket: WebSocket, { id, src, method, params, auth }: Json) {
    const reply = (body: Json) =>
      socket.send(JSON.stringify({ id, src: REALM, dst: src, ...body }));
    if (!this.#authorized(auth)) {
      this.challenges++;
      this.#lastNc = 0;
      this.#nonce = this.legacyAuth ? 1625053638 + this.challenges : `AAAAAABn${this.challenges}=`;
      const challenge = {
        auth_type: 'digest',
        nonce: this.#nonce,
        ...(this.legacyAuth ? { nc: 1 } : {}),
        realm: REALM,
        algorithm: 'SHA-256',
      };
      return reply({ error: { code: 401, message: JSON.stringify(challenge) } });
    }
    if (src) this.#sockets.set(socket, src);
    this.calls.push({ method, ...(params ? { params } : {}) });

    if (method === 'Shelly.GetConfig') return reply({ result: this.config });
    if (method === 'Shelly.GetStatus') return reply({ result: this.status });
    if (method === 'Switch.Set' || method === 'Switch.Toggle') {
      const key = `switch:${params.id}`;
      if (!this.status[key]) {
        return reply({ error: { code: -105, message: `id ${params.id} not found` } });
      }
      if (this.refuse) {
        const message = 'Precondition failed: Overvoltage condition present!';
        return reply({ error: { code: -109, message } });
      }
      const was = this.status[key].output;
      reply({ result: { was_on: was } });
      const output = method === 'Switch.Toggle' ? !was : params.on;
      return this.change({ [key]: { id: params.id, output, source: 'WS_in' } });
    }
    reply({ error: { code: 404, message: `No handler for ${method}` } });
  }
}

export class FakeGen1 extends FakeHttp {
  type = 'SHSW-25';
  password = '';
  settings: Json = {
    name: 'Stage Shelly',
    mode: 'relay',
    relays: [{ name: 'Left pars' }, { name: null }],
  };
  status: Json = {
    relays: [
      { ison: false, has_timer: false, overpower: false, source: 'input' },
      { ison: true, has_timer: false, overpower: false, source: 'http' },
    ],
    meters: [
      { power: 0, is_valid: true, total: 0 },
      { power: 155.04, is_valid: true, total: 9120 },
    ],
    temperature: 41.2,
    overtemperature: false,
  };
  readonly commands: string[] = [];

  protected handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://shelly');
    const json = (body: Json) =>
      void res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    if (url.pathname === '/shelly') {
      return json({ type: this.type, mac: 'AABBCC', auth: this.password !== '', fw: 'v1.14.0' });
    }
    const login = Buffer.from(`admin:${this.password}`).toString('base64');
    if (this.password !== '' && req.headers.authorization !== `Basic ${login}`) {
      return void res.writeHead(401).end('401 Unauthorized');
    }
    if (url.pathname === '/settings') return json(this.settings);
    if (url.pathname === '/status') return json(this.status);
    const relay = this.status.relays[Number(/^\/relay\/(\d+)$/.exec(url.pathname)?.[1] ?? -1)];
    if (!relay) return void res.writeHead(404).end('Not Found');
    const turn = url.searchParams.get('turn');
    if (turn) {
      this.commands.push(`${url.pathname}?turn=${turn}`);
      if (!relay.overpower) relay.ison = turn === 'toggle' ? !relay.ison : turn === 'on';
    }
    json(relay);
  }
}
