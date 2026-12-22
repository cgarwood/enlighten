/**
 * A read-only probe for testing against a real Shelly: says what it is, how the driver
 * understands it, then prints every change for a while. It never switches a relay.
 *
 *   node drivers/shelly/test/probe.ts --host 192.168.1.60 [--port 80] [--listen 60]
 *
 * For a device with a login, set SHELLY_PASSWORD (and SHELLY_USER on Gen1).
 */
import { parseArgs } from 'node:util';
import { messageOf } from '@enlighten/driver-kit';
import { addressOf, identify } from '../src/index.ts';

const { values } = parseArgs({
  options: {
    host: { type: 'string' },
    port: { type: 'string', default: '80' },
    listen: { type: 'string', default: '10' },
  },
});
if (!values.host) {
  console.error('Usage: node drivers/shelly/test/probe.ts --host <ip> [--port 80] [--listen <s>]');
  process.exit(2);
}

const started = Date.now();
const stamp = () => `+${((Date.now() - started) / 1000).toFixed(3)}s`;
const address = addressOf(
  { host: values.host, port: Number(values.port), username: process.env.SHELLY_USER ?? '' },
  { password: process.env.SHELLY_PASSWORD ?? '' },
  3_000,
);

let last = '';
try {
  const { client, description } = await identify(
    address,
    { pollMs: 1_000, refreshMs: 15_000 },
    {
      snapshot({ relays, inputs, problems }) {
        const lines = [
          ...relays.map(
            (r) => `  relay${r.id + 1} "${r.name}": on=${r.on}, power=${r.power ?? '(none)'} W`,
          ),
          ...inputs.map((i) => `  input${i.id + 1} "${i.name}": on=${i.on}`),
          ...problems.map((problem) => `  problem: ${problem}`),
        ].join('\n');
        if (lines !== last) console.log(`${stamp()}\n${lines || '  no relays or switch inputs'}`);
        last = lines;
      },
      lost(reason) {
        console.error(`${stamp()} connection lost: ${reason}`);
        process.exit(1);
      },
      debug: (text) => console.log(`${stamp()} ${text}`),
    },
  );
  console.log(`${stamp()} ${description}`);
  await client.connect();
  setTimeout(() => client.close(), Number(values.listen) * 1000);
} catch (error) {
  console.error(`${stamp()} failed: ${messageOf(error)}`);
  process.exitCode = 1;
}
