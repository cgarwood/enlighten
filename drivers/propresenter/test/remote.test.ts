/**
 * Remote control beyond the basics: slides in the arrangement in effect, the playlist,
 * browsing, thumbnails, messages, props, the stage and capture. Against the fake, so this
 * proves the driver follows what was measured on ProPresenter 22 and the API document.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DriverInstance, SequenceState } from '@enlighten/core';
import { eventually, recordingContext } from '@enlighten/driver-kit/testing';
import { createProPresenterDriver } from '../src/index.ts';
import { FakeProPresenter } from './fake-propresenter.ts';
import { command } from './helpers.ts';

describe('ProPresenter remote control', () => {
  let pp: FakeProPresenter;
  let driver: DriverInstance;
  let record: ReturnType<typeof recordingContext>['record'];

  const connect = async () => {
    const { ctx, record: r } = recordingContext();
    record = r;
    driver = createProPresenterDriver({ requestTimeoutMs: 1_000 }).create(ctx);
    await driver.init({ host: '127.0.0.1', port: await pp.listen() }, {});
  };
  const sequence = (key: string) => record.state.get(`${key}/sequence`) as SequenceState;
  const run = (c: Parameters<typeof command>[0]) => driver.handleCommand(command(c));
  const lastRequest = () => pp.requests.at(-1);

  beforeEach(() => {
    pp = new FakeProPresenter();
  });

  afterEach(async () => {
    await driver?.destroy();
    await pp.close();
  });

  describe('slides', () => {
    it("lists the slides in the playlist item's arrangement, with groups and thumbnails", async () => {
      await connect();
      const slides = sequence('slides');
      expect(slides).toMatchObject({ index: 0, count: 4, title: 'Amazing Grace' });
      // "Long": Verse 1 (2 slides), Chorus, Chorus.
      expect(slides.items?.map((s) => [s.group, s.label])).toEqual([
        ['Verse 1', 'Amazing grace'],
        ['Verse 1', 'That saved a wretch'],
        ['Chorus', 'My chains are gone'],
        ['Chorus', 'My chains are gone'],
      ]);
      expect(slides.items?.[0]).toMatchObject({
        id: 'P1:0',
        color: '#0077cc',
        text: 'Amazing grace\nhow sweet the sound',
      });
      // Counted in the playlist item's arrangement, like the playlist cue trigger.
      expect(slides.items?.[3]?.image).toMatch(/^playlist\/PL-1\/1\/3\/[0-9a-f]+$/);
    });

    it('uses the library default arrangement when no playlist governs', async () => {
      pp.data.set('playlist/active', {
        presentation: { playlist: null, item: null, playlist_item: null },
        announcements: { playlist: null, item: null, playlist_item: null },
      });
      await connect();
      // "Short": Chorus, Verse 1.
      expect(sequence('slides').items?.map((s) => s.group)).toEqual([
        'Chorus',
        'Verse 1',
        'Verse 1',
      ]);
      expect(sequence('slides').items?.[1]?.image).toMatch(/^presentation\/P1\/1\/[0-9a-f]+$/);

      await run({ entity: 'slides', capability: 'sequence', action: 'go', params: { index: 2 } });
      expect(lastRequest()).toMatchObject({ method: 'GET', path: '/v1/presentation/P1/2/trigger' });
    });

    it('goes to a slide through the playlist, keeping its arrangement', async () => {
      await connect();
      await run({
        entity: 'slides',
        capability: 'sequence',
        action: 'go',
        params: { index: 3, id: 'P1:3' },
      });
      expect(lastRequest()).toMatchObject({ path: '/v1/playlist/PL-1/1/3/trigger' });

      await run({ entity: 'slides', capability: 'sequence', action: 'next' });
      expect(lastRequest()).toMatchObject({ path: '/v1/trigger/next' });
    });

    it('refuses a slide the panel saw before the presentation changed', async () => {
      await connect();
      await expect(
        run({
          entity: 'slides',
          capability: 'sequence',
          action: 'go',
          params: { index: 1, id: 'OTHER:1' },
        }),
      ).rejects.toMatchObject({ code: 'invalid_params' });
      await expect(
        run({ entity: 'slides', capability: 'sequence', action: 'go', params: { index: 9 } }),
      ).rejects.toMatchObject({ code: 'invalid_params' });
    });

    it('follows the live slide, and reads a new presentation when one goes live', async () => {
      await connect();
      pp.push('presentation/slide_index', {
        presentation_index: {
          index: 3,
          presentation_id: { uuid: 'P1', name: 'Amazing Grace', index: 0 },
        },
      });
      await eventually(() => expect(sequence('slides').index).toBe(3));
      expect(record.state.get('presentation/status')).toEqual({
        value: 'Amazing Grace · slide 4 of 4',
        severity: 'ok',
      });

      pp.data.set('presentation/P2', {
        presentation: {
          id: { uuid: 'P2', name: 'Doxology', index: 0 },
          groups: [{ uuid: 'G', name: '', slides: [{ enabled: false, text: '', label: 'Title' }] }],
          arrangements: [],
        },
      });
      pp.push('presentation/slide_index', {
        presentation_index: {
          index: 0,
          presentation_id: { uuid: 'P2', name: 'Doxology', index: 0 },
        },
      });
      await eventually(() => expect(sequence('slides').title).toBe('Doxology'));
      expect(sequence('slides').items).toEqual([
        expect.objectContaining({ id: 'P2:0', label: 'Title', enabled: false }),
      ]);
    });
  });

  describe('playlist', () => {
    it('lists the active playlist with headers, the live item marked', async () => {
      await connect();
      expect(sequence('playlist')).toEqual({
        index: 1,
        count: 3,
        title: 'Sunday',
        items: [
          { id: 'ITEM-HEAD', label: 'Worship', header: true, color: '#ff0000' },
          {
            id: 'ITEM-SONG',
            label: 'Amazing Grace',
            group: 'Worship',
            color: '#ff0000',
            text: 'Long',
          },
          { id: 'ITEM-VIDEO', label: 'Countdown video', group: 'Worship', color: '#ff0000' },
        ],
      });
    });

    it('triggers items by index, refusing headers and stale lists', async () => {
      await connect();
      await run({
        entity: 'playlist',
        capability: 'sequence',
        action: 'go',
        params: { index: 2, id: 'ITEM-VIDEO' },
      });
      expect(lastRequest()).toMatchObject({ path: '/v1/playlist/PL-1/2/trigger' });
      await expect(
        run({ entity: 'playlist', capability: 'sequence', action: 'go', params: { index: 0 } }),
      ).rejects.toMatchObject({ code: 'invalid_params' });
      await expect(
        run({
          entity: 'playlist',
          capability: 'sequence',
          action: 'go',
          params: { index: 1, id: 'ITEM-VIDEO' },
        }),
      ).rejects.toMatchObject({ code: 'invalid_params' });
      await run({ entity: 'playlist', capability: 'sequence', action: 'previous' });
      expect(lastRequest()).toMatchObject({ path: '/v1/playlist/PL-1/previous/trigger' });
    });

    it('shows the focused playlist, nothing live, when none is active', async () => {
      pp.data.set('playlist/active', {
        presentation: { playlist: null, item: null, playlist_item: null },
        announcements: { playlist: null, item: null, playlist_item: null },
      });
      await connect();
      expect(sequence('playlist')).toMatchObject({ index: null, title: 'Sunday', count: 3 });
    });
  });

  describe('browsing', () => {
    it('walks the library down to slides, and fires them', async () => {
      await connect();
      const top = await driver.handleBrowse!({ entity: 'library', path: null });
      expect(top).toEqual({
        path: null,
        title: 'Library',
        items: [{ path: 'lib:LIB-1', label: 'Songs', folder: true }],
      });
      const songs = await driver.handleBrowse!({ entity: 'library', path: 'lib:LIB-1' });
      expect(songs).toMatchObject({
        title: 'Songs',
        parent: null,
        items: [
          { path: 'pres:LIB-1:P1', label: 'Amazing Grace', folder: true, fire: true, active: true },
        ],
      });
      const slides = await driver.handleBrowse!({ entity: 'library', path: 'pres:LIB-1:P1' });
      // Library default ("Short"): Chorus first.
      expect(slides.items.map((i) => [i.path, i.group])).toEqual([
        ['slide:LIB-1:P1:0', 'Chorus'],
        ['slide:LIB-1:P1:1', 'Verse 1'],
        ['slide:LIB-1:P1:2', 'Verse 1'],
      ]);
      expect(slides.parent).toBe('lib:LIB-1');

      await run({
        entity: 'library',
        capability: 'browse',
        action: 'fire',
        params: { path: 'slide:LIB-1:P1:2' },
      });
      expect(lastRequest()).toMatchObject({ path: '/v1/library/LIB-1/P1/2/trigger' });
      await run({
        entity: 'library',
        capability: 'browse',
        action: 'fire',
        params: { path: 'pres:LIB-1:P1' },
      });
      expect(lastRequest()).toMatchObject({ path: '/v1/library/LIB-1/P1/trigger' });
    });

    it('walks playlist folders to items and slides, checking the item before firing', async () => {
      await connect();
      const top = await driver.handleBrowse!({ entity: 'playlists', path: null });
      expect(top.items).toEqual([{ path: 'folder:FOLDER-1', label: '2026', folder: true }]);
      const folder = await driver.handleBrowse!({ entity: 'playlists', path: 'folder:FOLDER-1' });
      expect(folder).toMatchObject({ parent: null, items: [{ path: 'pl:PL-1', label: 'Sunday' }] });
      const items = await driver.handleBrowse!({ entity: 'playlists', path: 'pl:PL-1' });
      expect(items.parent).toBe('folder:FOLDER-1');
      expect(items.items).toEqual([
        { path: 'header:PL-1:0', label: 'Worship', header: true, color: '#ff0000' },
        {
          path: 'item:PL-1:1:ITEM-SONG',
          label: 'Amazing Grace',
          detail: 'Long',
          group: 'Worship',
          color: '#ff0000',
          folder: true,
          fire: true,
          active: true,
        },
        {
          path: 'item:PL-1:2:ITEM-VIDEO',
          label: 'Countdown video',
          group: 'Worship',
          color: '#ff0000',
          fire: true,
        },
      ]);
      const cues = await driver.handleBrowse!({
        entity: 'playlists',
        path: 'item:PL-1:1:ITEM-SONG',
      });
      expect(cues.items).toHaveLength(4); // the item's arrangement, "Long"
      expect(cues.items[3]).toMatchObject({ path: 'cue:PL-1:1:ITEM-SONG:3' });

      await run({
        entity: 'playlists',
        capability: 'browse',
        action: 'fire',
        params: { path: 'cue:PL-1:1:ITEM-SONG:3' },
      });
      expect(lastRequest()).toMatchObject({ path: '/v1/playlist/PL-1/1/3/trigger' });
      // The playlist was edited: index 1 is no longer that item.
      await expect(
        run({
          entity: 'playlists',
          capability: 'browse',
          action: 'fire',
          params: { path: 'item:PL-1:1:ITEM-VIDEO' },
        }),
      ).rejects.toMatchObject({ code: 'not_found' });
    });

    it('lists media and audio playlists and fires their items', async () => {
      await connect();
      const media = await driver.handleBrowse!({ entity: 'media-library', path: 'pl:MPL-1' });
      expect(media.items).toEqual([
        {
          path: 'media:MPL-1:MEDIA-1',
          label: 'Clouds',
          media: 'video',
          durationMs: 30_000,
          image: 'media/MEDIA-1',
          fire: true,
        },
        // A still has no length: ProPresenter gives 0.
        {
          path: 'media:MPL-1:MEDIA-2',
          label: 'Welcome',
          media: 'image',
          image: 'media/MEDIA-2',
          fire: true,
        },
      ]);
      const audio = await driver.handleBrowse!({ entity: 'audio-library', path: 'pl:APL-1' });
      expect(audio).toMatchObject({ kind: 'Audio playlist', detail: '1 file · 3 min', fire: true });
      // The fake's audio layer is playing "Hymn", so it is marked.
      expect(audio.items).toEqual([
        {
          path: 'media:APL-1:SONG-1',
          label: 'Hymn',
          detail: 'Choir',
          durationMs: 200_000,
          fire: true,
          active: true,
        },
      ]);
      const found = await driver.handleBrowse!({
        entity: 'audio-library',
        path: null,
        query: 'choir',
      });
      expect(found).toMatchObject({ kind: 'Search', query: 'choir' });
      expect(found.items).toEqual([expect.objectContaining({ label: 'Hymn', group: 'Walk-in' })]);
      expect(
        (await driver.handleBrowse!({ entity: 'audio-library', path: null, query: 'nothing' }))
          .items,
      ).toEqual([]);
      // A whole audio playlist plays from its first item.
      await run({
        entity: 'audio-library',
        capability: 'browse',
        action: 'fire',
        params: { path: 'pl:APL-1' },
      });
      expect(lastRequest()).toMatchObject({ path: '/v1/audio/playlist/APL-1/SONG-1/trigger' });
      await run({
        entity: 'audio-library',
        capability: 'browse',
        action: 'fire',
        params: { path: 'media:APL-1:SONG-1' },
      });
      expect(lastRequest()).toMatchObject({ path: '/v1/audio/playlist/APL-1/SONG-1/trigger' });
      await run({
        entity: 'media-library',
        capability: 'browse',
        action: 'fire',
        params: { path: 'media:MPL-1:MEDIA-1' },
      });
      expect(lastRequest()).toMatchObject({ path: '/v1/media/playlist/MPL-1/MEDIA-1/trigger' });
    });

    it('refuses paths it did not make', async () => {
      await connect();
      for (const path of ['lib:../x', 'pres:LIB-1', 'nope:1', 'lib:a/b', 'item:PL-1:x:ITEM']) {
        await expect(driver.handleBrowse!({ entity: 'playlists', path })).rejects.toMatchObject({
          code: 'not_found',
        });
      }
      await expect(
        run({
          entity: 'library',
          capability: 'browse',
          action: 'fire',
          params: { path: 'lib:LIB-1' },
        }),
      ).rejects.toMatchObject({ code: 'invalid_params' });
    });
  });

  describe('thumbnails', () => {
    it('fetches the thumbnail each asset path names, and nothing else', async () => {
      await connect();
      const text = async (path: string) =>
        Buffer.from((await driver.fetchAsset!(path)).data).toString();
      await expect(text('presentation/P1/2/abc')).resolves.toBe(
        'jpeg /v1/presentation/P1/thumbnail/2',
      );
      await expect(text('playlist/PL-1/1/3/abc')).resolves.toBe(
        'jpeg /v1/playlist/PL-1/1/thumbnail/3',
      );
      await expect(text('media/MEDIA-1')).resolves.toBe('jpeg /v1/media/MEDIA-1/thumbnail');
      expect(lastRequest()?.path).toBe('/v1/media/MEDIA-1/thumbnail');
      for (const path of ['presentation/P1/x/abc', 'version', 'playlist/PL-1/1/3', 'other/1']) {
        await expect(driver.fetchAsset!(path)).rejects.toMatchObject({ code: 'not_found' });
      }
    });
  });

  describe('macro and clear group colours and icons', () => {
    it("gives the entities ProPresenter's colour and an icon to fetch", async () => {
      await connect();
      const macro = record.entities.find((e) => e.key === 'macro-macro-1');
      expect(macro?.color).toBe('#ff8000');
      expect(macro?.image).toMatch(/^macro\/MACRO-1\/[0-9a-f]+$/);
      const group = record.entities.find((e) => e.key === 'clear-group-group-1');
      expect(group?.color).toBeUndefined();
      expect(group?.image).toMatch(/^clear-group\/GROUP-1\/[0-9a-f]+$/);

      const icon = await driver.fetchAsset!(macro!.image!);
      expect(icon.contentType).toBe('image/svg+xml');
      expect(Buffer.from(icon.data).toString()).toBe('svg /v1/macro/MACRO-1/icon');
      expect(lastRequest()?.path).toBe('/v1/macro/MACRO-1/icon');
      await driver.fetchAsset!(group!.image!);
      expect(lastRequest()?.path).toBe('/v1/clear/group/GROUP-1/icon');
    });

    it('gives an icon a new path when another is picked in ProPresenter', async () => {
      const { ctx, record: r } = recordingContext();
      record = r;
      driver = createProPresenterDriver({ requestTimeoutMs: 1_000, listRefreshMs: 50 }).create(ctx);
      await driver.init({ host: '127.0.0.1', port: await pp.listen() }, {});
      const macro = () => record.entities.find((e) => e.key === 'macro-macro-1');
      const before = macro()?.image;
      pp.data.set('macros', [
        { id: { uuid: 'MACRO-1', name: 'Pre-service', index: 0 }, color: {}, image_type: 'Star' },
      ]);
      await eventually(() => expect(macro()?.image).not.toBe(before));
      expect(macro()?.color).toBeUndefined();
    });
  });

  describe('messages, props, stage and capture', () => {
    it('reports them', async () => {
      await connect();
      expect(record.state.get('message-msg-1/message')).toEqual({
        visible: false,
        text: 'Parent of {Child}, please come to the nursery',
        fields: [{ name: 'Child', value: '' }],
      });
      expect(record.state.get('prop-prop-1/switch')).toEqual({ on: false });
      expect(record.state.get('stage-message/text')).toEqual({ value: '' });
      expect(record.state.get('stage-screen-stage-1/source-select')).toEqual({
        selected: 'LAYOUT-1',
        options: [
          { id: 'LAYOUT-1', label: 'Lyrics' },
          { id: 'LAYOUT-2', label: 'Clock' },
        ],
      });
      expect(record.state.get('capture/switch')).toEqual({ on: false });
      expect(record.state.get('capture/status')).toEqual({
        value: 'Not recording',
        severity: 'ok',
      });

      pp.push('capture/status', { status: 'active', capture_time: '0:12', status_text: '' });
      pp.push('stage/message', 'Wrap up');
      await eventually(() =>
        expect(record.state.get('capture/status')).toEqual({
          value: 'Recording 0:12',
          severity: 'ok',
        }),
      );
      await eventually(() =>
        expect(record.state.get('stage-message/text')).toEqual({ value: 'Wrap up' }),
      );
    });

    it('sends them as the documented requests', async () => {
      await connect();
      await run({
        entity: 'message-msg-1',
        capability: 'message',
        action: 'show',
        params: { fields: { Child: 'A12' } },
      });
      expect(lastRequest()).toEqual({
        method: 'POST',
        path: '/v1/message/MSG-1/trigger',
        body: [
          { name: 'Child', text: { text: 'A12' } },
          {
            name: 'Countdown',
            timer: {
              configuration: { id: { uuid: 'AAAA-1', name: 'Countdown', index: 0 } },
              format: {},
            },
          },
        ],
      });
      await expect(
        run({
          entity: 'message-msg-1',
          capability: 'message',
          action: 'show',
          params: { fields: { Nope: 'x' } },
        }),
      ).rejects.toMatchObject({ code: 'invalid_params' });
      await run({ entity: 'message-msg-1', capability: 'message', action: 'hide' });
      expect(lastRequest()).toMatchObject({ method: 'GET', path: '/v1/message/MSG-1/clear' });

      await run({
        entity: 'prop-prop-1',
        capability: 'switch',
        action: 'set',
        params: { on: true },
      });
      expect(pp.requests.some((r) => r.path === '/v1/prop/PROP-1/trigger')).toBe(true);
      expect(lastRequest()).toMatchObject({ path: '/v1/props' }); // re-read afterwards

      await run({
        entity: 'stage-message',
        capability: 'text',
        action: 'set',
        params: { value: 'Wrap up' },
      });
      expect(lastRequest()).toEqual({ method: 'PUT', path: '/v1/stage/message', body: 'Wrap up' });
      await run({
        entity: 'stage-message',
        capability: 'text',
        action: 'set',
        params: { value: ' ' },
      });
      expect(lastRequest()).toMatchObject({ method: 'DELETE', path: '/v1/stage/message' });

      await run({
        entity: 'stage-screen-stage-1',
        capability: 'source-select',
        action: 'select',
        params: { option: 'LAYOUT-2' },
      });
      expect(lastRequest()).toMatchObject({ path: '/v1/stage/screen/STAGE-1/layout/LAYOUT-2' });

      await run({ entity: 'capture', capability: 'switch', action: 'toggle' });
      expect(lastRequest()).toMatchObject({ path: '/v1/capture/start' });
    });

    it('declares a message added in ProPresenter', async () => {
      await connect();
      const calls = record.entityCalls;
      pp.push('messages', [
        ...(pp.data.get('messages') as unknown[]),
        {
          id: { uuid: 'MSG-2', name: 'Car lights', index: 1 },
          message: 'Your lights are on',
          tokens: [],
          is_active: true,
        },
      ]);
      await eventually(() => expect(record.entityCalls).toBe(calls + 1));
      expect(record.entities.some((e) => e.key === 'message-msg-2')).toBe(true);
      expect(record.state.get('message-msg-2/message')).toMatchObject({
        visible: true,
        fields: [],
      });
    });
  });
});
