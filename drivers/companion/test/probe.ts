/**
 * A read-only probe for a real Companion: lists its connections, reads variables, and prints
 * how buttons look for a while. It never presses anything.
 *
 *   node drivers/companion/test/probe.ts --host 10.0.0.5 [--port 8000] [--satellite 16622]
 *     [--variables atem:pgm1_input,custom:cue] [--buttons 1] [--listen 10] [--save <folder>]
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { messageOf } from '@enlighten/driver-kit';
import { CompanionApi } from '../src/api.ts';
import { parseButtons, parseVariables } from '../src/lists.ts';
import { SatelliteConnection } from '../src/satellite.ts';

const { values } = parseArgs({
  options: {
    host: { type: 'string' },
    port: { type: 'string', default: '8000' },
    satellite: { type: 'string', default: '16622' },
    variables: { type: 'string', default: '' },
    buttons: { type: 'string', default: '' },
    listen: { type: 'string', default: '10' },
    save: { type: 'string' },
  },
});
if (!values.host) {
  console.error('Usage: node drivers/companion/test/probe.ts --host <ip> [--buttons 1] …');
  process.exit(2);
}
const { host } = values;
const started = Date.now();
const stamp = () => `+${((Date.now() - started) / 1000).toFixed(3)}s`;

try {
  const api = new CompanionApi({ host, port: Number(values.port), timeoutMs: 3_000 });
  const connections = await api.connections();
  if (!connections) console.log('This Companion can’t list its connections');
  for (const c of connections ?? []) {
    console.log(`${c.label} (${c.moduleId}) enabled=${c.enabled} ${JSON.stringify(c.status)}`);
  }
  for (const variable of parseVariables(values.variables)) {
    console.log(`${variable.key} = ${JSON.stringify(await api.variable(variable))}`);
  }
  const buttons = parseButtons(values.buttons, { rows: 4, columns: 8 });
  if (buttons.length > 0) {
    const live = new SatelliteConnection(buttons, {
      face(location, { png, ...face }) {
        console.log(`${stamp()} ${location} ${JSON.stringify(face)} ${png?.length ?? 'no'} bytes`);
        if (png && values.save) {
          writeFileSync(join(values.save, `${location.replaceAll('/', '-')}.png`), png);
        }
      },
      closed(reason) {
        console.error(`${stamp()} connection lost: ${reason}`);
        process.exit(1);
      },
      debug: (text) => console.log(`${stamp()} ${text}`),
    });
    await live.connect({ host, port: Number(values.satellite), timeoutMs: 3_000 });
    setTimeout(() => live.close(), Number(values.listen) * 1000);
  }
} catch (error) {
  console.error(`${stamp()} failed: ${messageOf(error)}`);
  process.exitCode = 1;
}
