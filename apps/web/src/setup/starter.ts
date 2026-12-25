/**
 * A first dashboard made from the devices there are: a page for each, with the widget that suits
 * each of its entities. It is a start to edit, so it leaves out what has no obvious widget and
 * stops before a page gets long.
 */
import { slugify } from '@enlighten/core';
import type { RawValue } from '@enlighten/core/dashboard';

export interface StarterEntity {
  key: string;
  name: string;
  device: string;
  deviceLabel: string;
  capabilities: string[];
}

type Raw = Record<string, RawValue>;

interface Rule {
  widget: string;
  /** The entity has all of these. */
  needs: string[];
  /** At most this many on a page. */
  max: number;
  icon: string;
  /** The widget doesn't show the entity's name by itself. */
  titled?: boolean;
}

/** The first rule that fits an entity decides its widget. */
const RULES: Rule[] = [
  { widget: 'video', needs: ['video'], max: 1, icon: 'camera' },
  { widget: 'now-playing', needs: ['now-playing'], max: 2, icon: 'music' },
  { widget: 'cue-list', needs: ['sequence'], max: 2, icon: 'present' },
  { widget: 'channel-strip', needs: ['level', 'mute'], max: 12, icon: 'audio' },
  { widget: 'source-picker', needs: ['source-select'], max: 6, icon: 'video', titled: true },
  { widget: 'light', needs: ['level', 'power'], max: 6, icon: 'light' },
  { widget: 'light', needs: ['level', 'switch'], max: 6, icon: 'light' },
  { widget: 'clock', needs: ['clock'], max: 2, icon: 'clock' },
  { widget: 'fader', needs: ['level'], max: 6, icon: 'sliders', titled: true },
  { widget: 'toggle', needs: ['power'], max: 12, icon: 'power', titled: true },
  { widget: 'toggle', needs: ['switch'], max: 12, icon: 'power', titled: true },
  { widget: 'toggle', needs: ['mute'], max: 12, icon: 'mute', titled: true },
  { widget: 'live-button', needs: ['button'], max: 24, icon: 'zap' },
  { widget: 'button', needs: ['trigger'], max: 12, icon: 'zap', titled: true },
  { widget: 'status', needs: ['status'], max: 4, icon: 'rack' },
  { widget: 'status', needs: ['sensor'], max: 6, icon: 'rack' },
];
const MAX_WIDGETS = 24;

const ruleFor = (entity: StarterEntity) =>
  RULES.findIndex((rule) => rule.needs.every((c) => entity.capabilities.includes(c)));

/** The pages for these entities, a device at a time, in the order the devices come. */
export function starterPages(entities: readonly StarterEntity[]): Raw[] {
  const devices = new Map<string, StarterEntity[]>();
  for (const entity of entities) {
    devices.set(entity.device, [...(devices.get(entity.device) ?? []), entity]);
  }
  const pages: Raw[] = [];
  const ids = new Set<string>();
  for (const list of devices.values()) {
    const title = list[0]!.deviceLabel;
    const used = new Map<string, number>();
    const fitting = list
      .map((entity) => ({ entity, rank: ruleFor(entity) }))
      .filter(({ rank }) => rank >= 0);
    // Alike widgets together, in the order the driver lists them: it puts what matters first.
    const order = [...new Set(fitting.map(({ rank }) => rank))];
    const chosen = fitting
      .sort((a, b) => order.indexOf(a.rank) - order.indexOf(b.rank))
      .filter(({ rank }) => {
        const { widget, max } = RULES[rank]!;
        const count = (used.get(widget) ?? 0) + 1;
        used.set(widget, count);
        return count <= max;
      })
      .slice(0, MAX_WIDGETS);
    if (chosen.length === 0) continue;
    const base = slugify(title);
    let id = base;
    for (let n = 2; ids.has(id); n++) id = `${base}-${n}`;
    ids.add(id);
    pages.push({
      id,
      title,
      icon: RULES[chosen[0]!.rank]!.icon,
      columns: 12,
      rows: 'auto',
      widgets: chosen.map(({ entity, rank }) => ({
        type: RULES[rank]!.widget,
        entity: `${base}/${entity.key}`,
        ...(RULES[rank]!.titled ? { title: entity.name } : {}),
      })),
    });
  }
  return pages;
}

/** An empty page, for a dashboard with nothing on it yet. */
export const blankPage = (): Raw => ({
  id: 'main',
  title: 'Main',
  icon: 'home',
  columns: 12,
  rows: 4,
  widgets: [],
});
