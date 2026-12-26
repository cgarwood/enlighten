/** Matches what was heard on the network against the drivers' discovery rules. */
import type { DiscoveryRule, DiscoveryTemplate, DriverManifest } from '@enlighten/core';
import type { LookFor, Sighting } from './sighting.ts';

/** A driver that can control what was heard. */
export interface Match {
  driverId: string;
  driverName: string;
  /** What stays the same when it moves, if it announces anything like that. */
  id?: string;
  name: string;
  config: Record<string, string | number>;
}

const serviceOf = (rule: DiscoveryRule) =>
  'mdns' in rule ? `${rule.mdns.type}.${rule.mdns.protocol ?? 'tcp'}`.toLowerCase() : rule.ssdp.st;

/** Everything the drivers' rules need. */
export function lookForAll(manifests: DriverManifest[]): LookFor {
  const lookFor = { mdns: new Set<string>(), ssdp: new Set<string>() };
  for (const rule of manifests.flatMap((m) => m.discovery ?? [])) {
    lookFor['mdns' in rule ? 'mdns' : 'ssdp'].add(serviceOf(rule));
  }
  return { mdns: [...lookFor.mdns].sort(), ssdp: [...lookFor.ssdp].sort() };
}

/** Whether text fits a pattern, in which `*` stands for anything. Case doesn't matter. */
export function fits(pattern: string, text: string): boolean {
  // Piece by piece rather than with a regular expression, which hostile text could make slow.
  const [first = '', ...rest] = pattern.toLowerCase().split('*');
  const value = text.toLowerCase();
  if (rest.length === 0) return value === first;
  if (!value.startsWith(first)) return false;
  const last = rest.pop()!;
  let at = first.length;
  for (const piece of rest) {
    const found = value.indexOf(piece, at);
    if (found < 0) return false;
    at = found + piece.length;
  }
  return value.length - last.length >= at && value.endsWith(last);
}

function applies(rule: DiscoveryRule, sighting: Sighting): boolean {
  if (sighting.source !== ('mdns' in rule ? 'mdns' : 'ssdp')) return false;
  if (sighting.service !== serviceOf(rule)) return false;
  if (!('mdns' in rule)) return true;
  const { name, port, txt = {} } = rule.mdns;
  if (name !== undefined && !fits(name, sighting.name)) return false;
  if (port !== undefined && port !== sighting.port) return false;
  return Object.entries(txt).every(([key, pattern]) => {
    const value = sighting.txt[key.toLowerCase()];
    return value !== undefined && fits(pattern, value);
  });
}

function valueOf(placeholder: string, sighting: Sighting): string | undefined {
  if (placeholder.startsWith('txt.')) return sighting.txt[placeholder.slice(4).toLowerCase()];
  switch (placeholder) {
    case 'address':
      return sighting.addresses[0];
    case 'port':
      return String(sighting.port);
    case 'host':
      return sighting.host;
    case 'name':
      return sighting.name;
    case 'usn':
      return sighting.txt.usn;
    default:
      return undefined;
  }
}

/** Fill in a template; undefined if something it needs wasn't announced. */
export function fill(template: DiscoveryTemplate, sighting: Sighting): string | undefined {
  for (const text of Array.isArray(template) ? template : [template]) {
    let complete = true;
    const filled = text.replace(/\{([^{}]+)\}/g, (_, placeholder: string) => {
      const value = valueOf(placeholder, sighting);
      if (!value) complete = false;
      return value ?? '';
    });
    if (complete) return filled;
  }
  return undefined;
}

/** The first rule of a driver that matches, filled in. */
export function matchDriver(manifest: DriverManifest, sighting: Sighting): Match | undefined {
  for (const rule of manifest.discovery ?? []) {
    if (!applies(rule, sighting)) continue;
    const config: Match['config'] = {};
    let complete = true;
    for (const [field, template] of Object.entries(rule.config)) {
      const value = fill(template, sighting);
      if (value === undefined) complete = false;
      else config[field] = template === '{port}' ? Number(value) : value;
    }
    if (!complete) continue;
    const id = rule.id === undefined ? undefined : fill(rule.id, sighting)?.toLowerCase();
    const name = (fill(rule.name ?? '{name}', sighting) ?? '').trim().slice(0, 200);
    return {
      driverId: manifest.id,
      driverName: manifest.name,
      ...(id ? { id } : {}),
      name: name || manifest.name,
      config,
    };
  }
  return undefined;
}

/** The host in an address, "host:port" or URL, in lower case. */
export function hostOf(value: string): string {
  const text = value.trim().toLowerCase();
  if (text.includes('://')) return URL.canParse(text) ? new URL(text).hostname : '';
  return text.replace(/:\d+$/, '').replace(/\.$/, '');
}
