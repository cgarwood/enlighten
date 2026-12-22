/**
 * A read-only probe for testing against a real Videohub: connects, prints every block the
 * router sends, raw and as the driver reads it, and keeps printing changes for a while. The
 * only thing it can send is a PING, which changes nothing.
 *
 *   node drivers/videohub/test/probe.ts --host 192.168.1.61 [--port 9990] [--listen 30] [--ping]
 */
import { Socket } from 'node:net';
import { parseArgs } from 'node:util';
import { BlockParser, PING, interpretBlock } from '../src/protocol.ts';

const { values } = parseArgs({
  options: {
    host: { type: 'string' },
    port: { type: 'string', default: '9990' },
    listen: { type: 'string', default: '10' },
    ping: { type: 'boolean', default: false },
  },
});
if (!values.host) {
  console.error('Usage: node drivers/videohub/test/probe.ts --host <ip> [--listen <s>] [--ping]');
  process.exit(2);
}

const started = Date.now();
const stamp = () => `+${((Date.now() - started) / 1000).toFixed(3)}s`;
const parser = new BlockParser();
const socket = new Socket();
socket.setEncoding('utf8');
socket.setTimeout(10_000);

/** JSON, with Maps as objects. */
const show = (value: unknown) =>
  JSON.stringify(value, (_key, v: unknown) => (v instanceof Map ? Object.fromEntries(v) : v));

socket.on('data', (chunk) => {
  for (const block of parser.push(String(chunk))) {
    console.log(`${stamp()} ${block.header}`);
    for (const line of block.lines) console.log(`    ${JSON.stringify(line)}`);
    const message = interpretBlock(block);
    console.log(message.type === 'other' ? '  => ignored by the driver' : `  => ${show(message)}`);
  }
});
socket.once('timeout', () => {
  if (!socket.connecting) return;
  console.error(`${stamp()} no answer from ${values.host}:${values.port} in 10 s`);
  process.exit(1);
});
socket.on('error', (error) => {
  console.error(`${stamp()} error: ${error.message}`);
  process.exit(1);
});
socket.on('close', () => {
  console.log(`${stamp()} closed`);
  process.exit(0);
});

socket.connect(Number(values.port), values.host, () => {
  console.log(`${stamp()} connected to ${values.host}:${values.port}`);
  if (values.ping) {
    setTimeout(() => {
      console.log(`${stamp()} sent PING`);
      socket.write(PING);
    }, 1_500);
  }
  setTimeout(() => socket.destroy(), Number(values.listen) * 1000);
});
