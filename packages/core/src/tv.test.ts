import { describe, expect, it } from 'vitest';
import { validateActionParams, validateCapabilityMeta } from './capabilities.ts';
import { validateLocalEntityDefinition } from './entity.ts';
import { tvEntities, tvInputId } from './tv.ts';

describe('TV layout', () => {
  it('normalizes what TVs call their inputs to shared ids', () => {
    expect(tvInputId('HDMI 2')).toBe('hdmi2');
    expect(tvInputId('HDMI-3')).toBe('hdmi3');
    expect(tvInputId('hdmi')).toBe('hdmi1');
    expect(tvInputId('COMP')).toBe('component1');
    expect(tvInputId('AV')).toBe('av1');
    expect(tvInputId('Antenna')).toBe('tuner');
    expect(tvInputId('Live TV')).toBe('tuner');
    expect(tvInputId('DisplayPort 1')).toBe('displayport1');
    expect(tvInputId('Stage Left!')).toBe('stage-left');
    expect(tvInputId('***')).toBe('input');
  });

  it('builds valid entities, with volume apart from power', () => {
    const entities = tvEntities({
      remoteKeys: ['home', 'volume-up'],
      volume: { level: true, mute: true },
      apps: true,
    });
    expect(entities.map((e) => [e.key, Object.keys(e.capabilities)])).toEqual([
      ['tv', ['power', 'source-select', 'remote']],
      ['volume', ['level', 'mute']],
      ['apps', ['source-select']],
    ]);
    for (const entity of entities) expect(validateLocalEntityDefinition(entity).ok).toBe(true);
    expect(tvEntities({ power: false, inputs: false }).length).toBe(0);
  });

  it('checks remote keys and repeats', () => {
    expect(validateActionParams('remote', 'press', { key: 'find-remote', repeat: 3 }).ok).toBe(
      true,
    );
    expect(validateActionParams('remote', 'press', { key: 'Home' }).ok).toBe(false);
    expect(validateActionParams('remote', 'press', { key: 'up', repeat: 99 }).ok).toBe(false);
    expect(validateCapabilityMeta('remote', { keys: ['home', 'BAD KEY'] }).ok).toBe(false);
  });
});
