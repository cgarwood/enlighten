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
const slide = (text: string) => ({ enabled: true, notes: '', text, label: '' });

const PRESENTATION = {
  id: id('P1', 'Amazing Grace', 0),
  groups: [
    {
      uuid: 'G-VERSE',
      name: 'Verse 1',
      color: { red: 0, green: 0.4666, blue: 0.8, alpha: 1 },
      slides: [slide('Amazing grace\rhow sweet the sound'), slide('That saved a wretch')],
    },
    { uuid: 'G-CHORUS', name: 'Chorus', color: null, slides: [slide('My chains are gone')] },
  ],
  arrangements: [
    { id: id('ARR-SHORT', 'Short', 0), groups: ['G-CHORUS', 'G-VERSE'] },
    { id: id('ARR-LONG', 'Long', 1), groups: ['G-VERSE', 'G-CHORUS', 'G-CHORUS'] },
  ],
  current_arrangement: 'ARR-SHORT',
  destination: 'presentation',
};

const PLAYLIST_ITEMS = [
  {
    id: id('ITEM-HEAD', 'Worship', 0),
    type: 'header',
    is_hidden: false,
    is_pco: false,
    header_color: { red: 1, green: 0, blue: 0, alpha: 1 },
  },
  {
    id: id('ITEM-SONG', 'Amazing Grace', 1),
    type: 'presentation',
    is_hidden: false,
    is_pco: false,
    presentation_info: {
      presentation_uuid: 'P1',
      arrangement_name: 'Long',
      arrangement_uuid: 'ARR-LONG',
    },
  },
  { id: id('ITEM-VIDEO', 'Countdown video', 2), type: 'media', is_hidden: false, is_pco: false },
];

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
    [
      'macros',
      [
        {
          id: id('MACRO-1', 'Pre-service', 0),
          color: { red: 1, green: 0.5, blue: 0, alpha: 1 },
          image_type: 'Cloud',
        },
      ],
    ],
    ['clear/groups', [{ id: id('GROUP-1', 'Clear All', 0), icon: 'All', tint: null, layers: [] }]],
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
    // Amazing Grace: Verse 1 (2 slides), Chorus (1). The playlist item plays arrangement
    // "Long" (Verse 1, Chorus, Chorus); the library default is "Short" (Chorus, Verse 1).
    ['presentation/P1', { presentation: PRESENTATION }],
    ['libraries', [id('LIB-1', 'Songs', 0)]],
    ['library/LIB-1', { update_type: 'all', items: [id('P1', 'Amazing Grace', 0)] }],
    [
      'playlists',
      [
        {
          id: id('FOLDER-1', '2026', 0),
          field_type: 'group',
          children: [{ id: id('PL-1', 'Sunday', 0), field_type: 'playlist', children: [] }],
        },
      ],
    ],
    ['playlist/PL-1', { id: id('PL-1', 'Sunday', 0), items: PLAYLIST_ITEMS }],
    [
      'playlist/active',
      {
        presentation: {
          playlist: id('PL-1', 'Sunday', 0),
          item: id('ITEM-SONG', 'Amazing Grace', 1),
          playlist_item: PLAYLIST_ITEMS[1],
        },
        announcements: { playlist: null, item: null, playlist_item: null },
      },
    ],
    ['playlist/focused', { playlist: id('PL-1', 'Sunday', 0), item: null }],
    ['announcement/slide_index', { announcement_index: null }],
    ['media/playlists', [{ id: id('MPL-1', 'Backgrounds', 0), type: 'playlist', children: [] }]],
    [
      'media/playlist/MPL-1',
      {
        id: id('MPL-1', 'Backgrounds', 0),
        items: [{ id: id('MEDIA-1', 'Clouds', 0), type: 'video', artist: '', duration: 30 }],
      },
    ],
    ['audio/playlists', [{ id: id('APL-1', 'Walk-in', 0), type: 'playlist', children: [] }]],
    [
      'audio/playlist/APL-1',
      {
        id: id('APL-1', 'Walk-in', 0),
        items: [{ id: id('SONG-1', 'Hymn', 0), type: 'audio', artist: 'Choir', duration: 200 }],
      },
    ],
    [
      'messages',
      [
        {
          id: id('MSG-1', 'Nursery', 0),
          message: 'Parent of {Child}, please come to the nursery',
          tokens: [
            { name: 'Child', text: { text: '' } },
            {
              name: 'Countdown',
              timer: { configuration: { id: id('AAAA-1', 'Countdown', 0) }, format: {} },
            },
          ],
          theme: id('THEME', 'Theme', 0),
          visible_on_network: true,
          is_active: false,
        },
      ],
    ],
    ['props', [{ id: id('PROP-1', 'Logo bug', 0), is_active: false, auto_clear_enabled: false }]],
    ['stage/message', ''],
    ['stage/screens', [id('STAGE-1', 'Downstage', 0)]],
    ['stage/layouts', [{ id: id('LAYOUT-1', 'Lyrics', 0) }, { id: id('LAYOUT-2', 'Clock', 1) }]],
    [
      'stage/layout_map',
      [{ screen: id('STAGE-1', 'Downstage', 0), layout: id('LAYOUT-1', 'Lyrics', 0) }],
    ],
    ['capture/status', { status: 'inactive', capture_time: '0:00', status_text: '' }],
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
    if (method === 'GET' && /\/icon$/.test(path)) {
      // ProPresenter 22 serves icons as SVG, whatever the document says.
      res.writeHead(200, { 'content-type': 'image/svg+xml' });
      return res.end(Buffer.from(`svg ${path}`));
    }
    if (method === 'GET' && /\/thumbnail(\/|$)/.test(path)) {
      res.writeHead(200, { 'content-type': 'image/jpeg' });
      return res.end(Buffer.from(`jpeg ${path}`));
    }
    if (path.startsWith('/v1/')) return json(this.commandStatus);
    return json(404);
  }
}
