import { describe, expect, it } from 'vitest';
import {
  decodeXml,
  inputIdOf,
  keysFor,
  parseActiveApp,
  parseApps,
  parseDeviceInfo,
  powerStateOf,
  rokuKeyFor,
} from './ecp.ts';

// Shaped like the examples in Roku's ECP documentation.
const DEVICE_INFO = `<?xml version="1.0" encoding="UTF-8" ?>
<device-info>
	<udn>015e5108-9000-1046-8035-b0a737964dfb</udn>
	<model-name>65R635</model-name>
	<user-device-name>Kids &amp; Youth TV</user-device-name>
	<is-tv>true</is-tv>
	<supports-find-remote>false</supports-find-remote>
	<power-mode>DisplayOff</power-mode>
	<voice-search-enabled/>
</device-info>`;

describe('ECP parsing', () => {
  it('reads device-info fields, decoding entities and skipping empty elements', () => {
    const info = parseDeviceInfo(DEVICE_INFO);
    expect(info['user-device-name']).toBe('Kids & Youth TV');
    expect(info['power-mode']).toBe('DisplayOff');
    expect(info['voice-search-enabled']).toBeUndefined();
    expect(() => parseDeviceInfo('<html></html>')).toThrow();
  });

  it('reads the app list, including inputs and attributes in any order', () => {
    const apps = parseApps(`<apps>
      <app id="tvinput.hdmi1" type="tvin" version="1.0.0">Stage &lt;left&gt;</app>
      <app id="837" subtype="ndka" type="appl" version="2.21.81">YouTube</app>
    </apps>`);
    expect(apps).toEqual([
      { id: 'tvinput.hdmi1', type: 'tvin', name: 'Stage <left>' },
      { id: '837', type: 'appl', name: 'YouTube' },
    ]);
    expect(parseApps('<apps/>')).toEqual([]);
  });

  it('reads the active app, with the home screen as null and screensavers ignored', () => {
    expect(
      parseActiveApp(
        '<active-app><app>Roku</app><screensaver id="5" type="ssvr" version="1">Aquarium</screensaver></active-app>',
      ),
    ).toBeNull();
    // A real TV with Roku OS 16.0.4.
    expect(
      parseActiveApp(
        '<active-app><app id="562859" type="home" version="1.0.0">Roku Dynamic Menu</app></active-app>',
      ),
    ).toBeNull();
    expect(
      parseActiveApp(
        '<active-app><app id="12" type="appl" version="4.1">Netflix</app></active-app>',
      ),
    ).toEqual({ id: '12', type: 'appl', name: 'Netflix' });
  });

  it('maps power modes to shared power states', () => {
    expect(powerStateOf('PowerOn')).toBe('on');
    expect(powerStateOf('DisplayOff')).toBe('off');
    expect(powerStateOf('Ready')).toBe('off');
    expect(powerStateOf('Mystery')).toBe('unknown');
    expect(powerStateOf(undefined)).toBe('unknown');
  });

  it('gives inputs the shared input ids', () => {
    const input = (id: string) => inputIdOf({ id, type: 'tvin' });
    expect(input('tvinput.hdmi3')).toBe('hdmi3');
    expect(input('tvinput.cvbs')).toBe('av1');
    expect(input('tvinput.dtv')).toBe('tuner');
    expect(inputIdOf({ id: '12', type: 'appl' })).toBeUndefined();
  });

  it('decodes numeric character references', () => {
    expect(decodeXml('Caf&#233; &#x2013; TV &bogus;')).toBe('Café – TV &bogus;');
  });

  it('offers TV-only keys only on TVs, and find-remote where supported', () => {
    const tv = keysFor({ 'is-tv': 'true', 'supports-find-remote': 'true' });
    expect(tv).toEqual(expect.arrayContaining(['power-on', 'mute', 'channel-up', 'find-remote']));
    const player = keysFor({ 'is-tv': 'false' });
    expect(player).toContain('home');
    expect(player).not.toContain('power');
    expect(player).not.toContain('find-remote');
    expect(rokuKeyFor('fast-forward')).toBe('Fwd');
    expect(rokuKeyFor('find-remote')).toBe('FindRemote');
    expect(rokuKeyFor('toString')).toBeUndefined();
  });
});
