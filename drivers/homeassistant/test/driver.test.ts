/**
 * The driver against a fake Home Assistant (see fake-home-assistant.ts for what a fake can't
 * prove). Mapping details are tested in src/entities.test.ts; these tests cover the connection,
 * filtering, live updates and commands end to end.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  Availability,
  DriverContext,
  DriverInstance,
  LocalCommand,
  LocalEntityDefinition,
} from '@enlighten/core';
import { createHomeAssistantDriver } from '../src/index.ts';
import { FakeHomeAssistant } from './fake-home-assistant.ts';

function recordingContext() {
  const record = {
    entities: [] as LocalEntityDefinition[],
    setEntitiesCalls: 0,
    state: new Map<string, unknown>(),
    availability: new Map<string, Availability>(),
    statuses: [] as string[],
    lost: [] as string[],
  };
  const ctx: DriverContext = {
    deviceId: 'ha',
    log: () => {},
    updateStatus: (status, message) =>
      record.statuses.push(message ? `${status}: ${message}` : status),
    setEntities: (entities) => {
      record.entities = entities;
      record.setEntitiesCalls++;
    },
    updateState: (key, capability, state) => record.state.set(`${key} ${capability}`, state),
    setEntityAvailability: (key, availability) => record.availability.set(key, availability),
    publishTelemetry: () => {},
    emitEvent: () => {},
    connectionLost: (reason) => record.lost.push(reason),
  };
  return { ctx, record };
}

async function eventually(check: () => void, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      check();
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((r) => setTimeout(r, 10));
    }
  }
}

const keys = (entities: LocalEntityDefinition[]) => entities.map((e) => e.key);

describe('Home Assistant driver against a fake server', () => {
  let ha: FakeHomeAssistant;
  let driver: DriverInstance;
  let record: ReturnType<typeof recordingContext>['record'];

  const connect = async (config: Record<string, unknown> = {}, token = 'good-token') => {
    const { ctx, record: r } = recordingContext();
    record = r;
    driver = createHomeAssistantDriver({
      requestTimeoutMs: 500,
      pingIntervalMs: 200,
      registryDebounceMs: 20,
    }).create(ctx);
    await driver.init({ url: ha.url, include: '', exclude: '', label: '', ...config }, { token });
  };

  beforeEach(async () => {
    ha = new FakeHomeAssistant();
    await ha.ready();
    ha.setState('switch.nx_wing', 'off', { friendly_name: 'NX-Wing power' });
    ha.setState('light.stage_wash', 'on', {
      friendly_name: 'Stage wash',
      supported_color_modes: ['brightness'],
      brightness: 255,
    });
    ha.setState('sensor.auditorium_temp', '68', { unit_of_measurement: '°F' });
    ha.setState('camera.lobby', 'idle');
  });

  afterEach(async () => {
    await driver?.destroy();
    await ha.close();
  });

  it('publishes supported entities and their state', async () => {
    await connect();
    expect(keys(record.entities)).toEqual([
      'light.stage_wash',
      'sensor.auditorium_temp',
      'switch.nx_wing',
    ]);
    expect(record.state.get('switch.nx_wing switch')).toEqual({ on: false });
    expect(record.state.get('light.stage_wash level')).toEqual({ value: 1 });
    expect(record.state.get('sensor.auditorium_temp sensor')).toEqual({ value: 68 });
    expect(record.statuses).toContain('ok');
  });

  it('includes only what the filter allows', async () => {
    await connect({ include: 'light.*, switch.nx_wing', exclude: 'light.stage_*' });
    expect(keys(record.entities)).toEqual(['switch.nx_wing']);
  });

  it('warns when nothing matches the filter', async () => {
    await connect({ include: 'light.nothing' });
    expect(record.entities).toEqual([]);
    expect(record.statuses.at(-1)).toBe(
      'unknown_warning: No Home Assistant entities match the filter',
    );
  });

  it('reports a refused token as an authentication failure', async () => {
    await expect(connect({}, 'wrong')).rejects.toThrow(/Invalid access token/);
    expect(record.statuses).toEqual([
      'authentication_failure: Access token refused: Invalid access token',
    ]);
  });

  it('requires a token', async () => {
    await expect(connect({}, '')).rejects.toThrow(/access token is required/);
    expect(record.statuses).toEqual(['bad_config: An access token is required']);
  });

  it('follows state changes, and only sends what changed', async () => {
    await connect();
    const calls = record.setEntitiesCalls;
    record.state.clear();

    ha.setState('switch.nx_wing', 'on', { friendly_name: 'NX-Wing power' });
    await eventually(() => expect(record.state.get('switch.nx_wing switch')).toEqual({ on: true }));
    expect([...record.state.keys()]).toEqual(['switch.nx_wing switch']);
    expect(record.setEntitiesCalls).toBe(calls);
  });

  it('takes an unavailable entity offline and brings it back', async () => {
    await connect();
    ha.setState('switch.nx_wing', 'unavailable', { friendly_name: 'NX-Wing power' });
    await eventually(() =>
      expect(record.availability.get('switch.nx_wing')).toEqual({
        online: false,
        reason: 'Unavailable in Home Assistant',
      }),
    );
    ha.setState('switch.nx_wing', 'on', { friendly_name: 'NX-Wing power' });
    await eventually(() =>
      expect(record.availability.get('switch.nx_wing')).toEqual({ online: true }),
    );
  });

  it('re-sends definitions when an entity appears, changes shape or goes away', async () => {
    await connect();
    ha.setState('input_boolean.service_lock', 'off');
    await eventually(() => expect(keys(record.entities)).toContain('input_boolean.service_lock'));
    expect(record.state.get('input_boolean.service_lock switch')).toEqual({ on: false });

    ha.setState('light.stage_wash', 'on', {
      friendly_name: 'Stage wash',
      supported_color_modes: ['color_temp'],
      brightness: 255,
      color_mode: 'color_temp',
      color_temp_kelvin: 3200,
    });
    await eventually(() =>
      expect(record.entities.find((e) => e.key === 'light.stage_wash')?.capabilities.color).toEqual(
        {
          modes: ['temperature'],
        },
      ),
    );
    expect(record.state.get('light.stage_wash color')).toEqual({
      mode: 'temperature',
      kelvin: 3200,
    });

    ha.setState('switch.nx_wing', null);
    await eventually(() => expect(keys(record.entities)).not.toContain('switch.nx_wing'));
  });

  it('keeps a newer state that arrived before the full read', async () => {
    ha.onSubscribe = (eventType) => {
      if (eventType !== 'state_changed') return;
      // Changed in Home Assistant, but get_states below still returns the stale copy.
      const stale = ha.states.get('switch.nx_wing')!;
      ha.setState('switch.nx_wing', 'on', { friendly_name: 'NX-Wing power' });
      ha.states.set('switch.nx_wing', stale);
    };
    await connect();
    expect(record.state.get('switch.nx_wing switch')).toEqual({ on: true });
  });

  it('calls services for commands, targeting the entity', async () => {
    await connect();
    const command: LocalCommand = {
      entity: 'light.stage_wash',
      capability: 'level',
      action: 'set',
      params: { value: 0.5 },
    };
    await driver.handleCommand(command);
    expect(ha.calls).toEqual([
      {
        domain: 'light',
        service: 'turn_on',
        service_data: { brightness: 128 },
        target: { entity_id: 'light.stage_wash' },
      },
    ]);
  });

  it('turns Home Assistant errors into driver errors', async () => {
    await connect();
    ha.onServiceCall = () => ({ code: 'home_assistant_error', message: 'Device did not respond' });
    await expect(
      driver.handleCommand({
        entity: 'switch.nx_wing',
        capability: 'switch',
        action: 'toggle',
        params: {},
      }),
    ).rejects.toMatchObject({ code: 'device_error', message: 'Device did not respond' });

    ha.onServiceCall = () => ({ code: 'service_validation_error', message: 'Bad value' });
    await expect(
      driver.handleCommand({
        entity: 'switch.nx_wing',
        capability: 'switch',
        action: 'toggle',
        params: {},
      }),
    ).rejects.toMatchObject({ code: 'invalid_params' });
  });

  it('refuses commands to unavailable or excluded entities without calling Home Assistant', async () => {
    await connect({ include: 'switch.*' });
    ha.setState('switch.nx_wing', 'unavailable');
    await eventually(() => expect(record.availability.get('switch.nx_wing')?.online).toBe(false));
    await expect(
      driver.handleCommand({
        entity: 'switch.nx_wing',
        capability: 'switch',
        action: 'toggle',
        params: {},
      }),
    ).rejects.toMatchObject({ code: 'unavailable' });
    await expect(
      driver.handleCommand({
        entity: 'light.stage_wash',
        capability: 'power',
        action: 'toggle',
        params: {},
      }),
    ).rejects.toMatchObject({ code: 'unavailable' });
    expect(ha.calls).toEqual([]);
  });

  describe('with a label', () => {
    beforeEach(() => {
      ha.labels = [{ label_id: 'enlighten', name: 'Enlighten' }];
      ha.registry = [
        { entity_id: 'switch.nx_wing', labels: ['enlighten'] },
        { entity_id: 'light.stage_wash', labels: [] },
      ];
    });

    it('includes labelled entities, matching the label by name', async () => {
      await connect({ label: 'enlighten' });
      expect(keys(record.entities)).toEqual(['switch.nx_wing']);
    });

    it('re-reads the registry when labels change', async () => {
      await connect({ label: 'Enlighten' });
      ha.registry[1]!.labels = ['enlighten'];
      ha.emit('entity_registry_updated', { action: 'update', entity_id: 'light.stage_wash' });
      await eventually(() =>
        expect(keys(record.entities)).toEqual(['light.stage_wash', 'switch.nx_wing']),
      );
    });

    it('fails clearly when the label does not exist', async () => {
      await expect(connect({ label: 'missing' })).rejects.toThrow(/no label "missing"/);
      expect(record.statuses).toContain('bad_config: Home Assistant has no label "missing"');
    });

    it('fails clearly when the token may not read the registry', async () => {
      ha.registryUnauthorized = true;
      await expect(connect({ label: 'enlighten' })).rejects.toThrow();
      expect(record.statuses).toContain(
        'insufficient_permissions: Filtering by label needs an administrator token',
      );
    });
  });

  it('asks the host to reconnect when the connection drops', async () => {
    await connect();
    ha.dropConnections();
    await eventually(() => expect(record.lost).toHaveLength(1));
  });

  it('asks the host to reconnect when Home Assistant stops answering pings', async () => {
    await connect();
    ha.answerPings = false;
    await eventually(
      () => expect(record.lost).toEqual(['Home Assistant stopped answering']),
      3_000,
    );
  });

  it('closes its connection on destroy, without reporting a loss', async () => {
    await connect();
    await eventually(() => expect(ha.connectionCount).toBe(1));
    await driver.destroy();
    await eventually(() => expect(ha.connectionCount).toBe(0));
    expect(record.lost).toEqual([]);
  });
});
