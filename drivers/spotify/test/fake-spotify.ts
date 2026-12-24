/**
 * A fake Spotify: the accounts service (token endpoint with PKCE) and the parts of the Web API
 * the driver uses, on one local HTTP server.
 *
 * Built from Spotify's Web API reference (February and December 2026 changes included), not
 * from a real account, so it can't prove the driver reads the real answers right; only a real
 * account can. Known simplifications: one user; playback moves only when told (no clock);
 * Spotify's eventual consistency (playback reads lagging a command by a moment) isn't copied.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';

export interface FakeTrack {
  id: string;
  name: string;
  artist: string;
  album: string;
  durationMs: number;
}

export interface FakePlaylist {
  id: string;
  name: string;
  tracks: FakeTrack[];
}

export interface FakeDevice {
  id: string;
  name: string;
  type: string;
  volume: number;
}

const track = (id: string, name: string, artist: string, seconds: number): FakeTrack => ({
  id,
  name,
  artist,
  album: `${name} (album)`,
  durationMs: seconds * 1000,
});

export const CLIENT_ID = 'abcdef0123456789abcdef0123456789';
export const IMAGE_ID = 'ab67616d0000b273cafe';

export class FakeSpotify {
  readonly server: Server;
  port = 0;
  readonly requests: string[] = [];
  readonly sockets = new Set<Socket>();

  /** Refuse connections, as if the internet were down. */
  offline = false;
  /** Answer the next API request with 429 and this Retry-After, in seconds. */
  rateLimitNext: number | undefined;
  /** The account has Premium; without it, playback commands answer 403. */
  premium = true;
  /** Give a new refresh token with every refresh, revoking the old one. */
  rotate = true;
  /** How long access tokens last, in seconds. */
  expiresIn = 3600;

  readonly codes = new Map<string, { challenge: string; redirectUri: string }>();
  readonly refreshTokens = new Set<string>();
  readonly accessTokens = new Set<string>();
  tokenRequests = 0;

  playlists: FakePlaylist[] = [
    {
      id: 'pl1walkin',
      name: 'Walk-in mix',
      tracks: [
        track('t1morning', 'Morning Glow', 'North Harbour', 214),
        track('t2road', 'Open Road', 'Clearwater', 248),
        track('t3kindred', 'Kindred', 'Hollow Pines', 197),
      ],
    },
    {
      id: 'pl2prayer',
      name: 'Instrumental prayer',
      tracks: [track('t4rivers', 'Slow Rivers', 'Quiet Keys', 302)],
    },
  ];
  devices: FakeDevice[] = [
    { id: 'dev1booth', name: 'Booth PC', type: 'Computer', volume: 60 },
    { id: 'dev2lobby', name: 'Lobby speaker', type: 'Speaker', volume: 40 },
  ];
  player = {
    device: undefined as string | undefined,
    playing: false,
    progressMs: 0,
    playlist: undefined as string | undefined,
    track: undefined as FakeTrack | undefined,
    shuffle: false,
    repeat: 'off' as 'off' | 'context' | 'track',
  };

  constructor() {
    this.server = createServer((req, res) => void this.#handle(req, res));
    this.server.on('connection', (socket) => {
      if (this.offline) {
        socket.destroy();
        return;
      }
      this.sockets.add(socket);
      socket.on('close', () => this.sockets.delete(socket));
    });
  }

  get accountsUrl(): string {
    return `http://127.0.0.1:${this.port}`;
  }
  get apiUrl(): string {
    return `http://127.0.0.1:${this.port}/v1/`;
  }
  get imageOrigin(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  async start(): Promise<number> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.port = (this.server.address() as AddressInfo).port;
    return this.port;
  }

  async stop(): Promise<void> {
    for (const socket of this.sockets) socket.destroy();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  /** Drop open connections too, so keep-alive sockets don't outlive going offline. */
  goOffline(): void {
    this.offline = true;
    for (const socket of this.sockets) socket.destroy();
  }

  /** What Spotify's page does when the person presses Agree: the redirect, with a code. */
  authorize(authorizeUrl: string): string {
    const url = new URL(authorizeUrl);
    const p = url.searchParams;
    if (p.get('client_id') !== CLIENT_ID) throw new Error('INVALID_CLIENT: Invalid client');
    if (p.get('code_challenge_method') !== 'S256') throw new Error('S256 only');
    const code = randomBytes(8).toString('hex');
    this.codes.set(code, {
      challenge: p.get('code_challenge')!,
      redirectUri: p.get('redirect_uri')!,
    });
    const back = new URL(p.get('redirect_uri')!);
    back.searchParams.set('code', code);
    back.searchParams.set('state', p.get('state')!);
    return back.toString();
  }

  /** Sign a user in without the browser: a valid refresh token. */
  issueRefreshToken(): string {
    const token = `r-${randomBytes(6).toString('hex')}`;
    this.refreshTokens.add(token);
    return token;
  }

  playFrom(playlistId: string, index = 0, device = 'dev1booth'): void {
    const list = this.playlists.find((p) => p.id === playlistId)!;
    Object.assign(this.player, {
      device,
      playing: true,
      progressMs: 0,
      playlist: playlistId,
      track: list.tracks[index],
    });
  }

  // --- HTTP ---------------------------------------------------------------------------------

  async #handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://fake');
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks).toString('utf8');
    this.requests.push(`${req.method} ${url.pathname}${url.search}`);

    const json = (status: number, data?: unknown) => {
      res.writeHead(status, data === undefined ? {} : { 'content-type': 'application/json' });
      res.end(data === undefined ? undefined : JSON.stringify(data));
    };
    const fail = (status: number, message: string, reason?: string) =>
      json(status, { error: { status, message, ...(reason ? { reason } : {}) } });

    if (url.pathname === '/api/token' && req.method === 'POST') {
      this.tokenRequests++;
      return this.#token(new URLSearchParams(body), json);
    }
    if (url.pathname.startsWith('/image/')) {
      res.writeHead(200, { 'content-type': 'image/jpeg' });
      res.end(Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
      return;
    }
    if (!url.pathname.startsWith('/v1/')) return fail(404, 'Not found');

    const token = req.headers.authorization?.replace(/^Bearer /, '');
    if (!token || !this.accessTokens.has(token)) return fail(401, 'The access token expired');
    if (this.rateLimitNext !== undefined) {
      res.writeHead(429, { 'retry-after': String(this.rateLimitNext) });
      this.rateLimitNext = undefined;
      res.end();
      return;
    }
    const path = url.pathname.slice(3);
    const data = body ? (JSON.parse(body) as Record<string, unknown>) : {};
    return this.#api(req.method ?? 'GET', path, url.searchParams, data, json, fail);
  }

  #token(p: URLSearchParams, json: (status: number, data?: unknown) => void): void {
    if (p.get('client_id') !== CLIENT_ID) {
      return json(400, { error: 'invalid_client', error_description: 'Invalid client' });
    }
    const issue = (withRefresh: boolean) => {
      const access = `a-${randomBytes(6).toString('hex')}`;
      this.accessTokens.add(access);
      const refresh = withRefresh ? this.issueRefreshToken() : undefined;
      json(200, {
        access_token: access,
        token_type: 'Bearer',
        expires_in: this.expiresIn,
        scope: 'user-read-playback-state',
        ...(refresh ? { refresh_token: refresh } : {}),
      });
    };
    if (p.get('grant_type') === 'authorization_code') {
      const code = this.codes.get(p.get('code') ?? '');
      this.codes.delete(p.get('code') ?? '');
      const verifier = p.get('code_verifier') ?? '';
      const challenge = createHash('sha256').update(verifier).digest('base64url');
      if (!code || code.challenge !== challenge || code.redirectUri !== p.get('redirect_uri')) {
        return json(400, {
          error: 'invalid_grant',
          error_description: 'Invalid authorization code',
        });
      }
      return issue(true);
    }
    if (p.get('grant_type') === 'refresh_token') {
      const refresh = p.get('refresh_token') ?? '';
      if (!this.refreshTokens.has(refresh)) {
        return json(400, { error: 'invalid_grant', error_description: 'Refresh token revoked' });
      }
      if (this.rotate) this.refreshTokens.delete(refresh);
      return issue(this.rotate);
    }
    json(400, { error: 'unsupported_grant_type' });
  }

  #trackJson(t: FakeTrack) {
    return {
      type: 'track',
      id: t.id,
      uri: `spotify:track:${t.id}`,
      name: t.name,
      duration_ms: t.durationMs,
      artists: [{ name: t.artist }],
      album: {
        name: t.album,
        images: [
          { url: `https://i.scdn.co/image/${IMAGE_ID}`, width: 300, height: 300 },
          { url: `https://i.scdn.co/image/${IMAGE_ID}big`, width: 640, height: 640 },
        ],
      },
    };
  }

  #deviceJson(d: FakeDevice) {
    return {
      id: d.id,
      name: d.name,
      type: d.type,
      is_active: this.player.device === d.id,
      is_restricted: false,
      volume_percent: d.volume,
      supports_volume: true,
    };
  }

  #playlistJson(p: FakePlaylist) {
    return {
      id: p.id,
      name: p.name,
      uri: `spotify:playlist:${p.id}`,
      images: [{ url: `https://mosaic.scdn.co/640/${p.id}`, width: 640, height: 640 }],
      owner: { display_name: 'Worship team' },
      items: { href: '', total: p.tracks.length },
    };
  }

  #api(
    method: string,
    path: string,
    q: URLSearchParams,
    body: Record<string, unknown>,
    json: (status: number, data?: unknown) => void,
    fail: (status: number, message: string, reason?: string) => void,
  ): void {
    const player = this.player;
    const device = this.devices.find((d) => d.id === player.device);
    const control = (fn: () => void) => {
      if (!this.premium)
        return fail(403, 'Player command failed: Premium required', 'PREMIUM_REQUIRED');
      if (!device)
        return fail(404, 'Player command failed: No active device found', 'NO_ACTIVE_DEVICE');
      fn();
      json(204);
    };
    const list = () => this.playlists.find((p) => p.id === player.playlist);

    if (method === 'GET' && path === '/me/player') {
      if (!device) return json(204);
      return json(200, {
        device: this.#deviceJson(device),
        is_playing: player.playing,
        progress_ms: player.progressMs,
        shuffle_state: player.shuffle,
        repeat_state: player.repeat,
        timestamp: Date.now(),
        currently_playing_type: 'track',
        item: player.track ? this.#trackJson(player.track) : null,
        context: player.playlist
          ? { type: 'playlist', uri: `spotify:playlist:${player.playlist}` }
          : null,
      });
    }
    if (method === 'GET' && path === '/me/player/devices') {
      return json(200, { devices: this.devices.map((d) => this.#deviceJson(d)) });
    }
    if (method === 'PUT' && path === '/me/player/play') {
      const target = q.get('device_id') ?? player.device;
      if (!this.premium) return fail(403, 'Premium required', 'PREMIUM_REQUIRED');
      if (!target || !this.devices.some((d) => d.id === target)) {
        return fail(404, 'Player command failed: No active device found', 'NO_ACTIVE_DEVICE');
      }
      player.device = target;
      const context = typeof body.context_uri === 'string' ? body.context_uri : undefined;
      if (context) {
        const id = context.split(':').at(-1)!;
        const playlist = this.playlists.find((p) => p.id === id);
        if (!playlist) return fail(404, 'Not found');
        const offset = (body.offset as { uri?: string } | undefined)?.uri?.split(':').at(-1);
        player.playlist = id;
        player.track = playlist.tracks.find((t) => t.id === offset) ?? playlist.tracks[0];
        player.progressMs = 0;
      } else if (Array.isArray(body.uris)) {
        const id = String(body.uris[0]).split(':').at(-1);
        player.playlist = undefined;
        player.track = this.playlists.flatMap((p) => p.tracks).find((t) => t.id === id);
        player.progressMs = 0;
      }
      player.playing = true;
      return json(204);
    }
    if (method === 'PUT' && path === '/me/player/pause')
      return control(() => (player.playing = false));
    if (method === 'POST' && (path === '/me/player/next' || path === '/me/player/previous')) {
      return control(() => {
        const tracks = list()?.tracks ?? [];
        const i = tracks.findIndex((t) => t.id === player.track?.id);
        const step = path.endsWith('next') ? 1 : -1;
        player.track = tracks[(i + step + tracks.length) % Math.max(1, tracks.length)];
        player.progressMs = 0;
      });
    }
    if (method === 'PUT' && path === '/me/player/seek') {
      return control(() => (player.progressMs = Number(q.get('position_ms'))));
    }
    if (method === 'PUT' && path === '/me/player/shuffle') {
      return control(() => (player.shuffle = q.get('state') === 'true'));
    }
    if (method === 'PUT' && path === '/me/player/repeat') {
      return control(() => (player.repeat = q.get('state') as typeof player.repeat));
    }
    if (method === 'PUT' && path === '/me/player/volume') {
      return control(() => (device!.volume = Number(q.get('volume_percent'))));
    }
    if (method === 'PUT' && path === '/me/player') {
      const id = (body.device_ids as string[] | undefined)?.[0];
      if (!this.devices.some((d) => d.id === id)) return fail(404, 'Device not found');
      player.device = id;
      if (body.play === true) player.playing = true;
      return json(204);
    }
    if (method === 'GET' && path === '/me/playlists') {
      return json(200, {
        items: this.playlists.map((p) => this.#playlistJson(p)),
        next: null,
        total: this.playlists.length,
      });
    }
    const one = /^\/playlists\/([^/]+)(\/items)?$/.exec(path);
    if (method === 'GET' && one) {
      const playlist = this.playlists.find((p) => p.id === one[1]);
      if (!playlist) return fail(404, 'Resource not found');
      if (!one[2]) return json(200, this.#playlistJson(playlist));
      return json(200, {
        items: playlist.tracks.map((t) => ({ is_local: false, item: this.#trackJson(t) })),
        next: null,
        total: playlist.tracks.length,
      });
    }
    if (method === 'GET' && path === '/search') {
      const words = (q.get('q') ?? '').toLowerCase();
      const limit = Number(q.get('limit') ?? 5);
      if (limit > 10) return fail(400, 'Invalid limit');
      const tracks = this.playlists
        .flatMap((p) => p.tracks)
        .filter((t) => `${t.name} ${t.artist}`.toLowerCase().includes(words));
      const playlists = this.playlists.filter((p) => p.name.toLowerCase().includes(words));
      return json(200, {
        tracks: { items: tracks.slice(0, limit).map((t) => this.#trackJson(t)), next: null },
        // Spotify puts nulls among playlist results now and then.
        playlists: { items: [...playlists.map((p) => this.#playlistJson(p)), null], next: null },
      });
    }
    fail(404, `No route ${method} ${path}`);
  }
}
