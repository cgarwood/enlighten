/**
 * Finding the system's ffmpeg. Enlighten never bundles one: it uses `ENLIGHTEN_FFMPEG` if set,
 * else `ffmpeg` on the PATH, and says plainly when there is none or it is too old.
 */
import { execFile } from 'node:child_process';

/** The oldest ffmpeg known to work: fragmented MP4 options and `-sources` as used here. */
export const MIN_FFMPEG_VERSION: readonly [number, number] = [4, 4];

/** The ffmpeg to run: `ENLIGHTEN_FFMPEG`, else `ffmpeg` from the PATH. */
export function ffmpegCommand(env: NodeJS.ProcessEnv = process.env): string {
  return env.ENLIGHTEN_FFMPEG?.trim() || 'ffmpeg';
}

export interface FfmpegVersion {
  /** As ffmpeg prints it, e.g. "9.0.1-full_build-www.gyan.dev" or "N-112233-gabc". */
  text: string;
  /** Absent for builds from git, which are taken to be new enough. */
  major?: number;
  minor?: number;
}

/** Read the version from the first line of `ffmpeg -version`. */
export function parseFfmpegVersion(output: string): FfmpegVersion | undefined {
  const match = /ffmpeg version (\S+)/.exec(output);
  if (!match) return undefined;
  const text = match[1]!;
  const numbers = /^n?(\d+)\.(\d+)/.exec(text);
  return numbers ? { text, major: Number(numbers[1]), minor: Number(numbers[2]) } : { text };
}

/** Whether a version is at least `MIN_FFMPEG_VERSION`; git builds count as new enough. */
export function isFfmpegRecentEnough(version: FfmpegVersion): boolean {
  if (version.major === undefined || version.minor === undefined) return true;
  const [major, minor] = MIN_FFMPEG_VERSION;
  return version.major > major || (version.major === major && version.minor >= minor);
}

export type FfmpegProbe =
  | { ok: true; command: string; version: FfmpegVersion }
  | { ok: false; command: string; reason: string };

const MISSING =
  'ffmpeg was not found. Install it (see "Live video" in the README) or set ENLIGHTEN_FFMPEG to its path.';

/** Run `ffmpeg -version` and say whether it can be used, and why not. */
export function probeFfmpeg(command = ffmpegCommand(), timeoutMs = 10_000): Promise<FfmpegProbe> {
  return new Promise((resolve) => {
    execFile(
      command,
      ['-hide_banner', '-version'],
      { timeout: timeoutMs, windowsHide: true },
      (error, stdout) => {
        const version = parseFfmpegVersion(String(stdout));
        if (!version) {
          const code = (error as NodeJS.ErrnoException | null)?.code;
          const reason =
            code === 'ENOENT' || code === 'EACCES' || !error
              ? MISSING
              : `ffmpeg (${command}) did not start: ${error.message}`;
          resolve({ ok: false, command, reason });
          return;
        }
        if (!isFfmpegRecentEnough(version)) {
          const [major, minor] = MIN_FFMPEG_VERSION;
          resolve({
            ok: false,
            command,
            reason: `ffmpeg ${version.text} is too old: Enlighten needs ${major}.${minor} or newer.`,
          });
          return;
        }
        resolve({ ok: true, command, version });
      },
    );
  });
}
