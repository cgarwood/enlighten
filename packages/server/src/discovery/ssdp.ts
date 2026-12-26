/**
 * Asks for devices over SSDP (UPnP): one small multicast question per network, answered straight
 * back. An answer only points to the device's description, which is fetched for its name, and only
 * from the address that answered.
 */
import { createSocket } from 'node:dgram';
import { isUsable, localNetworks } from './addresses.ts';
import type { Sighting } from './sighting.ts';

const GROUP = '239.255.255.250';
const PORT = 1900;
const MAX_DESCRIPTION_BYTES = 64 * 1024;
const MAX_ANSWERS = 200;

export interface SsdpAnswer {
  st: string;
  usn: string;
  location: URL;
}

export const question = (st: string) =>
  Buffer.from(
    `M-SEARCH * HTTP/1.1\r\nHOST: ${GROUP}:${PORT}\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: ${st}\r\n\r\n`,
  );

/** Read an answer; undefined unless it is one, and describes a device at the sender's address. */
export function parseAnswer(text: string, sender: string): SsdpAnswer | undefined {
  const [first = '', ...lines] = text.split(/\r?\n/);
  if (!/^HTTP\/1\.[01] 200/i.test(first)) return undefined;
  const headers = new Map<string, string>();
  for (const line of lines) {
    const colon = line.indexOf(':');
    if (colon > 0)
      headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
  }
  const [st, usn, location] = ['st', 'usn', 'location'].map((name) => headers.get(name));
  if (!st || !usn || usn.length > 300 || !location || !URL.canParse(location)) return undefined;
  const url = new URL(location);
  if (url.protocol !== 'http:' || url.hostname !== sender || !isUsable(sender)) return undefined;
  return { st, usn, location: url };
}

/** The `friendlyName` in a UPnP device description. */
export function friendlyName(xml: string): string | undefined {
  const text = /<friendlyName>([^<]{1,200})<\/friendlyName>/i.exec(xml)?.[1];
  const entities: Record<string, string> = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };
  return text?.replace(/&(lt|gt|quot|apos|amp);/g, (_, name: string) => entities[name]!).trim();
}

async function fetchName(location: URL): Promise<string | undefined> {
  try {
    const response = await fetch(location, {
      redirect: 'error',
      signal: AbortSignal.timeout(3_000),
    });
    if (!response.ok || !response.body) return undefined;
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body) {
      chunks.push(chunk);
      size += chunk.length;
      if (size > MAX_DESCRIPTION_BYTES) break;
    }
    return friendlyName(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return undefined;
  }
}

/** Ask once on every network, and collect the answers. Rejects if no network could be asked. */
export async function searchSsdp(
  targets: string[],
  options: {
    waitMs?: number;
    /** For tests: where to send from and to. */
    from?: string[];
    to?: { address: string; port: number };
    /** For tests, whose devices are on this computer. */
    parse?: typeof parseAnswer;
  } = {},
): Promise<Sighting[]> {
  const { waitMs = 4_000, to = { address: GROUP, port: PORT }, parse = parseAnswer } = options;
  const from = options.from ?? localNetworks().map((n) => n.address);
  if (targets.length === 0 || from.length === 0) return [];
  const answers = new Map<string, SsdpAnswer>();

  const askFrom = (address: string) =>
    new Promise<void>((resolve, reject) => {
      const socket = createSocket('udp4');
      const finish = (error?: Error) => {
        clearTimeout(timer);
        socket.close();
        if (error) reject(error);
        else resolve();
      };
      const timer = setTimeout(finish, waitMs);
      socket.once('error', finish);
      socket.on('message', (message, sender) => {
        const answer = parse(message.toString('utf8'), sender.address);
        if (!answer || !targets.includes(answer.st) || answers.size >= MAX_ANSWERS) return;
        answers.set(answer.usn, answer);
      });
      socket.bind(0, address, () => {
        for (const st of targets) socket.send(question(st), to.port, to.address);
      });
    });
  const asked = await Promise.allSettled(from.map(askFrom));
  if (asked.every((a) => a.status === 'rejected')) throw (asked[0] as PromiseRejectedResult).reason;

  return Promise.all(
    [...answers.values()].map(async ({ st, usn, location }): Promise<Sighting> => ({
      key: usn.toLowerCase(),
      source: 'ssdp',
      service: st,
      name: (await fetchName(location)) ?? '',
      host: location.hostname,
      port: Number(location.port || 80),
      addresses: [location.hostname],
      txt: { usn },
    })),
  );
}
