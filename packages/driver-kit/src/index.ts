/**
 * What drivers have in common when talking to a device. Helpers to call, not a framework: a
 * driver that needs something different just doesn't use them. Test helpers are in `./testing`.
 */
export { messageOf, reasonOf } from './errors.ts';
export {
  ffmpegCommand,
  isFfmpegRecentEnough,
  MIN_FFMPEG_VERSION,
  parseFfmpegVersion,
  probeFfmpeg,
  type FfmpegProbe,
  type FfmpegVersion,
} from './ffmpeg.ts';
export { fetchDevice, type DeviceRequest } from './http.ts';
export { connectTcp } from './tcp.ts';
