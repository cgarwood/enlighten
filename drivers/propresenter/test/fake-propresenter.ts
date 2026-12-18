/**
 * A fake ProPresenter that answers the endpoints the driver uses, shaped as Renewed Vision's
 * API document describes them. It is built from the same document as the driver, so it can't
 * catch a misreading of that document; only a real ProPresenter can.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FakeRequest {
  method: string;
  path: string;
  body?: unknown;
}

const id = (uuid: string, name: string, index: number) => ({ uuid, name, index });

export class FakeProPresenter {
  /** GET responses by path (without /v1/ prefix for API paths). */
  readonly data = new Map<string, unknown>([
    [
      'version',
      {
        name: 'Test machine',
        platform: 'win',
        os_version: '10.0',
        host_description: 'ProPresenter 7.16',
        api_version: 'v1',
      },
    ],
    [
      'timers',
      [
        {
          id: id('AAAA-1', 'Countdown', 0),
          allows_overrun: true,
          countdown: { duration: 300 },
        },
        { id: id('BBBB-2', 'Elapsed', 1), allows_overrun: false, elapsed: { start_time: 0 } },
      ],
    ],
    [
      'timers/current',
      [
        { id: id('AAAA-1', 'Countdown', 0), time: '00:05:00', state: 'stopped' },
        { id: id('BBBB-2', 'Elapsed', 1), time: '00:00:10', state: 'running' },
      ],
    ],
    ['timer/video_countdown', '00:00:00'],
    [
      'looks',
      [
        { id: id('LOOK-A', 'Full', 0), screens: [] },
        { id: id('LOOK-B', 'Lower third', 1), screens: [] },
      ],
    ],
    ['look/current', { id: id('LIVE-LOOK', 'Lower third', 1), screens: [] }],
    ['macros', [{ id: id('MACRO-1', 'Pre-service', 0), color: {} }]],
    ['clear/groups', [{ id: id('GROUP-1', 'Clear All', 0), layers: [] }]],
    [
      'status/slide',
      {
        current: { text: 'Amazing Grace, how sweet the sound', notes: '', uuid: 'S1' },
        next: { text: 'That saved a wretch like me', notes: '', uuid: 'S2' },
      },
    ],
    [
      'presentation/slide_index',
      { presentation_index: { index: 0, presentation_id: id('P1', 'Amazing Grace', 2) } },
    ],
    ['status/audience_screens', true],
    ['status/stage_screens', false],
    [
      'transport/presentation/current',
      {
        is_playing: true,
        uuid: 'M1',
        name: 'Walk-in loop',
        artist: null,
        audio_only: false,
        duration: 60,
      },
    ],
    ['transport/presentation/time', 12.5],
    [
      'transport/audio/current',
      {
        is_playing: false,
        uuid: 'A1',
        name: 'Hymn',
        artist: 'Choir',
        audio_only: true,
        duration: 200,
      },
    ],
    ['transport/audio/time', 0],
    ['timer/system_time', 1_797_565_886],
    [
      'status/layers',
      {
        video_input: false,
        media: true,
        slide: true,
        announcements: false,
        props: false,
        messages: false,
        audio: false,
      },
    ],
  ]);

  /** Streamable URLs this fake rejects with a 400, to imitate an older ProPresenter. */
  readonly unsupportedStreams = new Set<string>();
  readonly requests: FakeRequest[] = [];
  /** Status to answer commands with; 204 unless a test changes it. */
  commandStatus = 204;
  #streams = new Set<{ res: ServerResponse; urls: string[] }>();
  #server = createServer((req, res) => void this.#handle(req, res));

  async listen(): Promise<number> {
    await new Promise<void>((resolve) => this.#server.listen(0, '127.0.0.1', resolve));
    return (this.#server.address() as AddressInfo).port;
  }

  async close(): Promise<void> {
    this.endStreams();
    this.#server.closeAllConnections();
    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
  }

  get streamCount(): number {
    return this.#streams.size;
  }

  /** Change a value and send it to every stream subscribed to it. */
  push(url: string, value: unknown): void {
    this.data.set(url, value);
    for (const stream of this.#streams) {
      if (stream.urls.includes(url)) {
        stream.res.write(`${JSON.stringify({ url: `/v1/${url}`, data: value })}\r\n\r\n`);
      }
    }
  }

  endStreams(): void {
    for (const stream of this.#streams) stream.res.end();
    this.#streams.clear();
  }

  async #handle(req: IncomingMessage, res: ServerResponse) {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString('utf8');
    const body = text ? (JSON.parse(text) as unknown) : undefined;
    const path = (req.url ?? '').replace(/\?.*$/, '');
    const method = req.method ?? 'GET';
    this.requests.push({ method, path, ...(body === undefined ? {} : { body }) });

    const json = (status: number, value?: unknown) => {
      res.writeHead(status, value === undefined ? {} : { 'content-type': 'application/json' });
      res.end(value === undefined ? undefined : JSON.stringify(value));
    };

    if (method === 'POST' && path === '/v1/status/updates') {
      const urls = (body as string[]).map((u) => u.replace(/^\/?(v1\/)?/, ''));
      const rejected = urls.filter((u) => this.unsupportedStreams.has(u) || !this.data.has(u));
      if (rejected.length > 0)
        return json(
          400,
          rejected.map((u) => `/v1/${u}`),
        );
      res.writeHead(200, { 'content-type': 'application/json' });
      res.flushHeaders();
      const stream = { res, urls };
      this.#streams.add(stream);
      res.on('close', () => this.#streams.delete(stream));
      return;
    }

    const key = path === '/version' ? 'version' : path.replace(/^\/v1\//, '');
    if (method === 'GET' && this.data.has(key)) return json(200, this.data.get(key));
    if (path.startsWith('/v1/')) return json(this.commandStatus);
    return json(404);
  }
}
