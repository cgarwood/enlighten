import { describe, expect, it } from 'vitest';
import { Trigger } from '@enlighten/core/automation';
import { suggest } from './complete.ts';

const refs = [
  { ref: 'vip1', id: 's/r/mixer/vip1', name: 'VIP 1', capabilities: ['level'] },
  {
    ref: 'scene.walk_in',
    id: 's/r/enlighten/scene.walk_in',
    name: 'Walk-in',
    capabilities: ['trigger'],
  },
];
const labels = (before: string, above: string[] = []) =>
  suggest(before, above, refs)?.options.map((o) => o.label);
const ENTITIES = ['vip1', 'scene.walk_in'];

describe('suggest', () => {
  it('offers entities wherever config names one', () => {
    expect(suggest('    entity: vi', [], refs)).toMatchObject({ typed: 2 });
    expect(labels('    entity: ')).toEqual(ENTITIES);
    expect(labels('    target: { entity: ')).toEqual(ENTITIES);
    expect(labels('    entity: [vip1, ')).toEqual(ENTITIES);
    expect(labels('      - vi', ['  - trigger: state', '    entity:', '      - vip2'])).toEqual(
      ENTITIES,
    );
    expect(labels('- ', ['allow:'])).toEqual(ENTITIES);
    expect(labels(`  value: "{{ state('`)).toEqual(ENTITIES);
    expect(labels('  - scene: ')).toEqual(['scene.walk_in']);
  });

  it('offers actions, triggers and conditions', () => {
    expect(labels('  - action: sw')).toContain('switch.set');
    expect(labels('  - trigger: ')).toContain('numeric_state');
    expect(labels('  - condition: ')).toContain('and');
    const known = Trigger.options.map((o) => o.shape.trigger.value).sort();
    expect(labels('  - trigger: ')?.sort()).toEqual(known);
  });

  it('stays quiet elsewhere', () => {
    for (const line of ['alias: ', 'ent', '# entity: ', '  - ', 'entity:', '    entity: vip1 ']) {
      expect(labels(line, ['actions:']), line).toBeUndefined();
    }
  });
});
