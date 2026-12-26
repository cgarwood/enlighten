/**
 * The discovery process: listens for devices and reports what it hears. It is a process of its own
 * because it reads whatever anyone on the network sends. It decides nothing (see service.ts).
 *
 * It asks by multicast when it starts, every five minutes and when told to; it never tries
 * addresses.
 */
import openMdns, { type MulticastDns } from '@julusian/bonjour-service/multicast-dns/index.js';
import { localNetworks } from './addresses.ts';
import { MdnsCache } from './mdns-cache.ts';
import type { DiscoveryReport, DiscoveryRequest, LookFor } from './sighting.ts';
import { searchSsdp } from './ssdp.ts';

const ROUND_MS = 5 * 60_000;
/** Multicast gets lost on Wi-Fi, so each round asks more than once. */
const REPEATS_MS = [0, 1_500, 6_000];
/** SSDP devices that miss this many rounds are gone. */
const SSDP_MISSES = 3;
/** The least time between asking for the same service's records. */
const ASK_AGAIN_MS = 10_000;

if (!process.send) {
  console.error('This must be started by the Enlighten server');
  process.exit(1);
}
const send = (report: DiscoveryReport) => {
  if (process.connected) process.send?.(report);
};

let lookFor: LookFor = { mdns: [], ssdp: [] };
let mdns: MulticastDns | undefined;
const askedAt = new Map<string, number>();

const cache = new MdnsCache({
  report: (sighting) => send({ t: 'seen', sighting }),
  gone: (key) => send({ t: 'gone', key }),
  ask: (fqdn, host) => {
    const now = Date.now();
    if (now - (askedAt.get(fqdn) ?? 0) < ASK_AGAIN_MS) return;
    askedAt.set(fqdn, now);
    mdns?.query([
      { name: fqdn, type: 'SRV' },
      { name: fqdn, type: 'TXT' },
      ...(host ? [{ name: host, type: 'A' }] : []),
    ]);
  },
  networks: localNetworks,
});

/** Open the mDNS socket if it isn't. A failed one is tried again next round. */
function open(): void {
  if (mdns) return;
  const opened = openMdns();
  mdns = opened;
  opened.on('response', (packet, sender) => cache.receive(packet, sender.address));
  opened.on('ready', () => send({ t: 'problem', source: 'mdns' }));
  opened.on('error', (error) => {
    send({ t: 'problem', source: 'mdns', message: error.message });
    if (mdns === opened) mdns = undefined;
    opened.destroy();
  });
}

const missed = new Map<string, number>();
let ssdpBusy = false;
async function ssdpRound(): Promise<void> {
  if (ssdpBusy) return;
  ssdpBusy = true;
  try {
    const found = await searchSsdp(lookFor.ssdp);
    send({ t: 'problem', source: 'ssdp' });
    for (const sighting of found) {
      missed.set(sighting.key, -1);
      send({ t: 'seen', sighting });
    }
    for (const [key, count] of missed) {
      if (count + 1 >= SSDP_MISSES) {
        missed.delete(key);
        send({ t: 'gone', key });
      } else missed.set(key, count + 1);
    }
  } catch (error) {
    send({ t: 'problem', source: 'ssdp', message: (error as Error).message });
  } finally {
    ssdpBusy = false;
  }
}

let repeats: NodeJS.Timeout[] = [];
function search(): void {
  repeats.forEach(clearTimeout);
  cache.sweep();
  if (askedAt.size > 1_000) askedAt.clear();
  open();
  repeats = REPEATS_MS.map((delay) =>
    setTimeout(() => {
      const questions = cache.questions.map((name) => ({ name, type: 'PTR' }));
      if (questions.length > 0) mdns?.query(questions);
    }, delay),
  );
  void ssdpRound();
}

setInterval(search, ROUND_MS);
process.on('message', (request: DiscoveryRequest) => {
  if (request.t === 'look-for') {
    lookFor = request.lookFor;
    cache.setTypes(lookFor.mdns);
  }
  search();
});
process.on('disconnect', () => process.exit(0));
