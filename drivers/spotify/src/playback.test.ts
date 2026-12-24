import { describe, expect, it } from 'vitest';
import { codeChallenge } from './auth.ts';
import {
  imagePath,
  imageUrl,
  parsePlayback,
  parsePlaylist,
  parsePlaylistItems,
  pickImage,
} from './playback.ts';

describe('Spotify answers', () => {
  it('turns picture addresses on Spotify’s hosts into asset paths, and back', () => {
    expect(imagePath('https://i.scdn.co/image/ab67616d0000b273')).toBe(
      'img/0/image/ab67616d0000b273',
    );
    expect(imageUrl('img/0/image/ab67616d0000b273')).toBe(
      'https://i.scdn.co/image/ab67616d0000b273',
    );
    expect(imagePath('https://evil.example/image/x')).toBeUndefined();
    expect(imagePath('http://i.scdn.co/image/x')).toBeUndefined();
    expect(imagePath('https://i.scdn.co/image/x?y=1')).toBeUndefined();
    expect(imageUrl('img/7/x')).toBeUndefined();
    expect(imageUrl('img/0/..')).toBeUndefined();
    expect(imageUrl('other/0/x')).toBeUndefined();
  });

  it('picks the picture closest to the size wanted', () => {
    const images = [
      { url: 'https://i.scdn.co/image/big', width: 640 },
      { url: 'https://i.scdn.co/image/mid', width: 300 },
      { url: 'https://i.scdn.co/image/small', width: 64 },
    ];
    expect(pickImage(images)).toBe('img/0/image/mid');
    expect(pickImage(null)).toBeUndefined();
  });

  it('reads playback, mapping Spotify’s repeat names', () => {
    expect(parsePlayback(undefined)).toBeUndefined();
    const playback = parsePlayback({
      is_playing: true,
      progress_ms: 1200,
      shuffle_state: true,
      repeat_state: 'track',
      device: { id: 'abc123', name: 'Booth PC', type: 'Computer', volume_percent: 50 },
      context: { type: 'playlist', uri: 'spotify:playlist:37i9dQ' },
      item: { id: 't1', name: 'Song', duration_ms: 1000, artists: [{ name: 'A' }, { name: 'B' }] },
    });
    expect(playback).toMatchObject({
      playing: true,
      repeat: 'one',
      shuffle: true,
      context: { type: 'playlist', id: '37i9dQ' },
      track: { title: 'Song', artist: 'A, B' },
      device: { name: 'Booth PC', volume: 50, supportsVolume: true },
    });
  });

  it('reads playlists by the 2026 field names and the old ones', () => {
    expect(parsePlaylist({ id: 'p1', name: 'New', items: { total: 3 } })?.count).toBe(3);
    expect(parsePlaylist({ id: 'p1', name: 'Old', tracks: { total: 4 } })?.count).toBe(4);
    const items = parsePlaylistItems({
      items: [
        { item: { id: 'a', name: 'New name' } },
        { track: { id: 'b', name: 'Old name' } },
        { is_local: true, item: { id: 'c', name: 'Local file' } },
        { item: null },
      ],
    });
    expect(items.tracks.map((t) => t.title)).toEqual(['New name', 'Old name']);
  });

  it('makes the PKCE challenge RFC 7636 shows', () => {
    // RFC 7636, appendix B.
    expect(codeChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe(
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    );
  });
});
