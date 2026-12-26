/**
 * Puts mDNS answers together into services. An answer may come in several packets, and is heard
 * more than once: a computer with several network adapters announces itself on each with that
 * adapter's address, and routers repeat announcements. So addresses are gathered over a while.
 */
import { rankAddresses, type LocalNetwork } from './addresses.ts';
import type { Sighting } from './sighting.ts';

/** A record as dns-packet decodes it. */
export interface DnsRecord {
  name: string;
  type: string;
  ttl?: number;
  data?: unknown;
}
export interface DnsAnswer {
  answers?: DnsRecord[];
  additionals?: DnsRecord[];
}

/** Addresses heard this long before the newest one still count; older ones have been replaced. */
const ADDRESS_WINDOW_MS = 60_000;
/** A service not heard of for this long is gone. Services are asked for every five minutes. */
export const GONE_AFTER_MS = 17 * 60_000;
/** Anyone on the network can send announcements, so there is a limit to what is kept. */
const MAX_SERVICES = 500;
const MAX_ADDRESSES = 1_000;
const MAX_TXT_KEYS = 60;
const MAX_TXT_LENGTH = 1_000;

interface Service {
  service: string;
  fqdn: string;
  /** The announced name: the full name without the service type. */
  name: string;
  heardAt: number;
  srv?: { host: string; port: number };
  txt: Record<string, string>;
  /** Senders of its records. */
  from: Set<string>;
  /** What was last reported, as JSON. */
  reported?: string;
}

export interface MdnsCacheOptions {
  report: (sighting: Sighting) => void;
  gone: (key: string) => void;
  /** Ask for the records of a service that was named without them. */
  ask: (fqdn: string, host: string | undefined) => void;
  networks: () => LocalNetwork[];
  now?: () => number;
}

const lower = (name: string) => name.toLowerCase().replace(/\.$/, '');

export class MdnsCache {
  readonly #options: MdnsCacheOptions;
  readonly #now: () => number;
  /** "_blackmagic._tcp.local" → "blackmagic.tcp". */
  #types = new Map<string, string>();
  readonly #services = new Map<string, Service>();
  /** Addresses by host name, with when each was last heard. */
  readonly #addresses = new Map<string, Map<string, number>>();

  constructor(options: MdnsCacheOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
  }

  /** The DNS names to ask for. */
  get questions(): string[] {
    return [...this.#types.keys()];
  }

  /** What to look for, as "blackmagic.tcp". Services of other types are forgotten. */
  setTypes(types: string[]): void {
    this.#types = new Map(
      types.map((type) => {
        const dot = type.lastIndexOf('.');
        return [lower(`_${type.slice(0, dot)}._${type.slice(dot + 1)}.local`), type];
      }),
    );
    for (const [key, { service }] of this.#services) {
      if (!types.includes(service)) this.#remove(key);
    }
  }

  receive(packet: DnsAnswer, sender: string): void {
    const now = this.#now();
    const records = [...(packet.answers ?? []), ...(packet.additionals ?? [])].filter(
      (r) => typeof r?.name === 'string',
    );
    const touched = new Set<Service>();

    for (const { type, name, ttl, data } of records) {
      const service = type === 'PTR' ? this.#types.get(lower(name)) : undefined;
      if (!service || typeof data !== 'string') continue;
      const key = lower(data);
      if (!key.endsWith(`.${lower(name)}`)) continue;
      if (ttl === 0) {
        this.#remove(key);
        continue;
      }
      let known = this.#services.get(key);
      if (!known) {
        if (this.#services.size >= MAX_SERVICES) continue;
        const fqdn = data.replace(/\.$/, '');
        known = {
          service,
          fqdn,
          name: fqdn.slice(0, -lower(name).length - 1),
          heardAt: now,
          txt: {},
          from: new Set(),
        };
        this.#services.set(key, known);
      }
      known.heardAt = now;
      touched.add(known);
    }

    for (const { type, name, ttl, data } of records) {
      if (ttl === 0) continue;
      const service = this.#services.get(lower(name));
      if (!service) continue;
      if (type === 'SRV') {
        const { target, port } = (data ?? {}) as { target?: unknown; port?: unknown };
        if (typeof target !== 'string' || typeof port !== 'number') continue;
        service.srv = { host: lower(target), port };
      } else if (type === 'TXT') {
        service.txt = decodeTxt(data);
      } else continue;
      service.heardAt = now;
      touched.add(service);
    }

    for (const { type, name, ttl, data } of records) {
      if (type !== 'A' || typeof data !== 'string' || ttl === 0) continue;
      const host = lower(name);
      const users = [...this.#services.values()].filter((s) => s.srv?.host === host);
      if (users.length === 0) continue;
      let addresses = this.#addresses.get(host);
      if (!addresses) this.#addresses.set(host, (addresses = new Map()));
      if (addresses.size < MAX_ADDRESSES) addresses.set(data, now);
      for (const user of users) touched.add(user);
    }

    for (const service of touched) {
      if (service.from.size < MAX_ADDRESSES) service.from.add(sender);
      if (!this.#report(service)) this.#options.ask(service.fqdn, service.srv?.host);
    }
  }

  /** Forget what hasn't been heard of for long. Call it now and then. */
  sweep(): void {
    const now = this.#now();
    for (const [key, service] of this.#services) {
      if (now - service.heardAt > GONE_AFTER_MS) this.#remove(key);
    }
    const hosts = new Set([...this.#services.values()].map((s) => s.srv?.host));
    for (const host of this.#addresses.keys()) if (!hosts.has(host)) this.#addresses.delete(host);
  }

  /** Report a service if anything about it is new. False if its address isn't known yet. */
  #report(service: Service): boolean {
    const { srv } = service;
    const heard = srv && this.#addresses.get(srv.host);
    if (!srv || !heard) return false;
    const newest = Math.max(...heard.values());
    for (const [address, at] of heard) {
      if (newest - at > ADDRESS_WINDOW_MS) heard.delete(address);
    }
    const addresses = rankAddresses(heard.keys(), service.from, this.#options.networks());
    if (addresses.length === 0) return false;
    const sighting: Sighting = {
      key: lower(service.fqdn),
      source: 'mdns',
      service: service.service,
      name: service.name,
      host: srv.host,
      port: srv.port,
      addresses,
      txt: service.txt,
    };
    const text = JSON.stringify(sighting);
    if (text !== service.reported) {
      service.reported = text;
      this.#options.report(sighting);
    }
    return true;
  }

  #remove(key: string): void {
    const service = this.#services.get(key);
    this.#services.delete(key);
    if (service?.reported) this.#options.gone(key);
  }
}

/** `key=value` strings, as DNS-SD has them (RFC 6763): keys in any case, the first of each counts. */
export function decodeTxt(data: unknown): Record<string, string> {
  const txt = new Map<string, string>();
  for (const item of Array.isArray(data) ? data : [data]) {
    if (!(item instanceof Uint8Array) && typeof item !== 'string') continue;
    const text = Buffer.from(item as Uint8Array)
      .toString('utf8')
      .slice(0, MAX_TXT_LENGTH);
    const equals = text.indexOf('=');
    const key = (equals < 0 ? text : text.slice(0, equals)).toLowerCase();
    if (!key || key === '__proto__' || txt.has(key) || txt.size >= MAX_TXT_KEYS) continue;
    txt.set(key, equals < 0 ? '' : text.slice(equals + 1));
  }
  return Object.fromEntries(txt);
}
