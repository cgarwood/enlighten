/**
 * A probe for testing against a real ONYX Manager or ONYX telnet server: connects, prints
 * whatever it says on connect, sends the given lines in order, and prints every reply, raw and
 * parsed, with timestamps, for a while.
 *
 *   node drivers/onyx/test/probe.ts --host 192.168.1.50 [--port 2323] [--listen 10]
 *        [--send QLList] [--send QLActive] [--watch 500]
 *
 * --watch <ms> sends QLActive at that interval and prints only changes in the active list, with
 * the time since the last --send: use it to measure how long after a go or release Manager's
 * list changes. Nothing is sent unless asked for, so with no --send or --watch it only listens.
 * Queries (QLList, QLActive, IsMxRun, Help) are harmless; GQL, RQL, RAQL and the like change the
 * lights.
 */
import { Socket } from 'node:net';
import { parseArgs } from 'node:util';
import { ReplyParser, parseActiveReply, replyText } from '../src/protocol.ts';

const { values } = parseArgs({
  options: {
    host: { type: 'string' },
    port: { type: 'string', default: '2323' },
    listen: { type: 'string', default: '10' },
    send: { type: 'string', multiple: true, default: [] },
    watch: { type: 'string' },
  },
});
if (!values.host) {
  console.error(
    'Usage: node drivers/onyx/test/probe.ts --host <ip> [--port 2323] [--send <line>]...',
  );
  process.exit(2);
}

const started = Date.now();
let lastSent = started;
const stamp = () => `+${((Date.now() - started) / 1000).toFixed(3)}s`;
const parser = new ReplyParser();
const socket = new Socket();
socket.setNoDelay(true);
let watching = false;
let lastActive = '';

socket.on('data', (chunk: Buffer) => {
  const text = chunk.toString('latin1');
  const replies = parser.push(text);
  if (!watching) console.log(`${stamp()} raw ${JSON.stringify(text)}`);
  for (const reply of replies) {
    const active = parseActiveReply(reply);
    if (watching && active) {
      const now = [...active].join(', ') || 'none';
      if (now !== lastActive) {
        console.log(
          `${stamp()} active: ${now} (${((Date.now() - lastSent) / 1000).toFixed(2)} s after last send)`,
        );
        lastActive = now;
      }
    } else {
      console.log(`${stamp()} ${reply.kind}: ${replyText(reply)}`);
    }
  }
});
socket.on('error', (error) => console.error(`${stamp()} error: ${error.message}`));
socket.on('close', () => {
  console.log(`${stamp()} closed`);
  process.exit(0);
});

socket.connect(Number(values.port), values.host, async () => {
  console.log(`${stamp()} connected to ${values.host}:${values.port}`);
  await new Promise((r) => setTimeout(r, 1500));
  for (const line of values.send) {
    console.log(`${stamp()} send ${line}`);
    lastSent = Date.now();
    socket.write(`${line}\r\n`);
    await new Promise((r) => setTimeout(r, 300));
  }
  if (values.watch) {
    watching = true;
    setInterval(() => socket.write('QLActive\r\n'), Number(values.watch));
  }
  setTimeout(() => socket.end(), Number(values.listen) * 1000);
});
