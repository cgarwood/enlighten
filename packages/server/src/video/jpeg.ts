/**
 * Splits ffmpeg's `image2pipe` MJPEG output into whole JPEG pictures: from a start-of-image
 * marker (FF D8) to the next end-of-image marker (FF D9). Inside the compressed data every FF
 * byte is followed by 00, so FF D9 only appears at the end; ffmpeg writes no embedded thumbnails.
 */

/** A picture larger than this means the stream is broken. */
const MAX_JPEG_BYTES = 8 * 1024 * 1024;

export class JpegSplitter {
  #buffer: Buffer = Buffer.alloc(0);
  /** Where to resume looking for the end marker. */
  #scanFrom = 2;

  push(chunk: Buffer): Buffer[] {
    this.#buffer = this.#buffer.length === 0 ? chunk : Buffer.concat([this.#buffer, chunk]);
    const frames: Buffer[] = [];
    for (;;) {
      const start = this.#buffer.indexOf(SOI);
      if (start < 0) {
        // Keep a trailing FF in case it begins a marker.
        this.#buffer = this.#buffer.subarray(Math.max(0, this.#buffer.length - 1));
        this.#scanFrom = 2;
        break;
      }
      if (start > 0) {
        this.#buffer = this.#buffer.subarray(start);
        this.#scanFrom = 2;
      }
      const end = this.#buffer.indexOf(EOI, this.#scanFrom);
      if (end < 0) {
        if (this.#buffer.length > MAX_JPEG_BYTES) {
          this.#buffer = Buffer.alloc(0);
          this.#scanFrom = 2;
          throw new Error('Broken JPEG stream: no end of picture');
        }
        this.#scanFrom = Math.max(2, this.#buffer.length - 1);
        break;
      }
      frames.push(Buffer.from(this.#buffer.subarray(0, end + 2)));
      this.#buffer = this.#buffer.subarray(end + 2);
      this.#scanFrom = 2;
    }
    return frames;
  }
}

const SOI = Buffer.from([0xff, 0xd8]);
const EOI = Buffer.from([0xff, 0xd9]);
