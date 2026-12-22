/**
 * Installs a Companion module from the .tgz file its developers publish, into the folder of
 * modules the server reads at start. Nothing in the file is run here.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import * as tar from 'tar';
import { readModule, type CompanionModule } from '@enlighten/driver-companion-module/manifest';

/** Unpacked, a module can't be larger than this: a small file can hold a lot of nothing. */
const MAX_UNPACKED_BYTES = 1024 * 1024 * 1024;

export async function installModule(file: string, modulesDir: string): Promise<CompanionModule> {
  mkdirSync(modulesDir, { recursive: true });
  // A name starting with a dot, so that a server starting now doesn't take it for a module.
  const unpacked = mkdtempSync(path.join(modulesDir, '.installing-'));
  let size = 0;
  try {
    await tar
      .extract({
        file,
        cwd: unpacked,
        filter: (_path, entry) => {
          size += entry.size ?? 0;
          // A link could lead out of the folder.
          const isLink =
            'type' in entry && (entry.type === 'SymbolicLink' || entry.type === 'Link');
          return !isLink && size <= MAX_UNPACKED_BYTES;
        },
      })
      .catch((error: Error & { code?: string }) => {
        // Anything else, such as a full disk, is not the file's fault.
        if (!/^(TAR_|Z_)/.test(error.code ?? '')) throw error;
        throw new Error('It is not a .tgz package, or it is damaged');
      });
    if (size > MAX_UNPACKED_BYTES) throw new Error('It is too large');
    // Modules are packed inside one folder, whose name varies.
    const [first, ...others] = readdirSync(unpacked);
    const folder = first && others.length === 0 ? path.join(unpacked, first) : unpacked;
    const { id, version } = readModule(folder);

    const target = path.join(modulesDir, id);
    if (existsSync(target)) {
      const installed = readModule(target).version;
      throw new Error(
        installed === version
          ? `Version ${version} of ${id} is already installed`
          : `Version ${installed} of ${id} is installed. Another version can give actions and options a different meaning, so replace it by hand: check what uses it, disable its devices, delete ${target}, install this one and enable them again`,
      );
    }
    renameSync(folder, target);
    return readModule(target);
  } finally {
    rmSync(unpacked, { recursive: true, force: true });
  }
}
