/**
 * Reads installed Companion modules and describes each to the server as a driver. Nothing of a
 * module's code is run here.
 */
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { DiscoveryRule, DriverManifest } from '@enlighten/core';

const ModuleManifest = z.object({
  /** Absent in API 1.x; `surface` modules (Stream Decks and the like) are something else. */
  type: z.string().optional(),
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'is not a usable id'),
  name: z.string().min(1),
  version: z.string().min(1),
  manufacturer: z.string().optional(),
  products: z.array(z.string()).optional(),
  keywords: z.array(z.string()).optional().catch(undefined),
  // Read apart (`discoveryRules`): a mistake in it is no reason to refuse the module.
  bonjourQueries: z.unknown().optional(),
  runtime: z.object({
    api: z.literal('nodejs-ipc'),
    apiVersion: z.string(),
    entrypoint: z.string(),
    permissions: z.record(z.string(), z.unknown()).optional(),
  }),
});

const BonjourQuery = z.object({
  type: z.string().regex(/^[a-z0-9_-]{1,63}$/i),
  protocol: z.enum(['tcp', 'udp']),
  port: z.number().optional(),
  txt: z.record(z.string(), z.string()).optional(),
});

/**
 * How the module's device is found on the network. Each query belongs to the `bonjour-device`
 * setting of the same name, which takes "address:port".
 */
function discoveryRules(queries: unknown): DiscoveryRule[] {
  if (typeof queries !== 'object' || queries === null) return [];
  return Object.entries(queries).flatMap(([field, value]) =>
    [value].flat().flatMap((query): DiscoveryRule[] => {
      const { data } = BonjourQuery.safeParse(query);
      if (!data) return [];
      const { type, protocol, port, txt } = data;
      return [
        {
          mdns: {
            type: type.toLowerCase(),
            protocol,
            ...(port === undefined ? {} : { port }),
            ...(txt ? { txt } : {}),
          },
          config: { [field]: '{address}:{port}' },
        },
      ];
    }),
  );
}

export interface CompanionModule {
  id: string;
  name: string;
  version: string;
  manufacturer?: string;
  /** Words to find it by, besides its name. */
  keywords: string[];
  apiVersion: string;
  /** 1.x modules run by themselves; 2.x ones need `runner-v2.ts`. */
  generation: 1 | 2;
  /** The module's own folder, and the script in it to run. Both real paths. */
  dir: string;
  entry: string;
  /** What the module asks to be allowed besides the network and its own files. */
  permissions: string[];
  /** How its device announces itself on the network, if the module says. */
  discovery: DiscoveryRule[];
}

/** Read the module in a folder. Throws an error an admin can read. */
export function readModule(folder: string): CompanionModule {
  const file = path.join(folder, 'companion', 'manifest.json');
  if (!existsSync(file))
    throw new Error('It is not a Companion module: no companion/manifest.json');
  const parsed = ModuleManifest.safeParse(JSON.parse(readFileSync(file, 'utf8')));
  if (!parsed.success) {
    throw new Error(`Its manifest is not usable: ${z.prettifyError(parsed.error)}`);
  }
  const { data } = parsed;
  if (data.type !== undefined && data.type !== 'connection') {
    throw new Error(`It is a ${data.type} module; only connection modules can be used`);
  }
  const { apiVersion } = data.runtime;
  const [major, minor] = apiVersion.split('.').map(Number);
  // The highest 2.x that @companion-module/host 1.2 knows.
  if (!(major === 1 || (major === 2 && minor! <= 2))) {
    throw new Error(
      `It needs version ${apiVersion} of Companion's module API, which is not supported`,
    );
  }

  const dir = realpathSync(folder);
  const entryPath = path.resolve(dir, 'companion', data.runtime.entrypoint);
  if (!existsSync(entryPath)) throw new Error('Its program file is missing');
  const entry = realpathSync(entryPath);
  if (!entry.startsWith(dir + path.sep)) throw new Error('Its program file is outside its folder');

  const products = data.products?.filter(Boolean).join(', ');
  return {
    id: data.id,
    name: [data.manufacturer, products].filter(Boolean).join(' ') || data.name,
    version: data.version,
    ...(data.manufacturer ? { manufacturer: data.manufacturer } : {}),
    keywords: [data.name, ...(data.keywords ?? [])].filter(Boolean),
    apiVersion,
    generation: major as 1 | 2,
    dir,
    entry,
    permissions: Object.entries(data.runtime.permissions ?? {})
      .filter(([, wanted]) => wanted === true)
      .map(([name]) => name),
    discovery: discoveryRules(data.bonjourQueries),
  };
}

/** The module as a driver. */
export function driverManifest(module: CompanionModule): DriverManifest {
  return {
    id: `companion-module-${module.id}`,
    name: `${module.name} (Companion module)`,
    version: module.version,
    ...(module.manufacturer ? { manufacturer: module.manufacturer } : {}),
    keywords: module.keywords,
    description:
      `Runs version ${module.version} of the Bitfocus Companion module “${module.id}”. ` +
      'It has not been tested with Enlighten.',
    configFields: [],
    ...(module.discovery.length > 0 ? { discovery: module.discovery } : {}),
    dynamicConfig: true,
    managesConnection: true,
  };
}

/** The modules in a folder of modules, and what is wrong with those that can't be used. */
export function installedModules(folder: string): {
  modules: CompanionModule[];
  problems: string[];
} {
  const modules: CompanionModule[] = [];
  const problems: string[] = [];
  const entries = existsSync(folder) ? readdirSync(folder, { withFileTypes: true }) : [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    try {
      const module = readModule(path.join(folder, entry.name));
      if (modules.some((m) => m.id === module.id)) throw new Error('It is installed twice');
      modules.push(module);
    } catch (error) {
      problems.push(`${entry.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { modules, problems };
}
