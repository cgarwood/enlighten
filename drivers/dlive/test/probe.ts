/**
 * A probe for testing against a real dLive: connects, optionally sends raw MIDI bytes, and
 * prints everything the dLive sends back, raw and decoded, for a while.
 *
 *   node drivers/dlive/test/probe.ts --host 192.168.1.70 [--port 51325] [--base 12]
 *        [--listen 30] [--send "F0 00 00 1A 50 10 01 00 0B 01 00 F7"] [--send ...]
 *
 * --base is the desk's base MIDI channel (1-12), used only for decoding. --listen is how many
 * seconds to keep printing after sending. Each --send is written in order, 200 ms apart.
 * Nothing is sent unless asked for, so with no --send it only listens.
 */
import { Socket } from 'node:net';
import { parseArgs } from 'node:util';
import { DliveDecoder, MidiParser } from '../src/protocol.ts';

const { values } = parseArgs({
  options: {
    host: { type: 'string' },
    port: { type: 'string', default: '51325' },
    base: { type: 'string', default: '12' },
    listen: { type: 'string', default: '10' },
    send: { type: 'string', multiple: true, default: [] },
  },
});
if (!values.host) {
  console.error('Usage: node drivers/dlive/test/probe.ts --host <ip> [--send "<hex>"]...');
  process.exit(2);
}

const started = Date.now();
const stamp = () => `+${((Date.now() - started) / 1000).toFixed(3)}s`;
const hex = (bytes: Iterable<number>) =>
  [...bytes].map((b) => b.toString(16).padStart(2, '0').toUpperCase()).join(' ');

const parser = new MidiParser();
const decoder = new DliveDecoder(Number(values.base) - 1);
const socket = new Socket();
socket.setNoDelay(true);

socket.on('data', (chunk: Buffer) => {
  console.log(`${stamp()} raw     ${hex(chunk)}`);
  for (const message of parser.push(chunk)) {
    const bytes = message.kind === 'sysex' ? message.data : [message.status, ...message.data];
    const event = decoder.decode(message);
    console.log(`${stamp()} message ${hex(bytes)}${event ? `  => ${JSON.stringify(event)}` : ''}`);
  }
});
socket.on('error', (error) => console.error(`${stamp()} error   ${error.message}`));
socket.on('close', () => {
  console.log(`${stamp()} closed`);
  process.exit(0);
});

socket.connect(Number(values.port), values.host, async () => {
  console.log(`${stamp()} connected to ${values.host}:${values.port}`);
  for (const text of values.send ?? []) {
    const bytes = Buffer.from(text.replace(/[\s,]/g, ''), 'hex');
    console.log(`${stamp()} sent    ${hex(bytes)}`);
    socket.write(bytes);
    await new Promise((r) => setTimeout(r, 200));
  }
  setTimeout(() => socket.end(), Number(values.listen) * 1000);
});
