/**
 * The `music` profile: music players with the entities of the Spotify driver, so dashboards made
 * here work with real Spotify, and the music library widget has something to browse.
 *
 * - `music` ("Music", a local library) and `spotify` ("Spotify"), each with: transport (play,
 *   pause, next, previous, seek, shuffle, repeat), now-playing with artwork, a playhead clock,
 *   source-select over playlists, level (the player's volume) and browse (playlists, their
 *   tracks and search, in the shared music shape).
 * - `spotify-output`: source-select over the devices Spotify could play on.
 *
 * Playing moves the playhead and moves on at the end of each track, following shuffle and
 * repeat. With "Internet connection" unticked, `spotify` and `spotify-output` are offline.
 */
import {
  DriverError,
  type BrowseItem,
  type BrowseResult,
  type LocalBrowseRequest,
  type LocalEntityDefinition,
  type RepeatMode,
} from '@enlighten/core';
import {
  playhead,
  readBoolean,
  unknownEntity,
  unsupported,
  type ProfileFactory,
} from './shared.ts';

const PLAYHEAD_TOLERANCE_MS = 500;
/** "Previous" restarts the track when it is further in than this. */
const RESTART_AFTER_MS = 3_000;

interface Track {
  title: string;
  artist: string;
  album: string;
  durationMs: number;
}

interface Playlist {
  id: string;
  label: string;
  tracks: Track[];
}

const t = (title: string, artist: string, album: string, seconds: number): Track => ({
  title,
  artist,
  album,
  durationMs: seconds * 1000,
});

const PLAYERS: { key: string; name: string; playlists: Playlist[] }[] = [
  {
    key: 'music',
    name: 'Music',
    playlists: [
      {
        id: 'walk-in',
        label: 'Walk-in',
        tracks: [
          t('Morning Light', 'Harbor Collective', 'Open Doors', 214),
          t('Still Waters', 'Low Fields', 'Quiet Hours', 248),
          t('Gather Round', 'Harbor Collective', 'Open Doors', 197),
          t('Northbound', 'The Long Table', 'Northbound', 231),
        ],
      },
      {
        id: 'kids-worship',
        label: 'Kids worship',
        tracks: [
          t('Jump for Joy', 'Bright Kids Band', 'Big Big Love', 152),
          t('Every Single Day', 'Bright Kids Band', 'Big Big Love', 168),
          t('Shine Like Stars', 'Little Lights', 'Shine', 141),
        ],
      },
      {
        id: 'christmas',
        label: 'Christmas',
        tracks: [
          t('Winter Hymn', 'Low Fields', 'Snowfall', 223),
          t('Candlelight', 'The Long Table', 'Snowfall', 256),
          t('First Noel (Instrumental)', 'Harbor Collective', 'Advent', 188),
        ],
      },
    ],
  },
  {
    key: 'spotify',
    name: 'Spotify',
    playlists: [
      {
        id: 'top-worship',
        label: 'Top worship',
        tracks: [
          t('Higher Ground', 'City Choir', 'Higher Ground', 276),
          t('Ocean Deep', 'Maren Hale', 'Tides', 241),
          t('Hope Remains', 'City Choir', 'Higher Ground', 263),
          t('Faithful One', 'Maren Hale', 'Tides', 229),
        ],
      },
      {
        id: 'instrumental',
        label: 'Instrumental',
        tracks: [
          t('Piano Prayers I', 'Quiet Keys', 'Piano Prayers', 302),
          t('Piano Prayers II', 'Quiet Keys', 'Piano Prayers', 285),
          t('Ambient Pads', 'Low Fields', 'Space to Breathe', 360),
        ],
      },
      {
        id: 'walk-in-mix',
        label: 'Walk-in mix',
        tracks: [
          t('Morning Glow', 'North Harbour', 'Open Road', 214),
          t('Open Road', 'Clearwater', 'Open Road', 248),
          t('Kindred', 'Hollow Pines', 'Kindred', 197),
          t('Tall Grass', 'Juniper & Vale', 'Fields', 231),
          t('Evening Song', 'Bright Fields Choir', 'Evensong', 263),
          t('Paper Boats', 'North Harbour', 'Open Road', 189),
        ],
      },
      {
        id: 'christmas-walk-in',
        label: 'Christmas walk-in',
        tracks: [
          t('First Snow', 'Clearwater', 'Winter Light', 205),
          t('Candle in the Window', 'Hollow Pines', 'Winter Light', 242),
          t('Little Lights', 'Bright Fields Choir', 'Evensong', 176),
        ],
      },
    ],
  },
];

interface PlayerState {
  playlist: number;
  track: number;
  playing: boolean;
  /** Position at `at`. */
  ms: number;
  at: number;
  volume: number;
  shuffle: boolean;
  repeat: RepeatMode;
  endTimer?: NodeJS.Timeout | undefined;
}

const ACTIONS = ['play', 'pause', 'next', 'previous', 'seek', 'shuffle', 'repeat'] as const;
const OUTPUT = 'spotify-output';
const OUTPUTS = [
  { id: 'booth-pc', label: 'Booth PC' },
  { id: 'lobby-speaker', label: 'Lobby speaker' },
];
const HUES = [200, 350, 260, 30, 90, 170];

const songs = (n: number) => `${n} ${n === 1 ? 'song' : 'songs'}`;

/** A made-up cover: a gradient in the playlist's colour with a note on it. */
function coverSvg(hue: number): Uint8Array {
  return new TextEncoder().encode(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">' +
      `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 70% 55%)"/>` +
      `<stop offset="1" stop-color="hsl(${hue + 50} 60% 25%)"/></linearGradient></defs>` +
      '<rect width="120" height="120" fill="url(#g)"/>' +
      '<path d="M52 36v38a10 10 0 1 0 6 9V48l22-5v22a10 10 0 1 0 6 9V30z" fill="rgba(255,255,255,0.8)"/></svg>',
  );
}

export const musicProfile: ProfileFactory = (env) => {
  const { ctx } = env;
  let internet = true;
  let output = OUTPUTS[0]!.id;
  const states = new Map<string, PlayerState>(
    PLAYERS.map((p) => [
      p.key,
      {
        playlist: 0,
        track: 0,
        playing: false,
        ms: 0,
        at: Date.now(),
        volume: 0.6,
        shuffle: false,
        repeat: 'all',
      },
    ]),
  );

  const playerOf = (key: string) => PLAYERS.find((p) => p.key === key);
  const position = (s: PlayerState) => (s.playing ? s.ms + (Date.now() - s.at) : s.ms);
  const trackOf = (key: string): Track => {
    const s = states.get(key)!;
    return playerOf(key)!.playlists[s.playlist]!.tracks[s.track]!;
  };
  const cover = (key: string, playlist: number) => `cover/${key}/${playlist}`;

  const publish = (key: string) => {
    const player = playerOf(key)!;
    const s = states.get(key)!;
    const track = trackOf(key);
    ctx.updateState(key, 'transport', {
      state: s.playing ? 'playing' : 'paused',
      shuffle: s.shuffle,
      repeat: s.repeat,
    });
    ctx.updateState(key, 'now-playing', {
      title: track.title,
      artist: track.artist,
      album: track.album,
      image: cover(key, s.playlist),
    });
    ctx.updateState(key, 'clock', playhead(position(s), s.playing, track.durationMs));
    ctx.updateState(key, 'source-select', {
      selected: player.playlists[s.playlist]!.id,
      options: player.playlists.map((p) => ({ id: p.id, label: p.label })),
    });
    ctx.updateState(key, 'level', { value: s.volume });
  };

  const publishOutput = () =>
    ctx.updateState(OUTPUT, 'source-select', { selected: output, options: OUTPUTS });

  /** Re-anchor the player at its position (or `changes.ms`) and plan the track's end. */
  const update = (key: string, changes: Partial<Omit<PlayerState, 'endTimer'>> = {}) => {
    const s = states.get(key)!;
    const ms = changes.ms ?? position(s);
    Object.assign(s, changes, { ms, at: Date.now() });
    env.cancel(s.endTimer);
    s.endTimer = undefined;
    if (s.playing) {
      s.endTimer = env.later(
        () => {
          s.endTimer = undefined;
          trackEnded(key);
        },
        Math.max(0, trackOf(key).durationMs - ms),
      );
    }
    publish(key);
  };

  const step = (key: string, by: 1 | -1) => {
    const s = states.get(key)!;
    const count = playerOf(key)!.playlists[s.playlist]!.tracks.length;
    const next =
      s.shuffle && by === 1 && count > 1
        ? (s.track + 1 + Math.floor(Math.random() * (count - 1))) % count
        : (s.track + by + count) % count;
    update(key, { track: next, ms: 0 });
  };

  /** At the end of a track: the same again, another, or stop after the last. */
  const trackEnded = (key: string) => {
    const s = states.get(key)!;
    const count = playerOf(key)!.playlists[s.playlist]!.tracks.length;
    if (s.repeat === 'one') return update(key, { ms: 0 });
    if (!s.shuffle && s.repeat === 'off' && s.track === count - 1) {
      return update(key, { track: 0, ms: 0, playing: false });
    }
    step(key, 1);
  };

  const publishAvailability = () => {
    const availability = internet
      ? { online: true }
      : { online: false, reason: 'No internet connection' };
    ctx.setEntityAvailability('spotify', availability);
    ctx.setEntityAvailability(OUTPUT, availability);
  };

  // --- browsing -------------------------------------------------------------------------------

  const playlistItem = (key: string, index: number): BrowseItem => {
    const list = playerOf(key)!.playlists[index]!;
    const s = states.get(key)!;
    return {
      path: `playlist:${list.id}`,
      label: list.label,
      detail: songs(list.tracks.length),
      image: cover(key, index),
      folder: true,
      fire: true,
      ...(s.playlist === index ? { active: true } : {}),
    };
  };
  const trackItem = (key: string, index: number, i: number, path: string): BrowseItem => {
    const track = playerOf(key)!.playlists[index]!.tracks[i]!;
    const s = states.get(key)!;
    return {
      path,
      label: track.title,
      detail: track.artist,
      durationMs: track.durationMs,
      fire: true,
      ...(s.playlist === index && s.track === i ? { active: true } : {}),
    };
  };

  async function browse({ entity, path, query }: LocalBrowseRequest): Promise<BrowseResult> {
    const player = playerOf(entity);
    if (!player) throw unknownEntity(entity);
    if (entity === 'spotify' && !internet) {
      throw new DriverError('unavailable', 'No internet connection');
    }
    const search = { placeholder: 'Songs, artists, playlists' };
    if (query) {
      const words = query.toLowerCase();
      const lists = player.playlists.flatMap((p, i) =>
        p.label.toLowerCase().includes(words)
          ? [{ ...playlistItem(entity, i), group: 'Playlists' }]
          : [],
      );
      const seen = new Set<string>();
      const found = player.playlists.flatMap((p, i) =>
        p.tracks.flatMap((tr, j) => {
          const text = `${tr.title} ${tr.artist}`.toLowerCase();
          if (!text.includes(words) || seen.has(text)) return [];
          seen.add(text);
          return [{ ...trackItem(entity, i, j, `track:${p.id}:${j}`), group: 'Songs' }];
        }),
      );
      return {
        path,
        parent: path,
        title: `“${query}”`,
        kind: 'Search',
        detail: `${songs(found.length)} · ${lists.length} ${lists.length === 1 ? 'playlist' : 'playlists'}`,
        query,
        search,
        items: [...lists, ...found],
      };
    }
    if (path === null) {
      return {
        path,
        title: player.name,
        search,
        items: [
          { path: 'header:playlists', label: 'Your playlists', header: true },
          ...player.playlists.map((_, i) => playlistItem(entity, i)),
        ],
      };
    }
    const [kind, id] = path.split(':');
    const index = player.playlists.findIndex((p) => p.id === id);
    if (kind !== 'playlist' || index < 0) throw new DriverError('not_found', 'No such playlist');
    const list = player.playlists[index]!;
    const minutes = Math.round(list.tracks.reduce((sum, tr) => sum + tr.durationMs, 0) / 60_000);
    return {
      path,
      title: list.label,
      parent: null,
      kind: 'Playlist',
      detail: `${songs(list.tracks.length)} · ${minutes} min`,
      image: cover(entity, index),
      fire: true,
      search,
      items: list.tracks.map((_, i) => trackItem(entity, index, i, `track:${list.id}:${i}`)),
    };
  }

  /** Play a browse path: `playlist:<id>` from the start, `track:<id>:<index>` from that track. */
  function fire(key: string, path: string) {
    const [kind, id, at] = path.split(':');
    const playlist = playerOf(key)!.playlists.findIndex((p) => p.id === id);
    const track = kind === 'track' ? Number(at) : 0;
    const list = playerOf(key)!.playlists[playlist];
    if (!list || (kind !== 'playlist' && kind !== 'track') || !list.tracks[track]) {
      throw new DriverError('invalid_params', 'That can’t be played');
    }
    env.later(() => update(key, { playlist, track, ms: 0, playing: true }));
  }

  return {
    start(config) {
      internet = readBoolean(config, 'internet', true);
      const entities: LocalEntityDefinition[] = [
        ...PLAYERS.map(({ key, name }) => ({
          key,
          name,
          capabilities: {
            transport: { actions: [...ACTIONS] },
            'now-playing': {},
            clock: { toleranceMs: PLAYHEAD_TOLERANCE_MS },
            'source-select': {},
            level: {},
            browse: {},
          },
        })),
        { key: OUTPUT, name: 'Spotify output', capabilities: { 'source-select': {} } },
      ];
      ctx.setEntities(entities);
      // Spotify stops when the internet goes.
      if (!internet) states.get('spotify')!.playing = false;
      for (const { key } of PLAYERS) update(key);
      publishOutput();
      publishAvailability();
      ctx.log('info', 'Simulating the Music and Spotify players');
    },

    browse,

    async asset(path) {
      const [kind, key, index] = path.split('/');
      const player = key ? playerOf(key) : undefined;
      if (kind !== 'cover' || !player || !player.playlists[Number(index)]) {
        throw new DriverError('not_found', 'No such picture');
      }
      return { contentType: 'image/svg+xml', data: coverSvg(HUES[Number(index) % HUES.length]!) };
    },

    handleCommand(command) {
      const { entity } = command;
      if ((entity === 'spotify' || entity === OUTPUT) && !internet) {
        throw new DriverError('unavailable', 'No internet connection');
      }
      if (entity === OUTPUT) {
        if (command.capability !== 'source-select') throw unsupported(command);
        const option = command.params.option;
        if (!OUTPUTS.some((o) => o.id === option)) {
          throw new DriverError('invalid_params', `No device "${option}"`);
        }
        env.later(() => {
          output = option;
          publishOutput();
        });
        return;
      }
      const player = playerOf(entity);
      if (!player) throw unknownEntity(entity);
      const s = states.get(entity)!;

      switch (command.capability) {
        case 'transport':
          switch (command.action) {
            case 'play':
              env.later(() => update(entity, { playing: true }));
              return;
            case 'pause':
              env.later(() => update(entity, { playing: false }));
              return;
            case 'next':
              env.later(() => step(entity, 1));
              return;
            case 'previous':
              env.later(() =>
                position(s) > RESTART_AFTER_MS ? update(entity, { ms: 0 }) : step(entity, -1),
              );
              return;
            case 'seek': {
              const ms = Math.min(command.params.ms, trackOf(entity).durationMs);
              env.later(() => update(entity, { ms }));
              return;
            }
            case 'shuffle': {
              const on = command.params.on;
              env.later(() => update(entity, { shuffle: on }));
              return;
            }
            case 'repeat': {
              const mode = command.params.mode;
              env.later(() => update(entity, { repeat: mode }));
              return;
            }
            default:
              throw unsupported(command);
          }
        case 'source-select': {
          const index = player.playlists.findIndex((p) => p.id === command.params.option);
          if (index < 0) {
            throw new DriverError('invalid_params', `No playlist "${command.params.option}"`);
          }
          env.later(() => update(entity, { playlist: index, track: 0, ms: 0 }));
          return;
        }
        case 'level': {
          const { value } = command.params;
          env.later(() => {
            s.volume = value;
            ctx.updateState(entity, 'level', { value });
          });
          return;
        }
        case 'browse':
          fire(entity, command.params.path);
          return;
        default:
          throw unsupported(command);
      }
    },
  };
};
