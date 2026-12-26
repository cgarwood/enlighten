/**
 * Finding devices on the network. A driver's manifest says how its device announces itself
 * (`DiscoveryRule`); the server listens and matches. See docs/driver-interface.md, "Discovery".
 */

/** A service announced over mDNS (also called Bonjour or zeroconf). Every part given must match. */
export interface MdnsMatch {
  /** The service type without underscores: "blackmagic" for `_blackmagic._tcp`. */
  type: string;
  /** Default `tcp`. */
  protocol?: 'tcp' | 'udp';
  /** The announced name; `*` stands for anything. Upper and lower case are the same. */
  name?: string;
  /** Values in its TXT record, matched like `name`. */
  txt?: Record<string, string>;
  port?: number;
}

/** A device that answers an SSDP (UPnP) search. */
export interface SsdpMatch {
  /** The search target, e.g. "roku:ecp". */
  st: string;
}

/**
 * Text with placeholders filled in from the announcement: `{address}`, `{port}`, `{host}`,
 * `{name}`, `{usn}` (SSDP) and `{txt.<key>}`. In a list, the first one whose placeholders all have
 * a value is used. A setting that is only `{port}` becomes a number.
 */
export type DiscoveryTemplate = string | string[];

/** How a driver's device is recognised on the network, and what that fills in. */
export type DiscoveryRule = ({ mdns: MdnsMatch } | { ssdp: SsdpMatch }) & {
  /**
   * What stays the same when the device's address or name changes, such as a serial number. Leave
   * it out if nothing announced does: the device is then only known by its address.
   */
  id?: DiscoveryTemplate;
  /** What to call it. Default: the announced name. */
  name?: DiscoveryTemplate;
  /** The settings it fills in, by id. */
  config: Record<string, DiscoveryTemplate>;
};

/** A driver that can control a device that was found. */
export interface DiscoveryOption {
  driverId: string;
  driverName: string;
  /** Settings for the new device's form. */
  config: Record<string, string | number>;
}

/** A device that was found and isn't set up yet. */
export interface DiscoveredDevice {
  key: string;
  name: string;
  address: string;
  /** What can control it, the best choice first. Never empty. */
  options: DiscoveryOption[];
}

/** A device that can't be reached, and was seen at another address. */
export interface MovedDevice {
  deviceId: string;
  label: string;
  address: string;
  /** The settings to change. */
  config: Record<string, string | number>;
}

/** `GET /api/discovery`. */
export interface DiscoveryStatus {
  /** False when the server was started without discovery (`ENLIGHTEN_DISCOVERY=false`). */
  available: boolean;
  enabled: boolean;
  /** Why it isn't working, or only in part. */
  problem?: string;
  found: DiscoveredDevice[];
  moved: MovedDevice[];
  /** Those an admin chose not to be offered, whether or not they are there now. */
  ignored: { key: string; name: string }[];
}
