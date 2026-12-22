/**
 * Supervisor tests with real child processes: a driver crash or hang must never take the
 * server down, and must be recovered from (or given up on) visibly.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { until } from '@enlighten/driver-kit/testing';
import { DeviceProcess } from '../src/drivers/device-process.ts';
import { silentLogger } from '../src/logger.ts';
import { StateStore } from '../src/state/store.ts';

const DRIVER = new URL('./fixtures/misbehaving-driver.ts', import.meta.url).href;
const CH1 = 'demo/main/dev1/ch1';
const TOGGLE = { entity: 'ch1', capability: 'mute', action: 'toggle', params: {} } as const;

const processes: DeviceProcess[] = [];

function startDevice(
  mode: string,
  extra: Partial<ConstructorParameters<typeof DeviceProcess>[0]> = {},
) {
  const store = new StateStore({ site: 'demo', room: 'main' });
  const device = new DeviceProcess({
    deviceId: 'dev1',
    driverEntry: DRIVER,
    config: { mode },
    secrets: {},
    store,
    log: silentLogger,
    restartBackoff: { initialMs: 50, maxMs: 50, jitter: 0 },
    ...extra,
  });
  processes.push(device);
  device.start();
  return { store, device };
}

afterEach(async () => {
  await Promise.all(processes.splice(0).map((p) => p.stop()));
});

describe('DeviceProcess', () => {
  it('runs a driver in a child process and routes commands and state', async () => {
    const { store, device } = startDevice('normal');
    await until(() => store.get(CH1)?.availability.online === true);
    expect(device.pid).not.toBe(process.pid);
    expect(store.get(CH1)?.state.mute).toEqual({ muted: false });

    await expect(device.sendCommand(TOGGLE)).resolves.toEqual({ ok: true });
    await until(() => store.get(CH1)?.state.mute?.muted === true);
  });

  it('restarts a driver that crashes and recovers its entities', async () => {
    const { store, device } = startDevice('crash-on-command');
    await until(() => store.get(CH1)?.availability.online === true);
    const firstPid = device.pid;

    await device.sendCommand(TOGGLE);
    await until(() => store.deviceStatus('dev1')?.status === 'unknown_error');
    expect(store.get(CH1)?.availability.online).toBe(false);

    await until(() => store.get(CH1)?.availability.online === true);
    expect(device.pid).not.toBe(firstPid);
  });

  it('kills and restarts a driver that stops answering heartbeats', async () => {
    const { store, device } = startDevice('hang-on-command', {
      heartbeatIntervalMs: 50,
      heartbeatTimeoutMs: 200,
    });
    await until(() => store.get(CH1)?.availability.online === true);
    const firstPid = device.pid;

    const result = device.sendCommand(TOGGLE);
    // The pending command is answered when the hung process is killed.
    await expect(result).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
    await until(() => device.pid !== undefined && device.pid !== firstPid);
    await until(() => store.get(CH1)?.availability.online === true);
  });

  it('gives up on a driver that keeps crashing', async () => {
    const { store, device } = startDevice('crash-on-start', { maxCrashes: 2 });
    await until(() => store.deviceStatus('dev1')?.message?.includes('keeps crashing') === true);
    expect(device.running).toBe(false);
  });

  it('follows the status of a driver that reconnects by itself', async () => {
    const { store, device } = startDevice('', {
      driverEntry: new URL('./fixtures/self-connecting-driver.ts', import.meta.url).href,
      config: { delay: 100 },
    });
    const online = () => store.get(CH1)?.availability.online;
    // init has resolved by the time it declares the entity, but it isn't connected yet.
    await until(() => store.get(CH1) !== undefined);
    expect(online()).toBe(false);
    await until(() => online() === true);
    const { pid } = device;

    await device.sendCommand(TOGGLE);
    await until(() => store.deviceStatus('dev1')?.message === 'Lost it');
    expect(online()).toBe(false);
    await expect(device.sendCommand(TOGGLE)).resolves.toMatchObject({
      error: { code: 'unavailable' },
    });
    await until(() => online() === true);
    expect(device.pid).toBe(pid);
  });

  it('stops a driver cleanly', async () => {
    const { store, device } = startDevice('normal');
    await until(() => store.get(CH1)?.availability.online === true);
    await device.stop();
    expect(device.running).toBe(false);
    await expect(device.sendCommand(TOGGLE)).resolves.toMatchObject({
      ok: false,
      error: { code: 'unavailable' },
    });
  });
});
