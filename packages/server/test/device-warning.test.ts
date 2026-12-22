/**
 * A driver that warns about something still works, so its commands must get through. Real
 * drivers in real child processes, against fake devices.
 */
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeOnyx } from '../../../drivers/onyx/test/fake-onyx.ts';
import { FakeRoku } from '../../../drivers/roku/test/fake-roku.ts';
import { CommandRouter } from '../src/commands/router.ts';
import { DeviceProcess } from '../src/drivers/device-process.ts';
import { builtInDrivers } from '../src/drivers/registry.ts';
import { silentLogger } from '../src/logger.ts';
import { StateStore } from '../src/state/store.ts';

const cleanup: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const fn of cleanup.splice(0)) await fn();
});

function startDriver(id: string, config: Record<string, string | number | boolean>) {
  const store = new StateStore({ site: 'demo', room: 'main' });
  const device = new DeviceProcess({
    deviceId: 'dev1',
    driverEntry: builtInDrivers().get(id)!.entry,
    config,
    secrets: {},
    store,
    log: silentLogger,
  });
  // First, so that no fake is left waiting for the driver to hang up.
  cleanup.unshift(() => device.stop());
  device.start();
  const router = new CommandRouter({ store, targetFor: () => device });
  return {
    status: () => store.deviceStatus('dev1')?.status,
    online: (entity: string) => store.get(`demo/main/dev1/${entity}`)?.availability.online,
    send: (entity: string, capability: string, action: string, params: Record<string, unknown>) =>
      router.execute(
        { entityId: `demo/main/dev1/${entity}`, capability, action, params },
        { kind: 'system' },
      ),
  };
}

const eventually = (check: () => void) => vi.waitFor(check, { timeout: 8_000 });

describe('a device with a warning', () => {
  it("runs cuelists on ONYX's own server", async () => {
    const onyx = new FakeOnyx('onyx');
    const port = await onyx.listen();
    cleanup.push(() => onyx.close());
    const device = startDriver('obsidian-onyx', { host: '127.0.0.1', port, cuelists: '1-2' });
    await eventually(() => expect(device.status()).toBe('unknown_warning'));
    expect(device.online('cuelist-1')).toBe(true);
    expect(await device.send('cuelist-1', 'switch', 'set', { on: true })).toMatchObject({
      ok: true,
    });
    expect(onyx.received).toContain('GQL 1');
  }, 15_000);

  it('sends RossTalk again after a send that failed', async () => {
    const received: string[] = [];
    const target = createServer((socket) => {
      socket.on('data', (data) => received.push(String(data)));
      socket.on('error', () => {});
    });
    const listen = (port: number) =>
      new Promise<void>((resolve) => target.listen(port, '127.0.0.1', resolve));
    await listen(0);
    const { port } = target.address() as AddressInfo;
    await new Promise((resolve) => target.close(resolve));

    const device = startDriver('generic-rosstalk', { host: '127.0.0.1', port, listen: false });
    await eventually(() => expect(device.status()).toBe('ok'));
    const gpi = () => device.send('rosstalk', 'rosstalk', 'send', { command: 'GPI 5' });
    expect(await gpi()).toMatchObject({ ok: false });
    await eventually(() => expect(device.status()).toBe('unknown_warning'));

    await listen(port);
    cleanup.push(() => new Promise((resolve) => target.close(resolve)));
    expect(await gpi()).toMatchObject({ ok: true });
    await eventually(() => expect(received.join('')).toContain('GPI 5'));
    await eventually(() => expect(device.status()).toBe('ok'));
  }, 15_000);

  it('works again once a Roku accepts commands', async () => {
    const roku = new FakeRoku();
    const port = Number(await roku.start());
    cleanup.push(() => roku.stop());
    const device = startDriver('roku', { host: '127.0.0.1', port });
    await eventually(() => expect(device.status()).toBe('ok'));
    roku.forbidCommands = true;
    const home = () => device.send('tv', 'remote', 'press', { key: 'home' });
    expect(await home()).toMatchObject({ ok: false });
    await eventually(() => expect(device.status()).toBe('unknown_warning'));
    roku.forbidCommands = false;
    expect(await home()).toMatchObject({ ok: true });
    await eventually(() => expect(device.status()).toBe('ok'));
  }, 15_000);
});
