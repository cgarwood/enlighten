/**
 * Tiny fragmented MP4 pieces built by hand, shaped like ffmpeg's output with
 * `-movflags frag_keyframe+empty_moov+default_base_moof`, for tests that can't run ffmpeg.
 */

export function box(type: string, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length + 8, 0);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, body]);
}

const u32 = (...values: number[]) => {
  const b = Buffer.alloc(values.length * 4);
  values.forEach((v, i) => b.writeUInt32BE(v >>> 0, i * 4));
  return b;
};

/** `ftyp` and `moov` with one H.264 track: profile/compat/level as given, `trex` flags. */
export function initSegment(
  profile = 0x4d,
  compat = 0x40,
  level = 0x1e,
  trexFlags = 0x0101_0000,
): Buffer {
  const avcC = box('avcC', Buffer.from([1, profile, compat, level, 0xff, 0xe0, 0x00]));
  const avc1 = box('avc1', Buffer.alloc(78), avcC);
  const stsd = box('stsd', u32(0, 1), avc1);
  const trak = box('trak', box('mdia', box('minf', box('stbl', stsd))));
  const mvex = box('mvex', box('trex', u32(0, 1, 1, 0, 0, trexFlags)));
  return Buffer.concat([
    box('ftyp', Buffer.from('isom\0\0\x02\0', 'latin1')),
    box('moov', trak, mvex),
  ]);
}

/**
 * A `moof` and `mdat`. A keyframe has `trun` first-sample flags 0x02000000 (sync); otherwise
 * the fragment relies on the `trex` default, which says non-sync, as ffmpeg's do. The payload
 * says which it is, for tests to read back.
 */
export function fragment(
  keyframe: boolean,
  payload = Buffer.from(keyframe ? 'KEYF' : 'DELT'),
): Buffer {
  const tfhd = box('tfhd', u32(0x02_0000, 1));
  const trun = keyframe
    ? box('trun', u32(0x000205, 1, 0, 0x0200_0000, payload.length))
    : box('trun', u32(0x000201, 1, 0, payload.length));
  const moof = box('moof', box('mfhd', u32(0, 1)), box('traf', tfhd, trun));
  return Buffer.concat([moof, box('mdat', payload)]);
}

/** A minimal "JPEG": start and end markers around some bytes. */
export function jpeg(fill = 0x11, length = 16): Buffer {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    Buffer.alloc(length, fill),
    Buffer.from([0xff, 0xd9]),
  ]);
}
