import { describe, expect, it } from 'vitest';
import { starterPages, type StarterEntity } from './starter.ts';

const entity = (key: string, capabilities: string[], device = 'desk'): StarterEntity => ({
  key,
  name: `The ${key}`,
  device,
  deviceLabel: device === 'desk' ? 'Sound desk' : device,
  capabilities,
});

describe('starterPages', () => {
  it('makes a page for each device, with the widget that suits each entity', () => {
    const pages = starterPages([
      entity('ip-1', ['level', 'mute', 'meter']),
      entity('scenes', ['source-select']),
      entity('ip-2', ['level', 'mute', 'meter']),
      entity('lamp', ['level', 'power'], 'Lights'),
    ]);
    expect(pages.map(({ id, title, icon }) => ({ id, title, icon }))).toEqual([
      { id: 'sound-desk', title: 'Sound desk', icon: 'audio' },
      { id: 'lights', title: 'Lights', icon: 'light' },
    ]);
    expect(pages[0]!.widgets).toEqual([
      { type: 'channel-strip', entity: 'sound-desk/ip-1' },
      { type: 'channel-strip', entity: 'sound-desk/ip-2' },
      { type: 'source-picker', entity: 'sound-desk/scenes', title: 'The scenes' },
    ]);
  });

  it('leaves out what has no widget, and devices with nothing else', () => {
    expect(starterPages([entity('raw', ['midi'])])).toEqual([]);
  });

  it('keeps a page to a sensible length', () => {
    const many = Array.from({ length: 128 }, (_, i) => entity(`ip-${i}`, ['level', 'mute']));
    expect(starterPages(many)[0]!.widgets).toHaveLength(12);
  });
});
