/**
 * Splits ffmpeg's fragmented MP4 output into what panels need: the init segment (`ftyp` and
 * `moov`, kept for panels that join later) and media fragments (`moof` and its `mdat`), each
 * marked by whether it starts with a keyframe, where a new viewer can begin.
 *
 * Only top-level boxes are walked, plus the few inside `moof` that say whether its first sample
 * is a sync sample. Nothing is copied but the bytes handed on.
 */

export type Mp4Segment =
  | { kind: 'init'; data: Buffer; codec: string | undefined }
  | { kind: 'fragment'; data: Buffer; keyframe: boolean };

/** A box larger than this means the stream is broken, not that a frame is big. */
const MAX_BOX_BYTES = 16 * 1024 * 1024;

const SAMPLE_IS_NON_SYNC = 0x0001_0000;

export class Fmp4Segmenter {
  #pending: Buffer[] = [];
  #pendingBytes = 0;
  #ftyp: Buffer | undefined;
  #moof: Buffer | undefined;
  /** `default_sample_flags` from the init segment's `trex`, used when a fragment gives none. */
  #trexFlags: number | undefined;

  /** Feed bytes as they arrive; returns the segments completed by them. */
  push(chunk: Buffer): Mp4Segment[] {
    this.#pending.push(chunk);
    this.#pendingBytes += chunk.length;
    const out: Mp4Segment[] = [];
    for (;;) {
      if (this.#pendingBytes < 8) break;
      const head = this.#peek(16);
      let size = head.readUInt32BE(0);
      const type = head.toString('latin1', 4, 8);
      if (size === 1) {
        if (head.length < 16) break;
        size = Number(head.readBigUInt64BE(8));
      }
      if (size < 8 || size > MAX_BOX_BYTES) {
        throw new Error(`Broken MP4 stream: a ${type} box of ${size} bytes`);
      }
      if (this.#pendingBytes < size) break;
      this.#box(type, this.#take(size), out);
    }
    return out;
  }

  #box(type: string, box: Buffer, out: Mp4Segment[]): void {
    switch (type) {
      case 'ftyp':
        this.#ftyp = box;
        return;
      case 'moov': {
        const data = this.#ftyp ? Buffer.concat([this.#ftyp, box]) : box;
        this.#trexFlags = trexDefaultFlags(box);
        out.push({ kind: 'init', data, codec: codecOf(box) });
        return;
      }
      case 'moof':
        this.#moof = box;
        return;
      case 'mdat':
        if (!this.#moof) return;
        out.push({
          kind: 'fragment',
          data: Buffer.concat([this.#moof, box]),
          keyframe: startsWithKeyframe(this.#moof, this.#trexFlags),
        });
        this.#moof = undefined;
        return;
      default:
        // styp, sidx, free and the like: panels don't need them.
        return;
    }
  }

  #peek(n: number): Buffer {
    const first = this.#pending[0]!;
    if (first.length >= n || this.#pending.length === 1) return first.subarray(0, n);
    return Buffer.concat(this.#pending).subarray(0, n);
  }

  #take(n: number): Buffer {
    const all = this.#pending.length === 1 ? this.#pending[0]! : Buffer.concat(this.#pending);
    const box = all.subarray(0, n);
    const rest = all.subarray(n);
    this.#pending = rest.length > 0 ? [rest] : [];
    this.#pendingBytes = rest.length;
    // Copy only when the box shares memory with bytes still to come.
    return rest.length > 0 ? Buffer.from(box) : box;
  }
}

interface Box {
  type: string;
  /** The box's contents, after its header. */
  body: Buffer;
}

/** The boxes directly inside `buffer`, which holds whole boxes. */
function children(buffer: Buffer): Box[] {
  const boxes: Box[] = [];
  let at = 0;
  while (at + 8 <= buffer.length) {
    let size = buffer.readUInt32BE(at);
    const type = buffer.toString('latin1', at + 4, at + 8);
    let header = 8;
    if (size === 1 && at + 16 <= buffer.length) {
      size = Number(buffer.readBigUInt64BE(at + 8));
      header = 16;
    } else if (size === 0) {
      size = buffer.length - at;
    }
    if (size < header || at + size > buffer.length) break;
    boxes.push({ type, body: buffer.subarray(at + header, at + size) });
    at += size;
  }
  return boxes;
}

function find(buffer: Buffer, path: string[]): Buffer | undefined {
  let current = buffer;
  for (const type of path) {
    const next = children(current).find((b) => b.type === type);
    if (!next) return undefined;
    current = next.body;
  }
  return current;
}

/**
 * The codec string for `addSourceBuffer`, e.g. `avc1.4d401e`, from the `avcC` box in `moov`:
 * profile, compatibility flags and level.
 */
export function codecOf(moov: Buffer): string | undefined {
  // moov's own header may or may not be included.
  const body = moov.toString('latin1', 4, 8) === 'moov' ? moov.subarray(8) : moov;
  const stsd = find(body, ['trak', 'mdia', 'minf', 'stbl', 'stsd']);
  if (!stsd || stsd.length < 8) return undefined;
  // stsd: version/flags (4), entry count (4), then sample entries.
  const entry = children(stsd.subarray(8))[0];
  if (!entry || !/^(avc1|avc3)$/.test(entry.type)) return undefined;
  // A visual sample entry has 78 bytes of fields before its child boxes.
  const avcC = children(entry.body.subarray(78)).find((b) => b.type === 'avcC');
  if (!avcC || avcC.body.length < 4) return undefined;
  const hex = (n: number) => n.toString(16).padStart(2, '0');
  return `${entry.type}.${hex(avcC.body[1]!)}${hex(avcC.body[2]!)}${hex(avcC.body[3]!)}`;
}

/** `default_sample_flags` of the first `trex` in `moov/mvex`. */
export function trexDefaultFlags(moov: Buffer): number | undefined {
  const body = moov.toString('latin1', 4, 8) === 'moov' ? moov.subarray(8) : moov;
  const trex = find(body, ['mvex', 'trex']);
  // version/flags 4, track_ID 4, description index 4, duration 4, size 4, flags 4.
  return trex && trex.length >= 24 ? trex.readUInt32BE(20) : undefined;
}

/**
 * Whether a fragment's first sample is a sync sample (a keyframe): from `trun`'s first-sample
 * flags, else its first sample's own flags, else `tfhd`'s default, else `trex`'s.
 */
export function startsWithKeyframe(moof: Buffer, trexFlags?: number): boolean {
  const body = moof.toString('latin1', 4, 8) === 'moof' ? moof.subarray(8) : moof;
  const traf = find(body, ['traf']);
  if (!traf) return false;
  const boxes = children(traf);
  const tfhd = boxes.find((b) => b.type === 'tfhd')?.body;
  const trun = boxes.find((b) => b.type === 'trun')?.body;
  let flags: number | undefined;
  if (trun && trun.length >= 8) {
    const tf = trun.readUInt32BE(0) & 0xff_ffff;
    let at = 8; // version/flags, sample count
    if (tf & 0x1) at += 4; // data offset
    if (tf & 0x4) {
      flags = trun.readUInt32BE(at);
    } else if (tf & 0x400) {
      if (tf & 0x100) at += 4; // sample duration
      if (tf & 0x200) at += 4; // sample size
      if (at + 4 <= trun.length) flags = trun.readUInt32BE(at);
    }
  }
  if (flags === undefined && tfhd && tfhd.length >= 8) {
    const tf = tfhd.readUInt32BE(0) & 0xff_ffff;
    let at = 8; // version/flags, track id
    if (tf & 0x1) at += 8;
    if (tf & 0x2) at += 4;
    if (tf & 0x8) at += 4;
    if (tf & 0x10) at += 4;
    if (tf & 0x20 && at + 4 <= tfhd.length) flags = tfhd.readUInt32BE(at);
  }
  flags ??= trexFlags;
  return flags !== undefined && (flags & SAMPLE_IS_NON_SYNC) === 0;
}
