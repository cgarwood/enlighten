/**
 * Runs a Bitfocus Companion module as an Enlighten driver. One driver serves every module: the
 * server names the module's folder in the URL it loads this file by (`?module=<folder>`).
 */
import { defineDriver } from '@enlighten/core';
import { moduleDriver } from './driver.ts';
import { readModule } from './manifest.ts';

const folder = new URL(import.meta.url).searchParams.get('module');
if (!folder) throw new Error('No module folder was given');

export default defineDriver(moduleDriver(readModule(folder)));
