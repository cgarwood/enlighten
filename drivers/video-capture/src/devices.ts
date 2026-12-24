/**
 * Finding the capture devices the operating system offers, through ffmpeg: DirectShow on
 * Windows, AVFoundation on macOS, Video4Linux2 on Linux. Only video devices are listed; audio
 * is not carried.
 *
 * A source is named by a string kept in the device's settings:
 * - `test-pattern`: ffmpeg's own moving test card, no hardware needed
 * - `dshow:<name>`: a DirectShow device by its friendly name, e.g. `dshow:USB Capture HDMI`
 * - `avfoundation:<name>`: an AVFoundation device by name, e.g. `avfoundation:FaceTime HD Camera`
 * - `v4l2:<path>`: a Video4Linux2 device node, e.g. `v4l2:/dev/video0`
 *
 * Other kinds (NDI, DeckLink) can be added later as further prefixes.
 */
import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';

export const TEST_PATTERN = 'test-pattern';

export type CaptureKind = 'dshow' | 'avfoundation' | 'v4l2';

export interface CaptureDevice {
  /** The source string, e.g. `dshow:USB Capture HDMI`. */
  source: string;
  /** What to show in the settings form. */
  name: string;
}

export type ParsedSource =
  | { kind: 'test-pattern' }
  | { kind: CaptureKind; device: string }
  | { kind: 'unknown'; text: string };

export function parseSource(source: string): ParsedSource {
  if (source === TEST_PATTERN) return { kind: 'test-pattern' };
  const match = /^(dshow|avfoundation|v4l2):(.+)$/.exec(source);
  if (match) return { kind: match[1] as CaptureKind, device: match[2]! };
  return { kind: 'unknown', text: source };
}

/** The capture system of a platform (`process.platform`), if Enlighten knows one. */
export function captureKindFor(platform: NodeJS.Platform): CaptureKind | undefined {
  if (platform === 'win32') return 'dshow';
  if (platform === 'darwin') return 'avfoundation';
  if (platform === 'linux') return 'v4l2';
  return undefined;
}

/** The ffmpeg arguments that list a capture system's devices. ffmpeg exits with an error after. */
export function listArgs(kind: CaptureKind): string[] {
  switch (kind) {
    case 'dshow':
      return ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'];
    case 'avfoundation':
      return ['-hide_banner', '-list_devices', 'true', '-f', 'avfoundation', '-i', ''];
    case 'v4l2':
      return ['-hide_banner', '-sources', 'v4l2'];
  }
}

/** Strip ffmpeg's `[dshow @ 0000…]` or `[in#0 @ …]` prefix. */
const unprefix = (line: string) => line.replace(/^\[[^\]]*@\s*[0-9a-fx]+\]\s?/i, '');

/**
 * Video devices from `ffmpeg -list_devices true -f dshow -i dummy`. Newer ffmpeg marks each
 * device `(video)` or `(audio)`; older versions list them under "DirectShow video devices" and
 * "DirectShow audio devices" headings. "Alternative name" lines are skipped.
 */
export function parseDshowDevices(output: string): string[] {
  const names: string[] = [];
  let section: 'video' | 'audio' | undefined;
  for (const raw of output.split(/\r?\n/)) {
    const line = unprefix(raw).trim();
    if (/DirectShow video devices/i.test(line)) section = 'video';
    else if (/DirectShow audio devices/i.test(line)) section = 'audio';
    const match = /^"(.+)"(?:\s+\((video|audio|none|video, audio|audio, video)\))?$/.exec(line);
    if (!match) continue;
    const kind = match[2];
    const isVideo = kind ? kind.includes('video') : section === 'video';
    if (isVideo && !names.includes(match[1]!)) names.push(match[1]!);
  }
  return names;
}

/**
 * Video devices from `ffmpeg -f avfoundation -list_devices true -i ""`: the lines between
 * "AVFoundation video devices:" and "AVFoundation audio devices:". Screens ("Capture screen 0")
 * are left out: they are not capture devices.
 */
export function parseAvfoundationDevices(output: string): string[] {
  const names: string[] = [];
  let inVideo = false;
  for (const raw of output.split(/\r?\n/)) {
    const line = unprefix(raw).trim();
    if (/AVFoundation video devices/i.test(line)) {
      inVideo = true;
      continue;
    }
    if (/AVFoundation audio devices/i.test(line)) {
      inVideo = false;
      continue;
    }
    const match = /^\[(\d+)\]\s+(.+)$/.exec(line);
    if (inVideo && match && !/^Capture screen/i.test(match[2]!)) names.push(match[2]!.trim());
  }
  return names;
}

/**
 * Devices from `ffmpeg -sources v4l2`: lines such as `  /dev/video0 [USB Video: USB Video]`,
 * with `*` before the default one.
 */
export function parseV4l2Sources(output: string): CaptureDevice[] {
  const devices: CaptureDevice[] = [];
  for (const raw of output.split(/\r?\n/)) {
    const match = /^\s*\*?\s*(\/dev\/video\d+)\s+\[(.*)\]\s*$/.exec(raw);
    if (match) devices.push({ source: `v4l2:${match[1]}`, name: `${match[2]} (${match[1]})` });
  }
  return devices;
}

/**
 * Video4Linux2 nodes from /dev and their names from /sys, for an ffmpeg without `-sources`.
 * Capture cards often add several nodes (metadata ones too); all are listed.
 */
export function scanV4l2(): CaptureDevice[] {
  let entries: string[];
  try {
    entries = readdirSync('/dev').filter((name) => /^video\d+$/.test(name));
  } catch {
    return [];
  }
  return entries
    .sort((a, b) => Number(a.slice(5)) - Number(b.slice(5)))
    .map((node) => {
      let name = node;
      try {
        name = readFileSync(`/sys/class/video4linux/${node}/name`, 'utf8').trim() || node;
      } catch {
        // No sysfs (a container): the node's name will do.
      }
      return { source: `v4l2:/dev/${node}`, name: `${name} (/dev/${node})` };
    });
}

/** Runs ffmpeg and gives back everything it printed; listing makes ffmpeg exit with an error. */
export type RunFfmpeg = (command: string, args: string[]) => Promise<string>;

export const runFfmpeg: RunFfmpeg = (command, args) =>
  new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { timeout: 15_000, windowsHide: true, maxBuffer: 1024 * 1024 },
      (error, stdout, stderr) => {
        const code = (error as NodeJS.ErrnoException | null)?.code;
        if (code === 'ENOENT') reject(new Error('ffmpeg was not found'));
        else resolve(`${String(stdout)}\n${String(stderr)}`);
      },
    );
  });

/** The capture devices on this computer, in the order the system gives them. */
export async function listCaptureDevices(
  command: string,
  platform: NodeJS.Platform = process.platform,
  run: RunFfmpeg = runFfmpeg,
): Promise<CaptureDevice[]> {
  const kind = captureKindFor(platform);
  if (!kind) return [];
  if (kind === 'v4l2') {
    const listed = parseV4l2Sources(await run(command, listArgs(kind)).catch(() => ''));
    return listed.length > 0 ? listed : scanV4l2();
  }
  const output = await run(command, listArgs(kind));
  const names = kind === 'dshow' ? parseDshowDevices(output) : parseAvfoundationDevices(output);
  return names.map((name) => ({ source: `${kind}:${name}`, name }));
}

/** Whether a configured source is there now: the test pattern always is. */
export async function isSourcePresent(
  source: string,
  command: string,
  platform: NodeJS.Platform = process.platform,
  run: RunFfmpeg = runFfmpeg,
): Promise<boolean> {
  const parsed = parseSource(source);
  if (parsed.kind === 'test-pattern') return true;
  if (parsed.kind === 'unknown') return false;
  if (parsed.kind === 'v4l2') return existsSync(parsed.device);
  const devices = await listCaptureDevices(command, platform, run);
  return devices.some((d) => d.source === source);
}
