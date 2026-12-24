/**
 * Lists entities, browses them, sends one command and watches state on a running Enlighten server, from the
 * command line. For testing drivers, above all the ones whose commands take parameters (MIDI,
 * DMX, RossTalk, HTTP), without building a dashboard button first.
 *
 *   node packages/server/scripts/command.ts list [text]
 *   node packages/server/scripts/command.ts watch <entity> [seconds]
 *   node packages/server/scripts/command.ts browse <entity> [path]
 *   node packages/server/scripts/command.ts send <entity> <capability.action> [name=value ...]
 *
 *   node packages/server/scripts/command.ts send lobby-tv/tv power.set state=on
 *   node packages/server/scripts/command.ts send midi-1/midi midi.noteOn channel=1 note=60
 *
 * `list` shows each entity's friendly name (with the driver's name after it) and its room and
 * zone after `@` (`@Main room › Stage`), and [text] matches those too. Variables (`enlighten/variable.<id>`) show their value.
 *
 * <entity> is `device/key` (the device's label as a slug, or its id), `script.<id>` and the
 * like, or a full id. Values are read as JSON where they parse (`fade=2`, `values=[255,0]`)
 * and as text otherwise. `browse` reads one level of an entity that can be browsed (a media
 * library, a Companion module's actions); give it a path it printed to go deeper. `send` prints the server's answer, then state changes for 3 s.
 *
 * Signs in with ENLIGHTEN_USER and ENLIGHTEN_PASSWORD. ENLIGHTEN_URL defaults to
 * http://127.0.0.1:3000. **A command reaches real equipment.**
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { slugify, type EntitySnapshot, type ServerMessage } from '@enlighten/core';
import { primaryValue } from '@enlighten/core/dashboard';

const url = (process.env.ENLIGHTEN_URL ?? 'http://127.0.0.1:3000').replace(/\/$/, '');
const [mode, ref, ...rest] = process.argv.slice(2);

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

if (!['list', 'watch', 'browse', 'send'].includes(mode ?? '') || (mode !== 'list' && !ref)) {
  fail(
    'Usage: command.ts list [text] | watch <entity> [seconds] | browse <entity> [path] | send <entity> <capability.action> [name=value ...]',
  );
}
const { ENLIGHTEN_USER: username, ENLIGHTEN_PASSWORD: password } = process.env;
if (!username || !password) fail('Set ENLIGHTEN_USER and ENLIGHTEN_PASSWORD (an admin account).');

const login = await fetch(`${url}/api/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username, password }),
}).catch(() => fail(`No Enlighten server at ${url}`));
if (!login.ok) fail(`Sign-in failed (${login.status})`);
const cookie = login.headers
  .getSetCookie()
  .map((c) => c.split(';')[0])
  .join('; ');

const listed = await fetch(`${url}/api/devices`, { headers: { cookie } });
if (!listed.ok) fail(`Can't list devices (${listed.status}); is the account an admin?`);
const devices = (await listed.json()) as { id: string; label: string }[];
const labels = new Map(devices.map((d) => [d.id, d.label && slugify(d.label)]));

/** `device/key`, the short name of an entity. */
const shortName = ({ definition }: EntitySnapshot) =>
  `${labels.get(definition.deviceId) || definition.deviceId}/${definition.key}`;

// Node's WebSocket takes headers, which the DOM type doesn't know.
const socket = new WebSocket(url.replace(/^http/, 'ws') + '/ws', {
  headers: { cookie },
} as unknown as string[]);
const handlers = new Set<(message: ServerMessage) => void>();
socket.addEventListener('message', (event) => {
  const message = JSON.parse(String(event.data)) as ServerMessage;
  for (const handler of handlers) handler(message);
});
socket.addEventListener('error', () => fail('The live connection failed'));

function next<T>(what: string, pick: (message: ServerMessage) => T | undefined): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => fail(`Timed out waiting for ${what}`), 10_000);
    const handler = (message: ServerMessage) => {
      const found = pick(message);
      if (found === undefined) return;
      clearTimeout(timer);
      handlers.delete(handler);
      resolve(found);
    };
    handlers.add(handler);
  });
}

const snapshot = next('entities', (m) => (m.type === 'snapshot' ? m.entities : undefined));
await new Promise<void>((resolve) => socket.addEventListener('open', () => resolve()));
socket.send(JSON.stringify({ type: 'subscribe', entities: '*' }));
const entities = await snapshot;

/** Its name as panels show it (an admin's friendly name, else the driver's), room and zone. */
const nameOf = ({ definition }: EntitySnapshot) => {
  const place = [definition.room?.name, definition.zone?.name].filter(Boolean).join(' › ');
  return (
    definition.name +
    (definition.driverName ? ` (${definition.driverName})` : '') +
    (place ? ` @${place}` : '')
  );
};

const describe = (e: EntitySnapshot) =>
  `${shortName(e)}  ${nameOf(e)}  [${Object.keys(e.definition.capabilities).join(', ')}]` +
  (e.definition.key.startsWith('variable.') ? `  = ${JSON.stringify(primaryValue(e.state))}` : '') +
  (e.availability.online ? '' : `  OFFLINE: ${e.availability.reason ?? ''}`);

if (mode === 'list') {
  const text = (ref ?? '').toLowerCase();
  for (const e of entities) {
    const line = describe(e);
    if (line.toLowerCase().includes(text)) console.log(line);
  }
  process.exit(0);
}

const matches = entities.filter(
  (e) =>
    e.definition.id === ref || shortName(e) === ref || String(e.definition.id).endsWith(`/${ref}`),
);
if (matches.length === 0) fail(`No entity "${ref}". Try: command.ts list`);
if (matches.length > 1) {
  fail(`"${ref}" matches several: ${matches.map((e) => e.definition.id).join(', ')}`);
}
const entity = matches[0]!;
console.log(describe(entity));
console.log(`state: ${JSON.stringify(entity.state)}`);

if (mode === 'browse') {
  const result = next('an answer', (m) =>
    m.type === 'browse-result' && m.id === 'cli' ? m : undefined,
  );
  const request = { entityId: entity.definition.id, path: rest[0] ?? null };
  socket.send(JSON.stringify({ type: 'browse', id: 'cli', ...request }));
  const answer = await result;
  if (!answer.ok) fail(`refused: ${JSON.stringify(answer.error)}`);
  console.log(`${answer.result.title}:`);
  for (const { path, label, detail, folder } of answer.result.items) {
    console.log(`  ${path}${folder ? ' >' : ''}  ${label}${detail ? `  (${detail})` : ''}`);
  }
  process.exit(0);
}

const started = Date.now();
const stamp = () => `+${((Date.now() - started) / 1000).toFixed(3)}s`;
handlers.add((m) => {
  if (m.type === 'state' && m.entityId === entity.definition.id) {
    console.log(`${stamp()} ${m.capability}: ${JSON.stringify(m.state)}`);
  } else if (m.type === 'availability' && m.entities[entity.definition.id]) {
    console.log(`${stamp()} ${JSON.stringify(m.entities[entity.definition.id])}`);
  }
});

let ok = true;
if (mode === 'watch') {
  await sleep(Number(rest[0] ?? 30) * 1000);
} else {
  const [call = '', ...pairs] = rest;
  const dot = call.indexOf('.');
  if (dot < 1) fail('Give the command as <capability.action>, e.g. power.set');
  const params = Object.fromEntries(
    pairs.map((pair) => {
      const at = pair.indexOf('=');
      if (at < 1) fail(`"${pair}" is not name=value`);
      const text = pair.slice(at + 1);
      try {
        return [pair.slice(0, at), JSON.parse(text) as unknown];
      } catch {
        return [pair.slice(0, at), text];
      }
    }),
  );
  const result = next('an answer', (m) =>
    m.type === 'command-result' && m.id === 'cli' ? m : undefined,
  );
  socket.send(
    JSON.stringify({
      type: 'command',
      id: 'cli',
      command: {
        entityId: entity.definition.id,
        capability: call.slice(0, dot),
        action: call.slice(dot + 1),
        params,
      },
    }),
  );
  const answer = await result;
  ok = answer.ok;
  console.log(`${stamp()} ${answer.ok ? 'accepted' : `refused: ${JSON.stringify(answer.error)}`}`);
  if (ok) await sleep(3_000);
}
process.exit(ok ? 0 : 1);
