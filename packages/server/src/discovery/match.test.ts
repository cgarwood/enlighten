import { describe, expect, it } from 'vitest';
import { validateConfig, type DriverManifest } from '@enlighten/core';
import { builtInDrivers } from '../drivers/registry.ts';
import { fill, fits, hostOf, lookForAll, matchDriver } from './match.ts';
import type { Sighting } from './sighting.ts';

const manifests = builtInDrivers()
  .list()
  .map((d) => d.manifest);

const sighting = (part: Partial<Sighting>): Sighting => ({
  key: 'x',
  source: 'mdns',
  service: 'http.tcp',
  name: 'Thing',
  host: 'thing.local',
  port: 80,
  addresses: ['192.0.2.9'],
  txt: {},
  ...part,
});
const matches = (part: Partial<Sighting>) =>
  manifests.flatMap((m) => matchDriver(m, sighting(part)) ?? []);

describe('the drivers’ rules', () => {
  it.each<[string, Partial<Sighting>, object]>([
    [
      'blackmagic-atem',
      {
        service: 'blackmagic.tcp',
        port: 9910,
        txt: { class: 'AtemSwitcher', 'unique id': '7C2E' },
      },
      { id: '7c2e', name: 'Thing', config: { host: '192.0.2.9' } },
    ],
    [
      'blackmagic-videohub',
      { service: 'blackmagic.tcp', port: 9990, txt: { class: 'Videohub' } },
      { config: { host: '192.0.2.9' } },
    ],
    [
      'shelly',
      { service: 'shelly.tcp', name: 'ShellyPlus1PM-a8032ab12345' },
      { id: 'shellyplus1pm-a8032ab12345', config: { host: '192.0.2.9', port: 80 } },
    ],
    ['shelly', { name: 'shelly1-B929CC' }, { id: 'shelly1-b929cc' }],
    [
      'home-assistant',
      {
        service: 'home-assistant.tcp',
        port: 8123,
        txt: { uuid: 'ab', location_name: 'Church', internal_url: 'https://ha.example.org' },
      },
      { id: 'ab', name: 'Church', config: { url: 'https://ha.example.org' } },
    ],
    [
      'home-assistant',
      { service: 'home-assistant.tcp', port: 8123, txt: { uuid: 'ab', internal_url: '' } },
      { name: 'Thing', config: { url: 'http://192.0.2.9:8123' } },
    ],
    [
      'bitfocus-companion',
      { service: 'comp-sat-tcp.tcp', port: 16622, txt: { id: 'M1' } },
      { id: 'm1', config: { host: '192.0.2.9', satellitePort: 16622 } },
    ],
    [
      'renewedvision-propresenter',
      { service: 'pro7proremote.tcp', port: 50001 },
      { config: { host: '192.0.2.9', port: 50001 } },
    ],
    [
      'roku',
      { source: 'ssdp', service: 'roku:ecp', port: 8060, name: '', txt: { usn: 'uuid:P0' } },
      { id: 'uuid:p0', name: 'Roku TV', config: { host: '192.0.2.9', port: 8060 } },
    ],
  ])('%s', (driverId, seen, expected) => {
    const found = matches(seen);
    expect(found).toEqual([expect.objectContaining({ driverId, ...expected })]);
    // What it fills in is something the settings form takes.
    const { configFields } = manifests.find((m) => m.id === driverId)!;
    const fields = configFields.filter((f) => f.id in found[0]!.config);
    expect(fields).toHaveLength(Object.keys(found[0]!.config).length);
    expect(validateConfig(fields, found[0]!.config)).toMatchObject({ ok: true });
  });

  it('leave other things alone', () => {
    expect(matches({ name: 'Printer' })).toEqual([]);
    expect(matches({ service: 'blackmagic.tcp', txt: { class: 'HyperDeck' } })).toEqual([]);
    expect(matches({ service: 'blackmagic.tcp' })).toEqual([]);
    expect(matches({ service: 'roku:ecp' })).toEqual([]);
  });

  it('say what to look for', () => {
    const { mdns, ssdp } = lookForAll(manifests);
    expect(mdns).toContain('blackmagic.tcp');
    expect(new Set(mdns).size).toBe(mdns.length);
    expect(ssdp).toEqual(['roku:ecp']);
  });
});

describe('matching', () => {
  it('fits patterns', () => {
    expect(fits('shelly*', 'Shelly1-AB')).toBe(true);
    expect(fits('*a*b', 'xxaxxb')).toBe(true);
    expect(fits('ab*b', 'ab')).toBe(false);
    expect(fits('a.c', 'abc')).toBe(false);
    expect(fits('', '')).toBe(true);
  });

  it('fills in templates, and gives up on what was not announced', () => {
    const seen = sighting({ txt: { a: '1' } });
    expect(fill('{TXT.b}', seen)).toBeUndefined();
    expect(fill(['{txt.b}', '{address}:{port}/{txt.A}'], seen)).toBe('192.0.2.9:80/1');
    const manifest: DriverManifest = {
      id: 'x',
      name: 'X',
      version: '1',
      configFields: [],
      discovery: [
        { mdns: { type: 'http', port: 81 }, config: {} },
        { mdns: { type: 'http' }, config: { host: '{txt.b}' } },
        { mdns: { type: 'http' }, config: { host: '{host}' } },
      ],
    };
    expect(matchDriver(manifest, seen)?.config).toEqual({ host: 'thing.local' });
  });

  it('finds the host in an address', () => {
    expect(hostOf('192.0.2.9')).toBe('192.0.2.9');
    expect(hostOf('192.0.2.9:9910')).toBe('192.0.2.9');
    expect(hostOf('http://Home.local:8123/x')).toBe('home.local');
    expect(hostOf('atem.local.')).toBe('atem.local');
    expect(hostOf('http://')).toBe('');
  });
});
