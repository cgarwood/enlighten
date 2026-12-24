/** The Spotify driver against a fake Spotify (see fake-spotify.ts for what it can't prove). */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DriverError,
  type BrowseResult,
  type DriverInstance,
  type LocalCommand,
} from '@enlighten/core';
import { recordingContext, until, type DriverRecord } from '@enlighten/driver-kit/testing';
import { createSpotifyDriver } from '../src/index.ts';
import { CLIENT_ID, FakeSpotify, IMAGE_ID } from './fake-spotify.ts';

const command = (entity: string, capability: string, action: string, params = {}) =>
  ({ entity, capability, action, params }) as LocalCommand;

const REDIRECT = 'http://127.0.0.1:3000/api/sign-in/callback';

describe('Spotify driver', () => {
  let spotify: FakeSpotify;
  let driver: DriverInstance | undefined;
  let record: DriverRecord;

  const start = async (
    secrets: Record<string, string> = { refreshToken: spotify.issueRefreshToken() },
    config: Record<string, unknown> = {},
  ) => {
    const recording = recordingContext();
    record = recording.record;
    driver = createSpotifyDriver(recording.ctx, {
      timings: {
        requestTimeoutMs: 500,
        activePollMs: 40,
        idlePollMs: 60,
        confirmPollMs: 10,
        devicesPollMs: 50,
      },
      endpoints: {
        accountsUrl: spotify.accountsUrl,
        apiUrl: spotify.apiUrl,
        imageOrigin: spotify.imageOrigin,
      },
    });
    await driver.init({ clientId: CLIENT_ID, ...config }, secrets);
    return record;
  };
  const state = (key: string, capability: string) => record.state.get(`${key}/${capability}`);
  const send = (cmd: LocalCommand) => driver!.handleCommand(cmd);

  beforeEach(async () => {
    spotify = new FakeSpotify();
    await spotify.start();
  });

  afterEach(async () => {
    await driver?.destroy();
    driver = undefined;
    await spotify.stop();
  });

  it('has the simulator music profile’s keys, plus the output', async () => {
    await start();
    expect(record.entities.map((e) => e.key)).toEqual(['spotify', 'spotify-output']);
    expect(Object.keys(record.entities[0]!.capabilities)).toEqual([
      'transport',
      'now-playing',
      'clock',
      'source-select',
      'level',
      'browse',
    ]);
  });

  it('signs in with PKCE and saves the refresh token', async () => {
    await start({});
    await until(() => record.statuses.some((s) => s.startsWith('authentication_failure')));
    expect(state('spotify', 'transport')).toMatchObject({ state: 'stopped' });

    const { url } = await driver!.beginSignIn!({ redirectUri: REDIRECT, state: 'st1' });
    const authorize = new URL(url);
    expect(authorize.pathname).toBe('/authorize');
    expect(authorize.searchParams.get('client_id')).toBe(CLIENT_ID);
    expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authorize.searchParams.get('scope')).toContain('user-modify-playback-state');
    // No client secret anywhere.
    expect(url).not.toContain('secret');

    const back = spotify.authorize(url);
    await driver!.finishSignIn!({ url: back, state: 'st1', redirectUri: REDIRECT });
    expect(record.saved.at(-1)?.secrets.refreshToken).toMatch(/^r-/);
    expect(spotify.refreshTokens.has(record.saved.at(-1)!.secrets.refreshToken!)).toBe(true);
    await until(() => record.statuses.at(-1) === 'ok');
    expect(state('spotify', 'source-select')).toMatchObject({
      options: [
        { id: 'pl1walkin', label: 'Walk-in mix' },
        { id: 'pl2prayer', label: 'Instrumental prayer' },
      ],
    });
  });

  it('refuses a redirect from another sign-in, and one where access was denied', async () => {
    await start({});
    const { url } = await driver!.beginSignIn!({ redirectUri: REDIRECT, state: 'st1' });
    const back = new URL(spotify.authorize(url));
    back.searchParams.set('state', 'other');
    await expect(
      driver!.finishSignIn!({ url: back.toString(), state: 'st1', redirectUri: REDIRECT }),
    ).rejects.toThrow(/another sign-in/);
    await expect(
      driver!.finishSignIn!({
        url: `${REDIRECT}?error=access_denied&state=st1`,
        state: 'st1',
        redirectUri: REDIRECT,
      }),
    ).rejects.toThrow(/not allowed/);
    expect(record.saved).toEqual([]);
  });

  it('refreshes the access token before it expires and saves the rotated refresh token', async () => {
    spotify.expiresIn = 30; // inside the minute the driver refreshes early
    const first = spotify.issueRefreshToken();
    await start({ refreshToken: first });
    // Every request refreshes at this expiry, so wait for a moment when the latest saved token
    // is the one Spotify holds (no refresh in flight).
    await until(
      () =>
        record.saved.length >= 2 &&
        spotify.refreshTokens.has(record.saved.at(-1)!.secrets.refreshToken as string),
    );
    const saved = record.saved.map((s) => s.secrets.refreshToken);
    expect(saved[0]).not.toBe(first);
    expect(new Set(saved).size).toBe(saved.length);
    expect(spotify.refreshTokens.has(first)).toBe(false);
    expect(record.statuses.some((s) => s.startsWith('authentication_failure'))).toBe(false);
  });

  it('shows signed out when Spotify revokes the sign-in', async () => {
    await start({ refreshToken: 'r-revoked' });
    await until(() =>
      record.statuses.some((s) => s.startsWith('authentication_failure: Spotify no longer')),
    );
    await expect(send(command('spotify', 'transport', 'play'))).rejects.toThrow(/Not signed in/);
  });

  it('reports playback: track, artwork, playhead, shuffle, repeat, volume and device', async () => {
    spotify.playFrom('pl1walkin', 1);
    spotify.player.progressMs = 30_000;
    spotify.player.repeat = 'context';
    await start();
    await until(() => (state('spotify', 'transport') as { state: string })?.state === 'playing');
    expect(state('spotify', 'transport')).toEqual({
      state: 'playing',
      shuffle: false,
      repeat: 'all',
    });
    expect(state('spotify', 'now-playing')).toEqual({
      title: 'Open Road',
      artist: 'Clearwater',
      album: 'Open Road (album)',
      image: `img/0/image/${IMAGE_ID}`,
    });
    expect(state('spotify', 'clock')).toMatchObject({
      kind: 'playhead',
      ms: 30_000,
      rate: 1,
      durationMs: 248_000,
    });
    expect(state('spotify', 'level')).toEqual({ value: 0.6 });
    expect(state('spotify', 'source-select')).toMatchObject({ selected: 'pl1walkin' });
    expect(state('spotify-output', 'source-select')).toEqual({
      selected: 'dev1booth',
      options: [
        { id: 'dev1booth', label: 'Booth PC' },
        { id: 'dev2lobby', label: 'Lobby speaker' },
      ],
    });

    const art = await driver!.fetchAsset!(`img/0/image/${IMAGE_ID}`);
    expect(art.contentType).toBe('image/jpeg');
    await expect(driver!.fetchAsset!('img/9/image/x')).rejects.toThrow(DriverError);
    await expect(driver!.fetchAsset!('../etc/passwd')).rejects.toThrow(DriverError);
  });

  it('only re-sends the playhead when it drifts', async () => {
    spotify.playFrom('pl1walkin');
    await start();
    await until(() => (state('spotify', 'transport') as { state: string })?.state === 'playing');
    const clocks = () => record.updates.filter((u) => u.capability === 'clock').length;
    const before = clocks();
    // Spotify's position keeps pace with the clock: nothing to send.
    const started = Date.now();
    await new Promise((r) => setTimeout(r, 200));
    spotify.player.progressMs = Date.now() - started;
    await new Promise((r) => setTimeout(r, 100));
    expect(clocks()).toBe(before);
    // A seek elsewhere moves it.
    spotify.player.progressMs = 120_000;
    await until(() => (state('spotify', 'clock') as { ms: number }).ms === 120_000);
  });

  it('carries out transport, volume and output commands', async () => {
    spotify.playFrom('pl1walkin');
    await start();
    await until(() => (state('spotify', 'transport') as { state: string })?.state === 'playing');

    await send(command('spotify', 'transport', 'pause'));
    await until(() => (state('spotify', 'transport') as { state: string }).state === 'paused');
    await send(command('spotify', 'transport', 'next'));
    await until(() => (state('spotify', 'now-playing') as { title: string }).title === 'Open Road');
    await send(command('spotify', 'transport', 'seek', { ms: 61_000 }));
    expect(spotify.player.progressMs).toBe(61_000);
    await send(command('spotify', 'transport', 'shuffle', { on: true }));
    await send(command('spotify', 'transport', 'repeat', { mode: 'one' }));
    await until(() => {
      const t = state('spotify', 'transport') as { shuffle: boolean; repeat: string };
      return t.shuffle && t.repeat === 'one';
    });
    expect(spotify.player.repeat).toBe('track');
    await send(command('spotify', 'level', 'set', { value: 0.25 }));
    await until(() => (state('spotify', 'level') as { value: number }).value === 0.25);
    await send(command('spotify-output', 'source-select', 'select', { option: 'dev2lobby' }));
    await until(
      () =>
        (state('spotify-output', 'source-select') as { selected: string }).selected === 'dev2lobby',
    );
    await send(command('spotify', 'source-select', 'select', { option: 'pl2prayer' }));
    await until(
      () => (state('spotify', 'now-playing') as { title: string }).title === 'Slow Rivers',
    );
  });

  it('explains when nothing is playing, and plays on the default device', async () => {
    await start();
    await until(() => record.statuses.at(-1) === 'ok' || spotify.requests.length > 3);
    await expect(send(command('spotify', 'transport', 'pause'))).rejects.toThrow(
      /Nothing is playing/,
    );
    await expect(send(command('spotify', 'transport', 'play'))).rejects.toThrow(
      /Nothing is playing/,
    );
    await driver!.destroy();

    await start(undefined, { defaultDevice: 'lobby SPEAKER' });
    await send(command('spotify', 'browse', 'fire', { path: 'playlist:pl1walkin' }));
    expect(spotify.player).toMatchObject({ device: 'dev2lobby', playing: true });
    expect(spotify.requests).toContain('PUT /v1/me/player/play?device_id=dev2lobby');
  });

  it('says when Premium is needed', async () => {
    spotify.playFrom('pl1walkin');
    spotify.premium = false;
    await start();
    await until(() => (state('spotify', 'transport') as { state: string })?.state === 'playing');
    await expect(send(command('spotify', 'transport', 'pause'))).rejects.toThrow(/Premium/);
  });

  it('browses playlists, a playlist’s tracks and search, and plays from them', async () => {
    spotify.playFrom('pl1walkin', 2);
    await start();
    await until(() => (state('spotify', 'transport') as { state: string })?.state === 'playing');
    const browse = (path: string | null, query?: string) =>
      driver!.handleBrowse!({ entity: 'spotify', path, ...(query ? { query } : {}) });

    const top = await browse(null);
    expect(top.search).toEqual({ placeholder: 'Songs, artists, playlists' });
    expect(top.items[0]).toMatchObject({ header: true, label: 'Your playlists' });
    expect(top.items[1]).toEqual({
      path: 'playlist:pl1walkin',
      label: 'Walk-in mix',
      detail: '3 songs',
      image: 'img/1/640/pl1walkin',
      folder: true,
      fire: true,
      active: true,
    });

    const list: BrowseResult = await browse('playlist:pl1walkin');
    expect(list).toMatchObject({
      title: 'Walk-in mix',
      kind: 'Playlist',
      detail: '3 songs · 11 min',
      fire: true,
      parent: null,
    });
    expect(list.items[2]).toEqual({
      path: 'track:pl1walkin:t3kindred',
      label: 'Kindred',
      detail: 'Hollow Pines',
      durationMs: 197_000,
      fire: true,
      active: true,
    });

    const found = await browse(null, 'rivers');
    expect(found).toMatchObject({ kind: 'Search', query: 'rivers', title: '“rivers”' });
    expect(found.items).toEqual([
      expect.objectContaining({ path: 'song:t4rivers', group: 'Songs', label: 'Slow Rivers' }),
    ]);
    const lists = await browse(null, 'walk');
    expect(lists.items.map((i) => i.path)).toContain('playlist:pl1walkin');

    await send(command('spotify', 'browse', 'fire', { path: 'track:pl1walkin:t2road' }));
    expect(spotify.player).toMatchObject({ playlist: 'pl1walkin', playing: true });
    expect(spotify.player.track?.id).toBe('t2road');
    await send(command('spotify', 'browse', 'fire', { path: 'song:t4rivers' }));
    expect(spotify.player.track?.id).toBe('t4rivers');

    await expect(browse('playlist:nope')).rejects.toMatchObject({ code: 'not_found' });
    await expect(browse('playlist:../x')).rejects.toMatchObject({ code: 'not_found' });
    await expect(
      send(command('spotify', 'browse', 'fire', { path: 'album:abc' })),
    ).rejects.toMatchObject({ code: 'invalid_params' });
  });

  it('waits as long as a 429 says, then carries on', async () => {
    spotify.playFrom('pl1walkin');
    await start();
    await until(() => (state('spotify', 'transport') as { state: string })?.state === 'playing');
    spotify.rateLimitNext = 1;
    await until(() => record.logs.some((l) => l.includes('Spotify asked to wait 1 s')));
    const at = spotify.requests.length;
    await expect(send(command('spotify', 'transport', 'pause'))).rejects.toThrow(/slow down/);
    expect(spotify.requests.length).toBe(at); // nothing sent while waiting
    await new Promise((r) => setTimeout(r, 1_100));
    await send(command('spotify', 'transport', 'pause'));
    await until(() => (state('spotify', 'transport') as { state: string }).state === 'paused');
  });

  it('shows Spotify unavailable while offline, and recovers', async () => {
    spotify.playFrom('pl1walkin');
    await start();
    await until(
      () => record.statuses.at(-1) === 'ok' || state('spotify', 'transport') !== undefined,
    );
    spotify.goOffline();
    await until(
      () => record.statuses.at(-1)?.startsWith('connection_failure: No internet') ?? false,
    );
    await expect(send(command('spotify', 'transport', 'pause'))).rejects.toThrow(/No internet/);
    spotify.offline = false;
    await until(() => record.statuses.at(-1) === 'ok');
  });
});
