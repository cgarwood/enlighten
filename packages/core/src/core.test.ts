import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  clockValueAt,
  defaultConfig,
  makeEntityId,
  parseEntityId,
  slugify,
  validateActionParams,
  validateCapabilityState,
  validateConfig,
  validateConfigFields,
  validateLocalEntityDefinition,
  ClientMessage,
  type Command,
  type ConfigField,
  type LocalCommand,
} from './index.ts';

describe('entity ids', () => {
  it('round-trips site/room/device/entity', () => {
    const id = makeEntityId({
      site: 'example-church',
      room: 'main-room',
      device: 'k3x9',
      entity: 'ch1',
    });
    expect(id).toBe('example-church/main-room/k3x9/ch1');
    expect(parseEntityId(id)).toEqual({
      site: 'example-church',
      room: 'main-room',
      device: 'k3x9',
      entity: 'ch1',
    });
  });

  it('rejects malformed ids', () => {
    expect(parseEntityId('a/b/c')).toBeNull();
    expect(parseEntityId('a/b/c/D')).toBeNull();
    expect(() => makeEntityId({ site: 'a', room: 'b', device: 'c/d', entity: 'e' })).toThrow();
  });

  it('slugifies display names', () => {
    expect(slugify('Example Church')).toBe('example-church');
    expect(slugify('  Main Room!  ')).toBe('main-room');
    expect(slugify('Café')).toBe('cafe');
    expect(slugify('***')).toBe('unnamed');
  });
});

describe('capabilities', () => {
  it('validates state', () => {
    expect(validateCapabilityState('level', { value: 0.5 }).ok).toBe(true);
    expect(validateCapabilityState('level', { value: 1.5 }).ok).toBe(false);
    expect(validateCapabilityState('power', { state: 'turning-on' }).ok).toBe(true);
    expect(validateCapabilityState('power', { state: 'warming' }).ok).toBe(false);
    expect(validateCapabilityState('trigger', {}).ok).toBe(false);
  });

  it('validates action params, treating missing params as empty', () => {
    expect(validateActionParams('mute', 'toggle', undefined).ok).toBe(true);
    expect(validateActionParams('mute', 'set', { muted: true }).ok).toBe(true);
    expect(validateActionParams('mute', 'set', { muted: 'yes' }).ok).toBe(false);
    expect(validateActionParams('mute', 'explode', {}).ok).toBe(false);
    expect(validateActionParams('trigger', 'fire', { extra: 1 }).ok).toBe(false);
  });

  it('checks checklists: ticks, sections and actions', () => {
    const state = {
      items: [
        { id: 'a', done: true, at: 1, by: 'Booth' },
        { id: 'b', done: false },
      ],
      done: 1,
      total: 2,
      complete: false,
    };
    expect(validateCapabilityState('checklist', state).ok).toBe(true);
    expect(validateCapabilityState('checklist', { ...state, complete: 'no' }).ok).toBe(false);
    expect(validateActionParams('checklist', 'check', { item: 'a' }).ok).toBe(true);
    expect(validateActionParams('checklist', 'uncheck', { item: 'Not An Id' }).ok).toBe(false);
    expect(validateActionParams('checklist', 'reset', undefined).ok).toBe(true);
    const definition = {
      key: 'checklist.x',
      name: 'X',
      capabilities: {
        checklist: { sections: [{ title: 'Stage', items: [{ id: 'a', title: 'A', auto: true }] }] },
      },
    };
    expect(validateLocalEntityDefinition(definition).ok).toBe(true);
  });

  it('predicts a clock from its reference point', () => {
    const countdown = { kind: 'countdown', ms: 60_000, at: 1_000, rate: -1 } as const;
    expect(clockValueAt(countdown, 11_000)).toBe(50_000);
    expect(clockValueAt({ ...countdown, rate: 0 }, 11_000)).toBe(60_000);
  });

  it('validates entity definitions including capability metadata', () => {
    const good = validateLocalEntityDefinition({
      key: 'ch1',
      name: 'Channel 1',
      capabilities: { level: { hasDb: true }, mute: {} },
    });
    expect(good.ok).toBe(true);

    const unknownCap = validateLocalEntityDefinition({
      key: 'ch1',
      name: 'Channel 1',
      capabilities: { volume: {} },
    });
    expect(unknownCap).toMatchObject({ ok: false });

    const badKey = validateLocalEntityDefinition({
      key: 'Ch 1',
      name: 'Channel 1',
      capabilities: { mute: {} },
    });
    expect(badKey.ok).toBe(false);

    const empty = validateLocalEntityDefinition({ key: 'x', name: 'X', capabilities: {} });
    expect(empty.ok).toBe(false);
  });

  it("keeps an entity's colour and picture, refusing malformed ones", () => {
    const base = { key: 'macro-1', name: 'Walk-in', capabilities: { trigger: {} } };
    const styled = validateLocalEntityDefinition({
      ...base,
      color: '#0EA5E9',
      image: 'macro/ABC-1/3f2a',
    });
    expect(styled).toEqual({
      ok: true,
      value: { ...base, color: '#0ea5e9', image: 'macro/ABC-1/3f2a' },
    });
    expect(validateLocalEntityDefinition({ ...base, color: 'blue' }).ok).toBe(false);
    expect(validateLocalEntityDefinition({ ...base, image: '../secret' }).ok).toBe(false);
  });

  it('types commands as a precise union', () => {
    expectTypeOf<Extract<Command, { capability: 'level' }>['params']>().toEqualTypeOf<{
      value: number;
    }>();
    expectTypeOf<Extract<LocalCommand, { capability: 'clock'; action: 'setDuration' }>>()
      .toHaveProperty('params')
      .toEqualTypeOf<{ ms: number }>();
    // Capabilities without actions contribute no commands.
    expectTypeOf<Extract<Command, { capability: 'status' }>>().toBeNever();
  });
});

describe('config fields', () => {
  const fields: ConfigField[] = [
    { type: 'static-text', id: 'info', label: 'Info', value: 'Connects over TCP' },
    { type: 'textinput', id: 'host', label: 'Host', minLength: 1, regex: '/^[\\w.-]+$/' },
    { type: 'number', id: 'port', label: 'Port', default: 9990, min: 1, max: 65535 },
    { type: 'checkbox', id: 'verbose', label: 'Verbose', default: false },
    {
      type: 'dropdown',
      id: 'model',
      label: 'Model',
      default: 'small',
      choices: [
        { id: 'small', label: 'Small' },
        { id: 'large', label: 'Large' },
      ],
    },
    { type: 'secret-text', id: 'password', label: 'Password' },
  ];

  it('fills defaults and separates secrets', () => {
    expect(defaultConfig(fields)).toEqual({
      config: { port: 9990, verbose: false, model: 'small' },
      secrets: {},
    });
    const result = validateConfig(fields, { host: '10.0.0.5', extra: 1 }, { password: 'pw' });
    expect(result).toEqual({
      ok: true,
      value: {
        config: { host: '10.0.0.5', port: 9990, verbose: false, model: 'small' },
        secrets: { password: 'pw' },
      },
    });
  });

  it('reports a message per invalid field', () => {
    const result = validateConfig(fields, { host: 'bad host', port: 70000, model: 'huge' });
    expect(result).toEqual({
      ok: false,
      errors: {
        host: 'is not in the expected format',
        port: 'must be between 1 and 65535',
        model: 'is not one of the choices',
      },
    });
    expect(validateConfig(fields, {})).toMatchObject({
      ok: false,
      errors: { host: 'is required' },
    });
  });
});

describe('protocol', () => {
  it('accepts well-formed client messages and rejects others', () => {
    expect(
      ClientMessage.safeParse({
        type: 'command',
        id: 'c1',
        command: { entityId: 'a/b/c/d', capability: 'mute', action: 'toggle' },
      }).success,
    ).toBe(true);
    expect(ClientMessage.safeParse({ type: 'subscribe', entities: '*' }).success).toBe(true);
    expect(ClientMessage.safeParse({ type: 'subscribe', entities: 'all' }).success).toBe(false);
    expect(ClientMessage.safeParse({ type: 'nope' }).success).toBe(false);
    expect(
      ClientMessage.safeParse({ type: 'telemetry-subscribe', entities: [], maxRateHz: 500 })
        .success,
    ).toBe(false);
  });
});

describe('validateConfigFields', () => {
  const host = { type: 'textinput', id: 'host', label: 'Host', regex: '/^a+$/' };

  it('keeps a good form and drops properties it does not know', () => {
    expect(validateConfigFields([{ ...host, isVisibleExpression: 'true' }])).toEqual({
      ok: true,
      value: [host],
    });
  });

  it.each([
    ['not a list', {}],
    ['an unknown type', [{ type: 'bonjour-device', id: 'a', label: 'A' }]],
    ['a repeated id', [host, host]],
    ['a pattern that does not compile', [{ ...host, regex: '/(/' }]],
    ['an unusable id', [{ ...host, id: '__proto__' }]],
  ])('refuses %s', (_what, form) => {
    expect(validateConfigFields(form).ok).toBe(false);
  });
});
