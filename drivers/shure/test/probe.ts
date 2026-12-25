/**
 * A read-only probe for testing against a real Shure receiver: asks for everything once, prints it,
 * then prints whatever the receiver reports for a while. It only ever sends GET.
 *
 *   node drivers/shure/test/probe.ts --host 192.168.1.70 [--listen 30]
 *
 * Levels (SAMPLE) appear only if something else, such as Wireless Workbench or Enlighten, has turned
 * metering on; this doesn't.
 */
import { Socket } from 'node:net';
import { parseArgs } from 'node:util';
import { connectTcp } from '@enlighten/driver-kit';
import { DEFAULT_PORT } from '../src/manifest.ts';
import { ShureParser, applyReport, getAll, parseSample } from '../src/protocol.ts';

const { values } = parseArgs({
  options: {
    host: { type: 'string' },
    port: { type: 'string', default: String(DEFAULT_PORT) },
    listen: { type: 'string', default: '30' },
  },
});
if (!values.host) {
  console.error('Usage: node drivers/shure/test/probe.ts --host <ip> [--port <n>] [--listen <s>]');
  process.exit(2);
}

const started = Date.now();
const stamp = () => `+${((Date.now() - started) / 1000).toFixed(3)}s`;
const socket = new Socket();
const parser = new ShureParser();
socket.setEncoding('latin1');
socket.on('data', (chunk: string) => {
  for (const message of parser.push(chunk)) {
    if (message.type === 'error') {
      console.log(`${stamp()} REP ERR`);
    } else if (message.type === 'sample') {
      const { channel, fields } = message;
      const levels = JSON.stringify(parseSample(fields) ?? 'UNKNOWN FORMAT');
      console.log(`${stamp()} ch ${channel} SAMPLE ${fields.join(' ')}  ${levels}`);
    } else {
      const { channel, property, value } = message;
      const used = channel !== null && applyReport({}, property, value) ? '*' : ' ';
      console.log(`${stamp()} ${used} ${channel ?? '-'} ${property} = ${JSON.stringify(value)}`);
    }
  }
});

try {
  await connectTcp(socket, { host: values.host, port: Number(values.port), timeoutMs: 10_000 });
} catch (error) {
  console.error(`${stamp()} can't connect: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
}
socket.on('error', (error) => console.error(`${stamp()} ${error.message}`));
socket.on('close', () => {
  console.log(`${stamp()} connection closed`);
  process.exit(0);
});
console.log(`${stamp()} connected; * marks what the driver uses`);
socket.write(getAll);
setTimeout(() => socket.destroy(), Number(values.listen) * 1000);
