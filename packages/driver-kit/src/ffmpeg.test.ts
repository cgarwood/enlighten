import { describe, expect, it } from 'vitest';
import { ffmpegCommand, isFfmpegRecentEnough, parseFfmpegVersion, probeFfmpeg } from './ffmpeg.ts';

describe('ffmpeg', () => {
  it('reads the version of release, distribution and git builds', () => {
    expect(parseFfmpegVersion('ffmpeg version 9.0.1-full_build-www.gyan.dev Copyright')).toEqual({
      text: '9.0.1-full_build-www.gyan.dev',
      major: 9,
      minor: 0,
    });
    expect(parseFfmpegVersion('ffmpeg version 4.4.2-0ubuntu0.22.04.1 Copyright')).toMatchObject({
      major: 4,
      minor: 4,
    });
    expect(parseFfmpegVersion('ffmpeg version n6.1.1 Copyright')).toMatchObject({
      major: 6,
      minor: 1,
    });
    expect(parseFfmpegVersion('ffmpeg version N-118000-g1234abcd')).toEqual({
      text: 'N-118000-g1234abcd',
    });
    expect(parseFfmpegVersion('not ffmpeg')).toBeUndefined();
  });

  it('wants 4.4 or newer, and takes git builds as new', () => {
    expect(isFfmpegRecentEnough({ text: '4.4.2', major: 4, minor: 4 })).toBe(true);
    expect(isFfmpegRecentEnough({ text: '4.3', major: 4, minor: 3 })).toBe(false);
    expect(isFfmpegRecentEnough({ text: '3.4', major: 3, minor: 4 })).toBe(false);
    expect(isFfmpegRecentEnough({ text: 'N-1' })).toBe(true);
  });

  it('uses ENLIGHTEN_FFMPEG, else ffmpeg on the PATH', () => {
    expect(ffmpegCommand({ ENLIGHTEN_FFMPEG: '/opt/ffmpeg/bin/ffmpeg' })).toBe(
      '/opt/ffmpeg/bin/ffmpeg',
    );
    expect(ffmpegCommand({})).toBe('ffmpeg');
  });

  it('explains a missing ffmpeg', async () => {
    const probe = await probeFfmpeg('enlighten-no-such-ffmpeg');
    expect(probe).toEqual({
      ok: false,
      command: 'enlighten-no-such-ffmpeg',
      reason: expect.stringContaining('ffmpeg was not found'),
    });
  });
});
