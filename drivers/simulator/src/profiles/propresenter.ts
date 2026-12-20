/**
 * The `propresenter` profile: ProPresenter 7 with the same entity keys, names and capabilities
 * as drivers/propresenter. Timers, macros and clear groups have fixed UUIDs here, so their keys
 * (`timer-<uuid>`, …) stay the same from run to run; a real ProPresenter has its own.
 *
 * - `next`, `previous`: step through a twelve-slide "Sunday Service" presentation
 * - `presentation`, `slide`: status (name and slide number; the slide's text)
 * - `look`: source-select over three looks
 * - `audience-screens`, `stage-screens`: power on/off
 * - `media`, `audio`: transport, now-playing and a playhead clock; media loops, audio advances
 * - `video-countdown`: the time left in the playing media item
 * - `timer-<uuid>`: "Service countdown" (5 min countdown) and "Sermon" (count up)
 * - `clear-<layer>`, `clear-group-<uuid>` (two), `macro-<uuid>` (three): triggers
 * - `slides`, `playlist`, `announcement`, a message, props, the stage, capture and the browse
 *   entities: see propresenter-remote.ts
 */
import {
  DriverError,
  clockValueAt,
  type ClockState,
  type LocalCommand,
  type LocalEntityDefinition,
} from '@enlighten/core';
import { createRemote, type SimSlide } from './propresenter-remote.ts';
import { playhead, unsupported, type ProfileFactory } from './shared.ts';

const TIMER_TOLERANCE_MS = 1_000;
const PLAYHEAD_TOLERANCE_MS = 500;

/** As drivers/propresenter's keySegment: UUIDs lowercased, anything else made safe. */
const keySegment = (uuid: string) => uuid.toLowerCase().replace(/[^a-z0-9._-]/g, '-');

const PRESENTATION = 'Sunday Service';
const SLIDES = [
  'Welcome to Sunday Service',
  'Morning breaks across the hills\nWe lift our eyes to see',
  'Every shadow flees away\nWhen Your light is shining free',
  'Sing it out, sing it loud\nAll the earth, all the crowd',
  'Grace that found us where we were\nLove that never lets us go',
  'Sing it out, sing it loud\nAll the earth, all the crowd',
  'Steady hands and open doors\nYou have gone ahead of us',
  'In the waiting, in the storm\nWe will rest our hearts in trust',
  'Sing it out, sing it loud\nAll the earth, all the crowd',
  'Announcements',
  'Next week: Family Sunday\nKids join us in the main room',
  'Thank you for worshipping with us',
];

/** The section and colour of each slide, as ProPresenter's groups. */
const GROUPS: [string, string][] = [
  ['Welcome', '#5c6b7a'],
  ['Verse 1', '#0077cc'],
  ['Verse 1', '#0077cc'],
  ['Chorus', '#cc004e'],
  ['Verse 2', '#005999'],
  ['Chorus', '#cc004e'],
  ['Verse 3', '#003c66'],
  ['Bridge', '#8a3ffc'],
  ['Chorus', '#cc004e'],
  ['Announcements', '#2e9e5b'],
  ['Announcements', '#2e9e5b'],
  ['Closing', '#5c6b7a'],
];
const DECK: SimSlide[] = SLIDES.map((text, i) => ({
  text,
  group: GROUPS[i]![0],
  color: GROUPS[i]![1],
}));

const LOOKS = [
  { uuid: '5f0c1a7e-2b4d-4c8e-9a31-6d7e8f901a01', name: 'Default' },
  { uuid: '5f0c1a7e-2b4d-4c8e-9a31-6d7e8f901a02', name: 'Lyrics only' },
  { uuid: '5f0c1a7e-2b4d-4c8e-9a31-6d7e8f901a03', name: 'Stage only' },
];

interface Timer {
  uuid: string;
  name: string;
  countsUp: boolean;
  durationMs?: number;
  clock: ClockState;
}

const SERVICE_COUNTDOWN = 'a3c9e2f0-1d4b-4e6a-8c7f-2b9d0e1f3a41';
const SERMON = 'a3c9e2f0-1d4b-4e6a-8c7f-2b9d0e1f3a42';

const CLEAR_LAYERS = [
  ['slide', 'Clear slide'],
  ['media', 'Clear media'],
  ['audio', 'Clear audio'],
  ['props', 'Clear props'],
  ['messages', 'Clear messages'],
  ['announcements', 'Clear announcements'],
  ['video_input', 'Clear video input'],
] as const;
type ClearLayer = (typeof CLEAR_LAYERS)[number][0];
const clearLayerKey = (layer: string) => `clear-${layer.replace(/_/g, '-')}`;

const CLEAR_GROUPS: { uuid: string; name: string; layers: ClearLayer[] }[] = [
  {
    uuid: '7b2e4d6f-8a1c-4f3e-b5d7-9c0a1e2f4b51',
    name: 'Clear to logo',
    layers: ['slide', 'media'],
  },
  {
    uuid: '7b2e4d6f-8a1c-4f3e-b5d7-9c0a1e2f4b52',
    name: 'Clear all',
    layers: ['slide', 'media', 'audio', 'props', 'messages', 'announcements'],
  },
];

/** Macros have a colour and an icon in ProPresenter; the driver passes both on. */
const MACROS = [
  { uuid: 'c4d5e6f7-0a1b-4c2d-9e3f-5a6b7c8d9e61', name: 'Service start', color: '#0ea5e9' },
  { uuid: 'c4d5e6f7-0a1b-4c2d-9e3f-5a6b7c8d9e62', name: 'Sermon', color: '#22c55e' },
  { uuid: 'c4d5e6f7-0a1b-4c2d-9e3f-5a6b7c8d9e63', name: 'Closing', color: '#a855f7' },
];

/** A macro icon, as ProPresenter serves one: a small SVG (a lightning bolt here). */
const MACRO_ICON = new TextEncoder().encode(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24">' +
    '<path d="M13 2 4 14h7l-1 8 9-12h-7z" fill="none" stroke="#fff" stroke-width="2" ' +
    'stroke-linejoin="round"/></svg>',
);

interface Item {
  name: string;
  artist?: string;
  durationMs: number;
}

const LAYERS = [
  {
    key: 'media',
    name: 'Media',
    loops: true,
    items: [
      { name: 'Worship background', durationMs: 45_000 },
      { name: 'Countdown video', durationMs: 300_000 },
      { name: 'Announcements loop', durationMs: 90_000 },
    ],
  },
  {
    key: 'audio',
    name: 'Audio',
    loops: false,
    items: [
      { name: 'Walk-in Mix', artist: 'Harbor Collective', durationMs: 204_000 },
      { name: 'Quiet Strings', artist: 'Low Fields', durationMs: 187_000 },
      { name: 'Piano Pad in D', artist: 'Low Fields', durationMs: 240_000 },
    ],
  },
] as const satisfies { key: string; name: string; loops: boolean; items: Item[] }[];
type LayerKey = (typeof LAYERS)[number]['key'];

interface LayerState {
  /** The loaded item, or undefined when the layer is clear. */
  index: number | undefined;
  playing: boolean;
  /** Playhead at `at`. */
  ms: number;
  at: number;
  endTimer?: NodeJS.Timeout | undefined;
}

export const propresenterProfile: ProfileFactory = (env) => {
  const { ctx } = env;
  let slideIndex = 2;
  let slideShowing = true;
  let lookIndex = 0;
  const screens = new Map([
    ['audience-screens', true],
    ['stage-screens', true],
  ]);
  const layers = new Map<LayerKey, LayerState>([
    ['media', { index: 0, playing: true, ms: 0, at: Date.now() }],
    ['audio', { index: 0, playing: false, ms: 0, at: Date.now() }],
  ]);
  const timers = new Map<string, Timer>([
    [
      SERVICE_COUNTDOWN,
      {
        uuid: SERVICE_COUNTDOWN,
        name: 'Service countdown',
        countsUp: false,
        durationMs: 300_000,
        clock: { kind: 'countdown', ms: 300_000, at: Date.now(), rate: 0, durationMs: 300_000 },
      },
    ],
    [
      SERMON,
      {
        uuid: SERMON,
        name: 'Sermon',
        countsUp: true,
        clock: { kind: 'countup', ms: 0, at: Date.now(), rate: 0 },
      },
    ],
  ]);
  const overrunTimers = new Map<string, NodeJS.Timeout>();

  const timerKey = (uuid: string) => `timer-${keySegment(uuid)}`;
  const layerDef = (key: LayerKey) => LAYERS.find((l) => l.key === key)!;
  const itemOf = (key: LayerKey): Item | undefined => {
    const state = layers.get(key)!;
    return state.index === undefined ? undefined : layerDef(key).items[state.index];
  };
  const positionOf = (state: LayerState) =>
    state.playing ? state.ms + (Date.now() - state.at) : state.ms;

  const remote = createRemote(env, {
    title: PRESENTATION,
    slides: DECK,
    index: () => slideIndex,
    go: (index) =>
      env.later(() => {
        slideIndex = index;
        slideShowing = true;
        publishSlide();
      }),
  });

  const entities = (): LocalEntityDefinition[] => [
    { key: 'next', name: 'Next slide', capabilities: { trigger: {} } },
    { key: 'previous', name: 'Previous slide', capabilities: { trigger: {} } },
    { key: 'presentation', name: 'Presentation', capabilities: { status: {} } },
    { key: 'slide', name: 'Current slide', capabilities: { status: {} } },
    { key: 'look', name: 'Look', capabilities: { 'source-select': {} } },
    { key: 'audience-screens', name: 'Audience screens', capabilities: { power: {} } },
    { key: 'stage-screens', name: 'Stage screens', capabilities: { power: {} } },
    ...LAYERS.map(({ key, name }) => ({
      key,
      name,
      capabilities: {
        transport: {
          actions: ['play' as const, 'pause' as const, 'next' as const, 'previous' as const],
        },
        'now-playing': {},
        clock: { toleranceMs: PLAYHEAD_TOLERANCE_MS },
      },
    })),
    {
      key: 'video-countdown',
      name: 'Video countdown',
      capabilities: { clock: { toleranceMs: TIMER_TOLERANCE_MS } },
    },
    ...[...timers.values()].map((timer) => ({
      key: timerKey(timer.uuid),
      name: timer.name,
      capabilities: { clock: { controllable: true, toleranceMs: TIMER_TOLERANCE_MS } },
    })),
    ...CLEAR_LAYERS.map(([layer, name]) => ({
      key: clearLayerKey(layer),
      name,
      capabilities: { trigger: {} },
    })),
    ...CLEAR_GROUPS.map((group) => ({
      key: `clear-group-${keySegment(group.uuid)}`,
      name: group.name,
      capabilities: { trigger: {} },
    })),
    ...MACROS.map((macro) => ({
      key: `macro-${keySegment(macro.uuid)}`,
      name: macro.name,
      capabilities: { trigger: {} },
      color: macro.color,
      image: `macro/${macro.uuid}/1`,
    })),
    ...remote.entities(),
  ];

  // --- state -------------------------------------------------------------------------------

  const publishSlide = () => {
    ctx.updateState('presentation', 'status', {
      value: `${PRESENTATION} · slide ${slideIndex + 1} of ${SLIDES.length}`,
      severity: 'ok',
    });
    ctx.updateState('slide', 'status', {
      value: slideShowing ? (SLIDES[slideIndex] ?? '') : '',
      severity: 'ok',
    });
    remote.publishSlides();
  };

  const publishLook = () =>
    ctx.updateState('look', 'source-select', {
      selected: LOOKS[lookIndex]?.uuid ?? null,
      options: LOOKS.map((look) => ({ id: look.uuid, label: look.name })),
    });

  const publishScreen = (key: string) =>
    ctx.updateState(key, 'power', { state: screens.get(key) ? 'on' : 'off' });

  const publishVideoCountdown = () => {
    const media = layers.get('media')!;
    const item = itemOf('media');
    const left = item ? Math.max(0, item.durationMs - positionOf(media)) : 0;
    ctx.updateState('video-countdown', 'clock', {
      kind: 'countdown',
      ms: left,
      at: Date.now(),
      rate: item && media.playing ? -1 : 0,
    });
  };

  const publishLayer = (key: LayerKey) => {
    const state = layers.get(key)!;
    const item = itemOf(key);
    ctx.updateState(key, 'transport', {
      state: item ? (state.playing ? 'playing' : 'paused') : 'stopped',
    });
    ctx.updateState(
      key,
      'now-playing',
      item ? { title: item.name, ...(item.artist ? { artist: item.artist } : {}) } : {},
    );
    ctx.updateState(
      key,
      'clock',
      playhead(item ? positionOf(state) : 0, Boolean(item && state.playing), item?.durationMs),
    );
    if (key === 'media') publishVideoCountdown();
  };

  /** Re-anchor a layer at its current position, playing or not, and plan the item's end. */
  const setLayer = (key: LayerKey, changes: Partial<Omit<LayerState, 'endTimer'>>) => {
    const state = layers.get(key)!;
    const ms = changes.ms ?? positionOf(state);
    Object.assign(state, changes, { ms, at: Date.now() });
    env.cancel(state.endTimer);
    state.endTimer = undefined;
    const item = itemOf(key);
    if (item && state.playing) {
      state.endTimer = env.later(
        () => {
          state.endTimer = undefined;
          const def = layerDef(key);
          if (def.loops) setLayer(key, { ms: 0 });
          else setLayer(key, { index: ((state.index ?? 0) + 1) % def.items.length, ms: 0 });
        },
        Math.max(0, item.durationMs - ms),
      );
    }
    publishLayer(key);
  };

  const stepItem = (key: LayerKey, by: 1 | -1) => {
    const state = layers.get(key)!;
    const count = layerDef(key).items.length;
    setLayer(key, { index: ((state.index ?? -by) + by + count) % count, ms: 0, playing: true });
  };

  const publishTimer = (timer: Timer) => {
    ctx.updateState(timerKey(timer.uuid), 'clock', timer.clock);
    const pending = overrunTimers.get(timer.uuid);
    env.cancel(pending);
    overrunTimers.delete(timer.uuid);
    const { clock } = timer;
    if (clock.rate === -1 && !clock.overrun) {
      overrunTimers.set(
        timer.uuid,
        env.later(
          () => {
            overrunTimers.delete(timer.uuid);
            timer.clock = { ...timer.clock, ms: 0, at: Date.now(), overrun: true };
            ctx.updateState(timerKey(timer.uuid), 'clock', timer.clock);
          },
          Math.max(0, clockValueAt(clock, Date.now())),
        ),
      );
    }
  };

  const clearLayer = (layer: ClearLayer) => {
    if (layer === 'slide') {
      slideShowing = false;
      publishSlide();
    } else if (layer === 'media' || layer === 'audio') {
      setLayer(layer, { index: undefined, playing: false, ms: 0 });
    }
    // Props, messages, announcements and video input have nothing to show here.
  };

  const timerCommand = (timer: Timer, command: Extract<LocalCommand, { capability: 'clock' }>) => {
    const now = Date.now();
    const value = clockValueAt(timer.clock, now);
    const rate = timer.countsUp ? 1 : -1;
    const base = {
      kind: timer.clock.kind,
      ...(timer.durationMs !== undefined ? { durationMs: timer.durationMs } : {}),
    };
    switch (command.action) {
      case 'start':
        return { ...timer.clock, ms: value, at: now, rate } satisfies ClockState;
      case 'stop':
        return { ...timer.clock, ms: value, at: now, rate: 0 } satisfies ClockState;
      case 'reset':
        return {
          ...base,
          ms: timer.countsUp ? 0 : (timer.durationMs ?? 0),
          at: now,
          rate: 0,
        } satisfies ClockState;
      case 'setDuration': {
        if (timer.countsUp) {
          throw new DriverError('unsupported', 'Only countdown timers have a duration');
        }
        // ProPresenter takes whole seconds.
        const ms = Math.round(command.params.ms / 1000) * 1000;
        timer.durationMs = ms;
        return timer.clock.rate === 0
          ? ({ kind: 'countdown', ms, at: now, rate: 0, durationMs: ms } satisfies ClockState)
          : { ...timer.clock, durationMs: ms };
      }
    }
  };

  return {
    start() {
      ctx.setEntities(entities());
      publishSlide();
      publishLook();
      for (const key of screens.keys()) publishScreen(key);
      for (const { key } of LAYERS) setLayer(key, {});
      for (const timer of timers.values()) publishTimer(timer);
      remote.publish();
      ctx.log('info', `Simulating ProPresenter with "${PRESENTATION}" loaded`);
    },

    browse: (request) => remote.browse(request),
    asset: (path) =>
      MACROS.some((m) => path === `macro/${m.uuid}/1`)
        ? Promise.resolve({ contentType: 'image/svg+xml', data: MACRO_ICON })
        : remote.asset(path),

    handleCommand(command) {
      const { entity, capability } = command;
      if (remote.handleCommand(command)) return;

      if ((entity === 'next' || entity === 'previous') && capability === 'trigger') {
        env.later(() => {
          slideIndex = Math.min(
            SLIDES.length - 1,
            Math.max(0, slideIndex + (entity === 'next' ? 1 : -1)),
          );
          slideShowing = true;
          publishSlide();
        });
        return;
      }

      const layer = CLEAR_LAYERS.find(([name]) => clearLayerKey(name) === entity);
      if (layer && capability === 'trigger') {
        env.later(() => clearLayer(layer[0]));
        return;
      }
      const group = CLEAR_GROUPS.find((g) => `clear-group-${keySegment(g.uuid)}` === entity);
      if (group && capability === 'trigger') {
        env.later(() => group.layers.forEach(clearLayer));
        return;
      }
      const macro = MACROS.find((m) => `macro-${keySegment(m.uuid)}` === entity);
      if (macro && capability === 'trigger') {
        env.later(() => ctx.log('info', `Macro "${macro.name}" fired`));
        return;
      }

      if (entity === 'look' && command.capability === 'source-select') {
        const index = LOOKS.findIndex((l) => l.uuid === command.params.option);
        if (index < 0) throw new DriverError('invalid_params', 'ProPresenter has no such look');
        env.later(() => {
          lookIndex = index;
          publishLook();
        });
        return;
      }

      if (screens.has(entity) && command.capability === 'power') {
        let on: boolean;
        if (command.action === 'toggle') on = !screens.get(entity);
        else if (command.params.state === 'standby') {
          throw new DriverError('invalid_params', 'Screens can only be turned on or off');
        } else on = command.params.state === 'on';
        env.later(() => {
          screens.set(entity, on);
          publishScreen(entity);
        });
        return;
      }

      const media = LAYERS.find((l) => l.key === entity);
      if (media && command.capability === 'transport') {
        const { action } = command;
        if (action === 'stop') throw unsupported(command);
        if ((action === 'play' || action === 'pause') && !itemOf(media.key)) {
          throw new DriverError(
            'invalid_params',
            'ProPresenter found nothing to do that with (is anything loaded?)',
          );
        }
        env.later(() => {
          if (action === 'play') setLayer(media.key, { playing: true });
          else if (action === 'pause') setLayer(media.key, { playing: false });
          else stepItem(media.key, action === 'next' ? 1 : -1);
        });
        return;
      }

      const timer = [...timers.values()].find((tm) => timerKey(tm.uuid) === entity);
      if (timer && command.capability === 'clock') {
        const next = timerCommand(timer, command);
        env.later(() => {
          timer.clock = next;
          publishTimer(timer);
        });
        return;
      }

      throw unsupported(command);
    },
  };
};
