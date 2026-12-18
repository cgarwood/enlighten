import { describe, expect, it } from 'vitest';
import { compileFilter, parsePatterns } from './filter.ts';

describe('entity filter', () => {
  it('splits patterns on commas, spaces and new lines', () => {
    expect(parsePatterns(' light.*, switch.nx_wing\nSensor.A ')).toEqual([
      'light.*',
      'switch.nx_wing',
      'sensor.a',
    ]);
  });

  it('includes everything when no pattern or label is given', () => {
    const filter = compileFilter({ include: '', exclude: '', labelIds: [] });
    expect(filter('light.anything', [])).toBe(true);
  });

  it('matches globs, and nothing else', () => {
    const filter = compileFilter({
      include: 'light.stage_*, switch.nx_wing',
      exclude: '',
      labelIds: [],
    });
    expect(filter('light.stage_wash', [])).toBe(true);
    expect(filter('switch.nx_wing', [])).toBe(true);
    expect(filter('switch.nx_wing_2', [])).toBe(false);
    expect(filter('light.lobby', [])).toBe(false);
  });

  it('treats dots in a pattern literally', () => {
    const filter = compileFilter({ include: 'light.a', exclude: '', labelIds: [] });
    expect(filter('lightxa', [])).toBe(false);
  });

  it('includes entities with the label, alongside the patterns', () => {
    const filter = compileFilter({ include: 'light.*', exclude: '', labelIds: ['enlighten'] });
    expect(filter('switch.plug', ['enlighten'])).toBe(true);
    expect(filter('switch.other', ['other'])).toBe(false);
    expect(filter('light.x', [])).toBe(true);
  });

  it('lets exclusions win', () => {
    const filter = compileFilter({ include: 'light.*', exclude: 'light.*_test', labelIds: [] });
    expect(filter('light.wash_test', [])).toBe(false);
    expect(compileFilter({ include: '', exclude: 'sensor.*', labelIds: [] })('sensor.a', [])).toBe(
      false,
    );
  });
});
