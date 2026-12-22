/**
 * Roku External Control Protocol (ECP): plain HTTP on port 8060. Queries answer with small,
 * flat XML documents; commands are bodiless POSTs (`/keypress/Home`, `/launch/12`).
 *
 * The parsing here is deliberately minimal: ECP's documents are one level deep with no
 * namespaces, so a few regular expressions read them without an XML dependency.
 */
import { tvInputId, type PowerStateValue, type RemoteKey } from '@enlighten/core';

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function decodeXml(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === '#') {
      const code =
        name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

function attributes(text: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const match of text.matchAll(/([a-z][\w-]*)\s*=\s*"([^"]*)"/gi)) {
    result[match[1]!] = decodeXml(match[2]!);
  }
  return result;
}

/** `/query/device-info`: each child element's text, by element name. */
export function parseDeviceInfo(xml: string): Record<string, string> {
  const body = /<device-info[^>]*>([\s\S]*)<\/device-info>/i.exec(xml)?.[1];
  if (body === undefined) throw new Error('Not a Roku device-info answer');
  const result: Record<string, string> = {};
  for (const match of body.matchAll(/<([a-z][\w-]*)>([^<]*)<\/\1>/gi)) {
    result[match[1]!] = decodeXml(match[2]!.trim());
  }
  return result;
}

export interface RokuApp {
  id: string;
  /** `appl` (a channel), `tvin` (a TV input), `home` or `menu` (the home screen), `ssvr` (screensaver). */
  type: string;
  name: string;
}

function parseApp(attrs: string, text: string): RokuApp {
  const a = attributes(attrs);
  return { id: a.id ?? '', type: a.type ?? '', name: decodeXml(text.trim()) };
}

/** `/query/apps`: the installed channels and, on a Roku TV, its inputs. */
export function parseApps(xml: string): RokuApp[] {
  if (!/<apps\b/i.test(xml)) throw new Error('Not a Roku apps answer');
  return [...xml.matchAll(/<app\b([^>]*)>([^<]*)<\/app>/gi)]
    .map((m) => parseApp(m[1]!, m[2]!))
    .filter((app) => app.id !== '');
}

/**
 * `/query/active-app`: what is on screen. The home screen (returned as `null`) is
 * `<app>Roku</app>` with no id, or on Roku OS 16 an app of type `home`; a screensaver, if one is running, is a separate element after it.
 */
export function parseActiveApp(xml: string): RokuApp | null {
  const body = /<active-app[^>]*>([\s\S]*)<\/active-app>/i.exec(xml)?.[1];
  if (body === undefined) throw new Error('Not a Roku active-app answer');
  const match = /<app\b([^>]*)>([^<]*)<\/app>/i.exec(body);
  if (!match) return null;
  const app = parseApp(match[1]!, match[2]!);
  return app.id === '' || app.type === 'home' ? null : app;
}

/**
 * `power-mode` from device-info. A Roku TV that is "off" with Fast TV start reports
 * `DisplayOff` (or `Ready`, `Suspend`, `Headless` on some models) and keeps answering ECP;
 * without Fast TV start it stops answering, and the device shows as disconnected.
 */
export function powerStateOf(mode: string | undefined): PowerStateValue {
  if (mode === undefined) return 'unknown';
  if (mode === 'PowerOn') return 'on';
  if (['DisplayOff', 'Ready', 'Suspend', 'Headless'].includes(mode)) return 'off';
  return 'unknown';
}

/** The shared input id for a Roku TV input channel (`tvinput.hdmi2` → `hdmi2`), if it is one. */
export function inputIdOf(app: Pick<RokuApp, 'id' | 'type'>): string | undefined {
  if (app.type !== 'tvin' && !app.id.startsWith('tvinput.')) return undefined;
  const raw = app.id.replace(/^tvinput\./, '');
  if (raw === 'cvbs') return 'av1';
  if (raw === 'dtv') return 'tuner';
  return tvInputId(raw);
}

/** Shared remote keys and Roku's names for them. */
export const ROKU_KEYS = {
  power: 'Power',
  'power-on': 'PowerOn',
  'power-off': 'PowerOff',
  home: 'Home',
  back: 'Back',
  info: 'Info',
  search: 'Search',
  up: 'Up',
  down: 'Down',
  left: 'Left',
  right: 'Right',
  select: 'Select',
  enter: 'Enter',
  backspace: 'Backspace',
  'play-pause': 'Play',
  rewind: 'Rev',
  'fast-forward': 'Fwd',
  replay: 'InstantReplay',
  'volume-up': 'VolumeUp',
  'volume-down': 'VolumeDown',
  mute: 'VolumeMute',
  'channel-up': 'ChannelUp',
  'channel-down': 'ChannelDown',
} as const satisfies Partial<Record<RemoteKey, string>>;

/** Keys only Roku has. */
export const ROKU_EXTRA_KEYS = { 'find-remote': 'FindRemote' } as const;

/** Keys a Roku streaming player (not a TV) lacks: it has no power, speakers or tuner. */
const TV_ONLY = new Set([
  'power',
  'power-on',
  'power-off',
  'volume-up',
  'volume-down',
  'mute',
  'channel-up',
  'channel-down',
]);

/** The remote keys a Roku accepts, from its device-info. */
export function keysFor(info: Record<string, string>): string[] {
  const isTv = info['is-tv'] === 'true';
  const keys: string[] = Object.keys(ROKU_KEYS).filter((key) => isTv || !TV_ONLY.has(key));
  if (info['supports-find-remote'] === 'true') keys.push('find-remote');
  return keys;
}

export function rokuKeyFor(key: string): string | undefined {
  const all: Record<string, string> = { ...ROKU_KEYS, ...ROKU_EXTRA_KEYS };
  return Object.hasOwn(all, key) ? all[key] : undefined;
}
