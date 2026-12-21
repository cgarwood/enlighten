/**
 * The entity layout every TV driver uses (Roku now; Vizio, Android TV, Sharp and others
 * later), so a dashboard, script or automation written against one TV works with another
 * brand: point it at the other device and keep the entity keys and input ids.
 *
 * | Key      | Capabilities                             | When                                |
 * | -------- | ---------------------------------------- | ----------------------------------- |
 * | `tv`     | `power`, `source-select` (inputs), `remote` | always (each one if the TV has it) |
 * | `volume` | `level`, `mute`                          | only if the TV reports its volume   |
 * | `apps`   | `source-select` (installed apps)         | smart TVs                           |
 *
 * Volume is its own entity so a toggle bound to `tv` always means power, and a fader or mute
 * button bound to `volume` means the speakers. A TV that can only step its volume (Roku) has
 * no `volume` entity; its `remote` has `volume-up`, `volume-down` and `mute` keys instead.
 *
 * Input options use shared ids ({@link tvInputId}): `hdmi1`, `hdmi2`, `av1`, `component1`,
 * `vga1`, `displayport1`, `usb1`, `tuner`, labelled with the name the TV shows (which the
 * owner may have renamed, e.g. "ProPresenter"). While a TV is off, or shows an app or its
 * home screen, no input is selected. App option ids are the platform's own and differ between
 * brands; `home` stands for the home screen where the platform has one.
 */
import type { LocalEntityDefinition } from './entity.ts';

export const TV_ENTITY = { tv: 'tv', volume: 'volume', apps: 'apps' } as const;

/** The `apps` option for the TV's home screen. */
export const TV_HOME_OPTION = 'home';

export interface TvLayout {
  /** The `tv` entity's name. Default "TV". */
  name?: string;
  /** It reports and controls power. Default true. */
  power?: boolean;
  /** It reports and selects physical inputs. Default true. */
  inputs?: boolean;
  /** The remote keys it accepts; omit for no `remote`. */
  remoteKeys?: readonly string[];
  /** Its volume, if it reports it: which of level and mute it has. */
  volume?: { level?: boolean; mute?: boolean; hasDb?: boolean };
  /** It lists and launches apps. */
  apps?: boolean;
}

/** The entities of a TV with this layout. */
export function tvEntities(layout: TvLayout): LocalEntityDefinition[] {
  const tv: LocalEntityDefinition = {
    key: TV_ENTITY.tv,
    name: layout.name ?? 'TV',
    capabilities: {},
  };
  if (layout.power ?? true) tv.capabilities.power = {};
  if (layout.inputs ?? true) tv.capabilities['source-select'] = {};
  if (layout.remoteKeys) tv.capabilities.remote = { keys: [...layout.remoteKeys] };

  const entities: LocalEntityDefinition[] = [];
  if (Object.keys(tv.capabilities).length > 0) entities.push(tv);
  if (layout.volume && (layout.volume.level || layout.volume.mute)) {
    const volume: LocalEntityDefinition = {
      key: TV_ENTITY.volume,
      name: 'Volume',
      capabilities: {},
    };
    if (layout.volume.level) {
      volume.capabilities.level = layout.volume.hasDb ? { hasDb: true } : {};
    }
    if (layout.volume.mute) volume.capabilities.mute = {};
    entities.push(volume);
  }
  if (layout.apps) {
    entities.push({ key: TV_ENTITY.apps, name: 'Apps', capabilities: { 'source-select': {} } });
  }
  return entities;
}

const NUMBERED: [RegExp, string][] = [
  [/^hdmi(\d*)$/, 'hdmi'],
  [/^(?:av|composite|cvbs|video)(\d*)$/, 'av'],
  [/^(?:component|comp|ypbpr)(\d*)$/, 'component'],
  [/^(?:vga|pc|rgb)(\d*)$/, 'vga'],
  [/^(?:displayport|dp)(\d*)$/, 'displayport'],
  [/^usb(\d*)$/, 'usb'],
];
const TUNER = /^(?:tuner|tv|dtv|atv|antenna|air|cable|livetv)$/;

/**
 * The shared id for an input, from whatever the TV calls it: "HDMI 2", "HDMI-2" and "hdmi2"
 * all give `hdmi2`; "HDMI" gives `hdmi1`; "Antenna", "DTV" and "Live TV" give `tuner`. A name
 * that matches none of these becomes a lowercase slug of itself.
 */
export function tvInputId(name: string): string {
  const compact = name.toLowerCase().replace(/[^a-z0-9]+/g, '');
  if (TUNER.test(compact)) return 'tuner';
  for (const [pattern, prefix] of NUMBERED) {
    const match = pattern.exec(compact);
    if (match) return `${prefix}${match[1] || '1'}`;
  }
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'input';
}
