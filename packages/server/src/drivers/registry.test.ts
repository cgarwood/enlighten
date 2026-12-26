import { expect, it } from 'vitest';
import { builtInDrivers } from './registry.ts';

it('lists every built-in driver in a category, except the simulator', () => {
  const without = builtInDrivers()
    .list()
    .filter((d) => !d.manifest.categories?.length);
  expect(without.map((d) => d.manifest.id)).toEqual(['simulator']);
});
