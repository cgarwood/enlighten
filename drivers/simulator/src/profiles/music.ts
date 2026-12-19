/**
 * The `music` profile: the music players the future Mac host agent will expose. There is no
 * real driver yet, so this profile defines the shape that agent should follow.
 *
 * - `music` ("Music", the local library) and `spotify` ("Spotify"), each with:
 *   transport (play, pause, next, previous), now-playing, a playhead clock, source-select over
 *   playlists, and level (the player's volume)
 *
 * Playing moves the playhead and moves on to the next track at the end of each one. With
 * "Internet connection" unticked, `spotify` is offline.
 */
import { DriverError, type LocalEntityDefinition } from '@enlighten/core';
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
  endTimer?: NodeJS.Timeout | undefined;
}

export const musicProfile: ProfileFactory = (env) => {
  const { ctx } = env;
  let internet = true;
  const states = new Map<string, PlayerState>(
    PLAYERS.map((p) => [
      p.key,
      { playlist: 0, track: 0, playing: false, ms: 0, at: Date.now(), volume: 0.6 },
    ]),
  );

  const playerOf = (key: string) => PLAYERS.find((p) => p.key === key);
  const position = (s: PlayerState) => (s.playing ? s.ms + (Date.now() - s.at) : s.ms);
  const trackOf = (key: string): Track => {
    const s = states.get(key)!;
    return playerOf(key)!.playlists[s.playlist]!.tracks[s.track]!;
  };

  const publish = (key: string) => {
    const player = playerOf(key)!;
    const s = states.get(key)!;
    const track = trackOf(key);
    ctx.updateState(key, 'transport', { state: s.playing ? 'playing' : 'paused' });
    ctx.updateState(key, 'now-playing', {
      title: track.title,
      artist: track.artist,
      album: track.album,
    });
    ctx.updateState(key, 'clock', playhead(position(s), s.playing, track.durationMs));
    ctx.updateState(key, 'source-select', {
      selected: player.playlists[s.playlist]!.id,
      options: player.playlists.map((p) => ({ id: p.id, label: p.label })),
    });
    ctx.updateState(key, 'level', { value: s.volume });
  };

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
          step(key, 1);
        },
        Math.max(0, trackOf(key).durationMs - ms),
      );
    }
    publish(key);
  };

  const step = (key: string, by: 1 | -1) => {
    const s = states.get(key)!;
    const count = playerOf(key)!.playlists[s.playlist]!.tracks.length;
    update(key, { track: (s.track + by + count) % count, ms: 0 });
  };

  const publishAvailability = () => {
    ctx.setEntityAvailability(
      'spotify',
      internet ? { online: true } : { online: false, reason: 'No internet connection' },
    );
  };

  return {
    start(config) {
      internet = readBoolean(config, 'internet', true);
      const entities: LocalEntityDefinition[] = PLAYERS.map(({ key, name }) => ({
        key,
        name,
        capabilities: {
          transport: { actions: ['play', 'pause', 'next', 'previous'] },
          'now-playing': {},
          clock: { toleranceMs: PLAYHEAD_TOLERANCE_MS },
          'source-select': {},
          level: {},
        },
      }));
      ctx.setEntities(entities);
      // Spotify stops when the internet goes.
      if (!internet) states.get('spotify')!.playing = false;
      for (const { key } of PLAYERS) update(key);
      publishAvailability();
      ctx.log('info', 'Simulating the Music and Spotify players');
    },

    handleCommand(command) {
      const { entity } = command;
      const player = playerOf(entity);
      if (!player) throw unknownEntity(entity);
      if (entity === 'spotify' && !internet) {
        throw new DriverError('unavailable', 'No internet connection');
      }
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
        default:
          throw unsupported(command);
      }
    },
  };
};
