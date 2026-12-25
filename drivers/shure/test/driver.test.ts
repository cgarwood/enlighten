import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DriverContext, DriverInstance, LocalCommand } from '@enlighten/core';
import { eventually, freeTcpPort, recordingContext, until } from '@enlighten/driver-kit/testing';
import { createShureDriver, type ShureTimings } from '../src/index.ts';
import { FakeReceiver, slxd, ulxd } from './fake-receiver.ts';

const FAST: Partial<ShureTimings> = {
  connectTimeoutMs: 1_000,
  firstReplyTimeoutMs: 200,
  settleMs: 40,
  heartbeatMs: 50,
  staleMs: 10_000,
  confirmTimeoutMs: 200,
  rfEveryMs: 0,
};

const mute = (entity: string, muted?: boolean): LocalCommand =>
  muted === undefined
    ? { entity, capability: 'mute', action: 'toggle', params: {} }
    : { entity, capability: 'mute', action: 'set', params: { muted } };

describe('Shure driver', () => {
  let fake: FakeReceiver;
  let driver: DriverInstance;
  let record: ReturnType<typeof recordingContext>['record'];
  let telemetry: ReturnType<typeof vi.fn<DriverContext['publishTelemetry']>>;

  const connect = async (receiver: FakeReceiver, timings: Partial<ShureTimings> = {}) => {
    fake = receiver;
    const port = await fake.listen();
    const recording = recordingContext();
    record = recording.record;
    telemetry = vi.fn<DriverContext['publishTelemetry']>();
    const ctx = { ...recording.ctx, publishTelemetry: telemetry };
    driver = createShureDriver({ ...FAST, ...timings }).create(ctx);
    await driver.init({ host: '127.0.0.1', port, meterMs: 200 }, {});
  };
  const sensor = (key: string) => (record.state.get(`${key}/sensor`) as { value: unknown }).value;

  afterEach(async () => {
    await driver.destroy();
    await fake.close();
  });

  it('describes each channel of a ULX-D', async () => {
    await connect(ulxd());
    expect(record.entities.slice(0, 7).map((e) => [e.key, e.name])).toEqual([
      ['rx-1', 'VIP 1'],
      ['rx-1-battery', 'VIP 1 battery'],
      ['rx-1-runtime', 'VIP 1 battery time'],
      ['rx-1-pack', 'VIP 1 pack'],
      ['rx-1-rf', 'VIP 1 RF'],
      ['rx-1-rf-level', 'VIP 1 RF level'],
      ['rx-1-frequency', 'VIP 1 frequency'],
    ]);
    expect(record.entities[7]).toMatchObject({ key: 'rx-2', name: 'Wireless 2' });
    expect(record.state.get('rx-1/mute')).toEqual({ muted: false });
    expect(record.state.get('rx-2/mute')).toEqual({ muted: true });
    expect(['battery', 'runtime', 'pack', 'frequency'].map((k) => sensor(`rx-1-${k}`))).toEqual([
      82,
      325,
      'on',
      578.35,
    ]);
    // No transmitter on the second channel.
    expect(['battery', 'runtime', 'pack'].map((k) => sensor(`rx-2-${k}`))).toEqual([
      null,
      null,
      'off',
    ]);
    // Only metering was changed.
    expect(record.entityCalls).toBe(1);
    await until(() => fake.received.includes('SET 2 METER_RATE 00200'));
    expect(fake.received.filter((m) => m.startsWith('SET') && !m.includes('METER_RATE'))).toEqual(
      [],
    );
  });

  it('has no mute on an SLX-D, and takes its battery from the bars', async () => {
    await connect(slxd());
    expect(record.entities[0]?.capabilities).not.toHaveProperty('mute');
    expect(sensor('rx-1-battery')).toBe(60);
    expect(sensor('rx-1-runtime')).toBeNull();
    await expect(driver.handleCommand(mute('rx-1', true))).rejects.toMatchObject({
      code: 'unsupported',
    });
  });

  it('follows changes made on the receiver and the pack', async () => {
    await connect(ulxd());
    fake.change(1, 'TX_TYPE', 'ULXD8');
    fake.change(1, 'TX_MUTE_STATUS', 'ON');
    fake.change(1, 'BATT_CHARGE', '014');
    fake.change(1, 'CHAN_NAME', '{Pastor  }');
    await eventually(() => {
      expect(sensor('rx-1-pack')).toBe('muted');
      expect(sensor('rx-1-battery')).toBe(14);
      expect(record.entities[1]?.name).toBe('Pastor battery');
    });
  });

  it('reports levels, and no signal bars without a transmitter', async () => {
    await connect(ulxd());
    expect(sensor('rx-1-rf')).toBeNull();
    fake.send('SAMPLE 1 ALL AX 068 035');
    fake.send('SAMPLE 2 ALL XB 068 000');
    await eventually(() => {
      expect(telemetry).toHaveBeenCalledWith('rx-1', 'meter', [-15]);
      expect(sensor('rx-1-rf')).toBe(4);
      expect(sensor('rx-1-rf-level')).toBe(-60);
      expect(sensor('rx-2-rf')).toBe(0);
    });
  });

  it('limits how often RF is reported', async () => {
    await connect(ulxd(), { rfEveryMs: 60_000 });
    fake.send('SAMPLE 1 ALL AX 068 035');
    fake.send('SAMPLE 1 ALL AX 030 030');
    await until(() => telemetry.mock.calls.length === 2);
    expect(sensor('rx-1-rf-level')).toBe(-60);
  });

  it('mutes, toggles, and says when the receiver refuses or is silent', async () => {
    await connect(ulxd());
    await driver.handleCommand(mute('rx-1', true));
    expect(record.state.get('rx-1/mute')).toEqual({ muted: true });
    await driver.handleCommand(mute('rx-1'));
    expect(record.state.get('rx-1/mute')).toEqual({ muted: false });
    expect(fake.received).toEqual(
      expect.arrayContaining(['SET 1 AUDIO_MUTE ON', 'SET 1 AUDIO_MUTE TOGGLE']),
    );
    fake.refuse = true;
    await expect(driver.handleCommand(mute('rx-1', true))).rejects.toMatchObject({
      code: 'device_error',
    });
    fake.silent = true;
    await expect(driver.handleCommand(mute('rx-1', true))).rejects.toMatchObject({
      code: 'timeout',
    });
    await expect(driver.handleCommand(mute('rx-1-pack', true))).rejects.toMatchObject({
      code: 'unsupported',
    });
  });

  it('turns metering back on if it was turned off, but leaves another rate alone', async () => {
    await connect(ulxd());
    await until(() => fake.channels[1]!.METER_RATE === '00200');
    fake.change(1, 'METER_RATE', '01000');
    fake.change(2, 'METER_RATE', '00000');
    await until(() => fake.channels[1]!.METER_RATE === '00200');
    expect(fake.channels[0]!.METER_RATE).toBe('01000');
  });

  it('leaves reconnecting to the host', async () => {
    await connect(ulxd());
    fake.disconnectAll();
    await eventually(() => expect(record.lost).toEqual(['The receiver closed the connection']));
  });

  it('notices a receiver that stops answering', async () => {
    await connect(ulxd(), { staleMs: 120 });
    fake.silent = true;
    await eventually(() => expect(record.lost).toEqual(['The receiver stopped answering']));
  });

  it('fails to connect to something that is silent, not a receiver, or absent', async () => {
    const silent = ulxd();
    silent.silent = true;
    await expect(connect(silent)).rejects.toThrow("didn't answer");
    await driver.destroy();
    await fake.close();

    const charger = new FakeReceiver({ MODEL: '{SBC220}' }, [{ BATT_CHARGE: '100' }]);
    await expect(connect(charger)).rejects.toThrow('no wireless channels');
    await driver.destroy();
    await expect(driver.init({ host: '127.0.0.1', port: await freeTcpPort() }, {})).rejects.toThrow(
      'ECONNREFUSED',
    );
  });
});
