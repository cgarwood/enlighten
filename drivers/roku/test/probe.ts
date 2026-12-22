/**
 * A read-only probe for testing against a real Roku: reads what the driver reads, prints how
 * the driver understands it, then prints every change in power or what is on screen for a
 * while. It only sends GET queries, so it never presses a key or changes the TV.
 *
 *   node drivers/roku/test/probe.ts --host 192.168.1.80 [--port 8060] [--listen 60]
 *        [--every 500] [--raw]
 *
 * --raw also prints the XML answers. They include serial numbers and network addresses, so
 * don't commit them as they are.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import {
  inputIdOf,
  keysFor,
  parseActiveApp,
  parseApps,
  parseDeviceInfo,
  powerStateOf,
} from '../src/ecp.ts';

const { values } = parseArgs({
  options: {
    host: { type: 'string' },
    port: { type: 'string', default: '8060' },
    listen: { type: 'string', default: '10' },
    every: { type: 'string', default: '500' },
    raw: { type: 'boolean', default: false },
  },
});
if (!values.host) {
  console.error('Usage: node drivers/roku/test/probe.ts --host <ip> [--listen <s>] [--raw]');
  process.exit(2);
}

const started = Date.now();
const stamp = () => `+${((Date.now() - started) / 1000).toFixed(3)}s`;
const base = `http://${values.host}:${values.port}`;

async function query(path: string, print = false): Promise<string> {
  const response = await fetch(base + path, { signal: AbortSignal.timeout(3_000) });
  const text = await response.text();
  if (print) console.log(`--- GET ${path}: ${response.status}\n${text}`);
  if (!response.ok) throw new Error(`${path} answered ${response.status}`);
  return text;
}

const reason = (error: unknown) => {
  const cause = error instanceof Error ? error.cause : undefined;
  if (cause instanceof Error && cause.message) return cause.message;
  return error instanceof Error ? error.message : String(error);
};

/** Power and what is on screen, in Roku's words and the driver's. */
async function look(print = false): Promise<string> {
  const [infoXml, activeXml] = await Promise.all([
    query('/query/device-info', print),
    query('/query/active-app', print),
  ]);
  const mode = parseDeviceInfo(infoXml)['power-mode'];
  const active = parseActiveApp(activeXml);
  const screen = active ? `${active.id} "${active.name}" (${active.type})` : 'home';
  return `power-mode ${mode ?? '(none)'} => ${powerStateOf(mode)}; on screen: ${screen}`;
}

try {
  const info = parseDeviceInfo(await query('/query/device-info'));
  console.log(
    `${stamp()} ${info['model-name'] ?? 'unknown model'}, Roku OS ${info['software-version'] ?? '?'}`,
  );
  console.log(`is-tv: ${info['is-tv']}`);
  for (const [key, value] of Object.entries(info)) {
    if (/^supports-|fast-tv-start|ecp/.test(key)) console.log(`${key}: ${value}`);
  }
  console.log(`remote keys offered: ${keysFor(info).join(', ')}`);
  console.log('inputs and apps (Roku id, type, name => driver id):');
  for (const app of parseApps(await query('/query/apps', values.raw))) {
    const input = inputIdOf(app);
    const id = input ?? (app.type === 'appl' ? app.id : 'not shown');
    console.log(`  ${app.id}\t${app.type}\t${app.name}\t=> ${id}`);
  }
  let last = await look(values.raw);
  console.log(`${stamp()} ${last}`);

  const end = Date.now() + Number(values.listen) * 1000;
  while (Date.now() < end) {
    await sleep(Number(values.every));
    const now = await look().catch((error: unknown) => `not answering: ${reason(error)}`);
    if (now !== last) console.log(`${stamp()} ${now}`);
    last = now;
  }
} catch (error) {
  console.error(`${stamp()} failed: ${reason(error)}`);
  process.exitCode = 1;
}
