/**
 * The remote-control half of the `propresenter` profile, with the same keys as
 * drivers/propresenter: `slides`, `playlist` and `announcement` sequences, a message, props,
 * the stage message and layout, capture, and the four browse entities. Thumbnails are drawn as
 * SVG from each slide's text, so a slide grid has pictures without a ProPresenter.
 */
import {
  DriverError,
  type BrowseItem,
  type BrowseResult,
  type DriverAsset,
  type LocalBrowseRequest,
  type LocalCommand,
  type LocalEntityDefinition,
} from '@enlighten/core';
import type { SimEnv } from './shared.ts';

const keySegment = (uuid: string) => uuid.toLowerCase().replace(/[^a-z0-9._-]/g, '-');

export interface SimSlide {
  text: string;
  group: string;
  color: string;
}

/** The simulated presentation on screen, owned by the main profile. */
export interface SimDeck {
  title: string;
  slides: SimSlide[];
  index(): number | null;
  /** Show slide `index` (confirmed later, like any change). */
  go(index: number): void;
}

const MESSAGE = { uuid: '3b1f0d6e-5a2c-4d8e-9f10-2a3b4c5d6e71', name: 'Nursery' };
const PROPS = [
  { uuid: '9e8d7c6b-5a4f-4e3d-8c2b-1a0f9e8d7c81', name: 'Logo bug' },
  { uuid: '9e8d7c6b-5a4f-4e3d-8c2b-1a0f9e8d7c82', name: 'Lower third bar' },
];
const STAGE_SCREEN = { uuid: '2c3d4e5f-6a7b-4c8d-9e0f-1a2b3c4d5e91', name: 'Downstage' };
const STAGE_LAYOUTS = [
  { uuid: '2c3d4e5f-6a7b-4c8d-9e0f-1a2b3c4d5ea1', name: 'Current/Next' },
  { uuid: '2c3d4e5f-6a7b-4c8d-9e0f-1a2b3c4d5ea2', name: 'Clock and message' },
  { uuid: '2c3d4e5f-6a7b-4c8d-9e0f-1a2b3c4d5ea3', name: 'Blank' },
];

interface PlaylistEntry {
  name: string;
  header?: string;
  color?: string;
  arrangement?: string;
}
const PLAYLIST_NAME = 'Sunday';
const PLAYLIST: PlaylistEntry[] = [
  { name: 'Pre-service', header: 'header', color: '#5c6b7a' },
  { name: 'Walk-in loop' },
  { name: 'Countdown video' },
  { name: 'Worship', header: 'header', color: '#0077cc' },
  { name: 'Sunday Service', arrangement: 'Standard' },
  { name: 'Announcements' },
  { name: 'Message', header: 'header', color: '#8a3ffc' },
  { name: 'Sermon notes' },
];
/** The playlist item holding the simulated presentation. */
const DECK_ITEM = 4;

const ANNOUNCEMENTS = ['Family Sunday is next week', 'Serve on the welcome team', 'Pray with us'];

const MEDIA: { name: string; media: 'video' | 'image'; seconds?: number }[] = [
  { name: 'Worship background', media: 'video', seconds: 45 },
  { name: 'Countdown video', media: 'video', seconds: 300 },
  { name: 'Announcements loop', media: 'video', seconds: 90 },
  { name: 'Series title', media: 'image' },
];
/** The audio bin, in the shared music shape: playlists of files with their length. */
const AUDIO_BIN = [
  {
    name: 'Walk-in',
    items: [
      { name: 'Countdown music · 5 min', artist: 'ProPresenter', seconds: 300 },
      { name: 'Ambient pad in C', artist: 'ProPresenter', seconds: 420 },
      { name: 'Ambient pad in G', artist: 'ProPresenter', seconds: 420 },
    ],
  },
  {
    name: 'Transitions',
    items: [
      { name: 'Swell', artist: 'ProPresenter', seconds: 8 },
      { name: 'Riser', artist: 'ProPresenter', seconds: 12 },
      { name: 'Soft hit', artist: 'ProPresenter', seconds: 4 },
    ],
  },
  {
    name: 'Christmas',
    items: [
      { name: 'Christmas Eve countdown', artist: 'ProPresenter', seconds: 300 },
      { name: 'Bells pad', artist: 'ProPresenter', seconds: 360 },
    ],
  },
];

const escapeXml = (text: string) => text.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** A 16:9 picture of a slide: its text in bold on a dark gradient. The tile shows the group colour. */
function slideSvg(text: string): Uint8Array {
  const lines = text.split('\n').slice(0, 4);
  const top = 92 - (lines.length - 1) * 15;
  const body = lines
    .map((line, i) => {
      const words = line.slice(0, 48);
      // A long line is squeezed to the slide's width rather than cut off.
      const fit = words.length > 24 ? ' textLength="300" lengthAdjust="spacingAndGlyphs"' : '';
      return (
        `<text x="160" y="${top + i * 30}" font-size="22" font-weight="700" text-anchor="middle"` +
        ` fill="#fff" font-family="Roboto, 'Segoe UI', sans-serif"${fit}>${escapeXml(words)}</text>`
      );
    })
    .join('');
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180" width="320" height="180">' +
    '<defs><linearGradient id="b" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#111827"/>' +
    '<stop offset="1" stop-color="#1e1b4b"/></linearGradient><radialGradient id="g" cx="0.3" cy="0.2" r="0.6">' +
    '<stop offset="0" stop-color="#3a2a6a"/><stop offset="1" stop-color="#3a2a6a" stop-opacity="0"/>' +
    '</radialGradient></defs><rect width="320" height="180" fill="url(#b)"/>' +
    `<rect width="320" height="180" fill="url(#g)"/>${body}</svg>`;
  return new TextEncoder().encode(svg);
}

export function createRemote(env: SimEnv, deck: SimDeck) {
  const { ctx } = env;
  let playlistIndex: number | null = DECK_ITEM;
  let announcementIndex: number | null = null;
  let message = { visible: false, child: '' };
  const props = new Map(PROPS.map((p) => [p.uuid, false]));
  let stageMessage = '';
  let stageLayout = STAGE_LAYOUTS[0]!.uuid;
  let capturing = false;

  const messageKey = `message-${keySegment(MESSAGE.uuid)}`;
  const propKey = (uuid: string) => `prop-${keySegment(uuid)}`;
  const stageKey = `stage-screen-${keySegment(STAGE_SCREEN.uuid)}`;
  const sequence = { sequence: { goTo: true } };

  const entities = (): LocalEntityDefinition[] => [
    { key: 'slides', name: 'Slides', capabilities: sequence },
    { key: 'playlist', name: 'Playlist', capabilities: sequence },
    { key: 'announcement', name: 'Announcement', capabilities: sequence },
    { key: messageKey, name: MESSAGE.name, capabilities: { message: {} } },
    ...PROPS.map((p) => ({ key: propKey(p.uuid), name: p.name, capabilities: { switch: {} } })),
    { key: 'stage-message', name: 'Stage message', capabilities: { text: { maxLength: 1000 } } },
    { key: stageKey, name: `${STAGE_SCREEN.name} layout`, capabilities: { 'source-select': {} } },
    { key: 'capture', name: 'Capture', capabilities: { switch: {}, status: {} } },
    { key: 'library', name: 'Library', capabilities: { browse: {} } },
    { key: 'playlists', name: 'Playlists', capabilities: { browse: {} } },
    { key: 'media-library', name: 'Media', capabilities: { browse: {} } },
    { key: 'audio-library', name: 'Audio', capabilities: { browse: {} } },
  ];

  const slideItems = () =>
    deck.slides.map((slide, i) => ({
      id: `deck:${i}`,
      label: slide.text.split('\n')[0] ?? `Slide ${i + 1}`,
      group: slide.group,
      color: slide.color,
      text: slide.text,
      image: `slide/${i}`,
    }));

  const publishSlides = () =>
    ctx.updateState('slides', 'sequence', {
      index: deck.index(),
      count: deck.slides.length,
      title: deck.title,
      items: slideItems(),
    });

  const publishPlaylist = () => {
    let group: PlaylistEntry | undefined;
    ctx.updateState('playlist', 'sequence', {
      index: playlistIndex,
      count: PLAYLIST.length,
      title: PLAYLIST_NAME,
      items: PLAYLIST.map((entry, i) => {
        if (entry.header) {
          group = entry;
          return { id: `item-${i}`, label: entry.name, header: true, color: entry.color! };
        }
        return {
          id: `item-${i}`,
          label: entry.name,
          ...(group ? { group: group.name, color: group.color! } : {}),
          ...(entry.arrangement ? { text: entry.arrangement } : {}),
        };
      }),
    });
  };

  const publishAnnouncement = () =>
    ctx.updateState('announcement', 'sequence', {
      index: announcementIndex,
      count: ANNOUNCEMENTS.length,
      title: 'Announcements',
      items: ANNOUNCEMENTS.map((text, i) => ({
        id: `announcement:${i}`,
        label: text,
        text,
        image: `announcement/${i}`,
      })),
    });

  const publishMessage = () =>
    ctx.updateState(messageKey, 'message', {
      visible: message.visible,
      text: 'Parent of {Child}, please come to the nursery',
      fields: [{ name: 'Child', value: message.child }],
    });

  const publishProps = () => {
    for (const [uuid, on] of props) ctx.updateState(propKey(uuid), 'switch', { on });
  };

  const publishStage = () => {
    ctx.updateState('stage-message', 'text', { value: stageMessage });
    ctx.updateState(stageKey, 'source-select', {
      selected: stageLayout,
      options: STAGE_LAYOUTS.map((l) => ({ id: l.uuid, label: l.name })),
    });
  };

  const publishCapture = () => {
    ctx.updateState('capture', 'switch', { on: capturing });
    ctx.updateState('capture', 'status', {
      value: capturing ? 'Recording' : 'Not recording',
      severity: 'ok',
    });
  };

  const fired = (what: string) => ctx.log('info', `Fired ${what}`);

  /** Show playlist item `index`: the presentation item opens the deck at its first slide. */
  const goToItem = (index: number) => {
    playlistIndex = index;
    publishPlaylist();
    if (index === DECK_ITEM) deck.go(0);
    fired(`playlist item "${PLAYLIST[index]!.name}"`);
  };

  function handleCommand(command: LocalCommand): boolean {
    const { entity } = command;

    if (command.capability === 'sequence') {
      const step = (current: number | null, count: number, action: string) =>
        Math.min(count - 1, Math.max(0, (current ?? -1) + (action === 'next' ? 1 : -1)));
      if (entity === 'slides') {
        const index =
          command.action === 'go'
            ? command.params.index
            : step(deck.index(), deck.slides.length, command.action);
        if (index >= deck.slides.length) {
          throw new DriverError('invalid_params', 'The slides changed; try again');
        }
        deck.go(index);
        return true;
      }
      if (entity === 'playlist') {
        let index =
          command.action === 'go'
            ? command.params.index
            : step(playlistIndex, PLAYLIST.length, command.action);
        // Stepping passes over headers, as ProPresenter does.
        while (command.action !== 'go' && PLAYLIST[index]?.header && index < PLAYLIST.length - 1) {
          index += command.action === 'previous' ? -1 : 1;
        }
        if (!PLAYLIST[index] || PLAYLIST[index]!.header) {
          throw new DriverError('invalid_params', 'That is a header');
        }
        env.later(() => goToItem(index));
        return true;
      }
      if (entity === 'announcement') {
        const index =
          command.action === 'go'
            ? command.params.index
            : step(announcementIndex, ANNOUNCEMENTS.length, command.action);
        if (index >= ANNOUNCEMENTS.length) throw new DriverError('invalid_params', 'No such slide');
        env.later(() => {
          announcementIndex = index;
          publishAnnouncement();
        });
        return true;
      }
    }

    if (entity === messageKey && command.capability === 'message') {
      const { action } = command;
      const child = action === 'show' ? command.params.fields?.Child : undefined;
      if (action === 'show' && command.params.fields) {
        const unknown = Object.keys(command.params.fields).filter((n) => n !== 'Child');
        if (unknown.length) {
          throw new DriverError(
            'invalid_params',
            `This message has no field ${unknown.join(', ')}`,
          );
        }
      }
      env.later(() => {
        message = { visible: action === 'show', child: child ?? message.child };
        publishMessage();
      });
      return true;
    }

    const prop = PROPS.find((p) => propKey(p.uuid) === entity);
    if (prop && command.capability === 'switch') {
      const on = command.action === 'toggle' ? !props.get(prop.uuid) : command.params.on;
      env.later(() => {
        props.set(prop.uuid, on);
        publishProps();
      });
      return true;
    }

    if (entity === 'stage-message' && command.capability === 'text') {
      const value = command.params.value.trim() === '' ? '' : command.params.value;
      env.later(() => {
        stageMessage = value;
        publishStage();
      });
      return true;
    }

    if (entity === stageKey && command.capability === 'source-select') {
      const layout = STAGE_LAYOUTS.find((l) => l.uuid === command.params.option);
      if (!layout) throw new DriverError('invalid_params', 'ProPresenter has no such stage layout');
      env.later(() => {
        stageLayout = layout.uuid;
        publishStage();
      });
      return true;
    }

    if (entity === 'capture' && command.capability === 'switch') {
      const on = command.action === 'toggle' ? !capturing : command.params.on;
      env.later(() => {
        capturing = on;
        publishCapture();
      });
      return true;
    }

    if (command.capability === 'browse') {
      fire(entity, command.params.path);
      return true;
    }
    return false;
  }

  // --- browsing ---------------------------------------------------------------------------

  const slideBrowseItems = (prefix: string): BrowseItem[] =>
    deck.slides.map((slide, i) => ({
      path: `${prefix}:${i}`,
      label: slide.text.split('\n')[0] ?? '',
      group: slide.group,
      color: slide.color,
      image: `slide/${i}`,
      fire: true,
    }));

  async function browse(request: LocalBrowseRequest): Promise<BrowseResult> {
    const { entity, path } = request;
    const notFound = () => new DriverError('not_found', 'That is no longer in ProPresenter');
    if (entity === 'library') {
      if (path === null) {
        return {
          path,
          title: 'Library',
          items: [{ path: 'lib:songs', label: 'Songs', folder: true }],
        };
      }
      if (path === 'lib:songs') {
        return {
          path,
          title: 'Songs',
          parent: null,
          items: [
            { path: 'pres:deck', label: deck.title, folder: true, fire: true, active: true },
            { path: 'pres:announcements', label: 'Announcements', fire: true },
          ],
        };
      }
      if (path === 'pres:deck') {
        return { path, title: deck.title, parent: 'lib:songs', items: slideBrowseItems('slide') };
      }
      throw notFound();
    }
    if (entity === 'playlists') {
      if (path === null) {
        return {
          path,
          title: 'Playlists',
          items: [{ path: 'pl:sunday', label: PLAYLIST_NAME, folder: true }],
        };
      }
      if (path === 'pl:sunday') {
        let group: PlaylistEntry | undefined;
        return {
          path,
          title: PLAYLIST_NAME,
          parent: null,
          items: PLAYLIST.map((entry, i) => {
            if (entry.header) {
              group = entry;
              return { path: `header:${i}`, label: entry.name, header: true, color: entry.color! };
            }
            return {
              path: `item:${i}`,
              label: entry.name,
              ...(group ? { group: group.name, color: group.color! } : {}),
              ...(entry.arrangement ? { detail: entry.arrangement } : {}),
              ...(i === DECK_ITEM ? { folder: true } : {}),
              fire: true,
              ...(i === playlistIndex ? { active: true } : {}),
            };
          }),
        };
      }
      if (path === `item:${DECK_ITEM}`) {
        return { path, title: deck.title, parent: 'pl:sunday', items: slideBrowseItems('cue') };
      }
      throw notFound();
    }
    if (entity === 'audio-library') return browseAudio(path, request.query);
    if (entity === 'media-library') {
      if (path === null) {
        return {
          path,
          title: 'Media',
          items: [{ path: 'pl:main', label: 'Backgrounds', folder: true }],
        };
      }
      if (path === 'pl:main') {
        return {
          path,
          title: 'Backgrounds',
          parent: null,
          items: MEDIA.map((item, i) => ({
            path: `media:${i}`,
            label: item.name,
            media: item.media,
            ...(item.seconds ? { durationMs: item.seconds * 1000 } : {}),
            image: `media/${i}`,
            fire: true,
          })),
        };
      }
      throw notFound();
    }
    throw new DriverError('unsupported', `${entity} can't be browsed`);
  }

  const audioItem = (list: number, i: number): BrowseItem => {
    const item = AUDIO_BIN[list]!.items[i]!;
    return {
      path: `audio:${list}:${i}`,
      label: item.name,
      detail: item.artist,
      durationMs: item.seconds * 1000,
      fire: true,
    };
  };

  /** The audio bin, as the driver answers it: playlists, their files, and search. */
  function browseAudio(path: string | null, query: string | undefined): BrowseResult {
    const search = { placeholder: 'Search the audio bin' };
    if (query) {
      const words = query.toLowerCase();
      const items = AUDIO_BIN.flatMap((list, l) =>
        list.items.flatMap((item, i) =>
          `${item.name} ${item.artist}`.toLowerCase().includes(words)
            ? [{ ...audioItem(l, i), group: list.name }]
            : [],
        ),
      );
      return {
        path,
        parent: path,
        title: `“${query}”`,
        kind: 'Search',
        detail: `${items.length} ${items.length === 1 ? 'file' : 'files'}`,
        query,
        search,
        items,
      };
    }
    if (path === null) {
      return {
        path,
        title: 'Audio',
        search,
        items: [
          { path: 'header:bin', label: 'Audio bin', header: true },
          ...AUDIO_BIN.map((list, l) => ({
            path: `apl:${l}`,
            label: list.name,
            detail: `${list.items.length} files`,
            folder: true,
            fire: true,
          })),
        ],
      };
    }
    const [kind, value] = path.split(':');
    const list = kind === 'apl' ? AUDIO_BIN[Number(value)] : undefined;
    if (!list) throw new DriverError('not_found', 'That is no longer in ProPresenter');
    const minutes = Math.round(list.items.reduce((sum, i) => sum + i.seconds, 0) / 60);
    return {
      path,
      title: list.name,
      parent: null,
      kind: 'Audio playlist',
      detail: `${list.items.length} files · ${minutes} min`,
      fire: true,
      search,
      items: list.items.map((_, i) => audioItem(Number(value), i)),
    };
  }

  function fire(entity: string, path: string) {
    const [kind, value, at] = path.split(':');
    if (entity === 'audio-library' && (kind === 'apl' || kind === 'audio')) {
      const item = AUDIO_BIN[Number(value)]?.items[kind === 'apl' ? 0 : Number(at)];
      if (item) {
        env.later(() => fired(`audio "${item.name}"`));
        return;
      }
    }
    const index = Number(value);
    if ((kind === 'slide' || kind === 'cue') && deck.slides[index]) {
      deck.go(index);
      return;
    }
    if (kind === 'item' && PLAYLIST[index] && !PLAYLIST[index]!.header) {
      env.later(() => goToItem(index));
      return;
    }
    if (kind === 'pres') {
      if (value === 'deck') deck.go(0);
      else env.later(() => fired(`presentation "${value}"`));
      return;
    }
    if (kind === 'media' && entity === 'media-library' && MEDIA[index]) {
      env.later(() => fired(`media item ${index + 1}`));
      return;
    }
    throw new DriverError('invalid_params', 'That can’t be fired');
  }

  async function asset(path: string): Promise<DriverAsset> {
    const [kind, value] = path.split('/');
    const index = Number(value);
    const slide = kind === 'slide' ? deck.slides[index] : undefined;
    if (slide) return { contentType: 'image/svg+xml', data: slideSvg(slide.text) };
    if (kind === 'announcement' && ANNOUNCEMENTS[index]) {
      return { contentType: 'image/svg+xml', data: slideSvg(ANNOUNCEMENTS[index]!) };
    }
    if (kind === 'media' && MEDIA[index]) {
      return { contentType: 'image/svg+xml', data: slideSvg(MEDIA[index]!.name) };
    }
    throw new DriverError('not_found', 'No such picture');
  }

  return {
    entities,
    publish() {
      publishSlides();
      publishPlaylist();
      publishAnnouncement();
      publishMessage();
      publishProps();
      publishStage();
      publishCapture();
    },
    publishSlides,
    handleCommand,
    browse,
    asset,
  };
}
