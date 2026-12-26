/** What the discovery process tells the server, and what it is told to look for. */

/** A service or device heard on the network. Everything in it came from there: don't trust it. */
export interface Sighting {
  /** Stays the same while it is there: the mDNS service's full name, or the SSDP USN. */
  key: string;
  source: 'mdns' | 'ssdp';
  /** What was looked for: "blackmagic.tcp", or the SSDP search target. */
  service: string;
  name: string;
  /** Its host name, for mDNS, e.g. "atem.local". */
  host: string;
  port: number;
  /** Its IPv4 addresses, the one most likely to be reachable first. Never empty. */
  addresses: string[];
  /** The TXT record, with lower-case keys. */
  txt: Record<string, string>;
}

export interface LookFor {
  /** mDNS service types, as "blackmagic.tcp". */
  mdns: string[];
  /** SSDP search targets. */
  ssdp: string[];
}

/** Server → discovery process. */
export type DiscoveryRequest = { t: 'look-for'; lookFor: LookFor } | { t: 'search' };

/** Discovery process → server. */
export type DiscoveryReport =
  | { t: 'seen'; sighting: Sighting }
  | { t: 'gone'; key: string }
  /** What is wrong now; without text, nothing any more. */
  | { t: 'problem'; source: 'mdns' | 'ssdp'; message?: string };
