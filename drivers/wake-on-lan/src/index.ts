/**
 * Wake-on-LAN driver: one device per computer (the ONYX PC, each ProPresenter machine). Its
 * `power` entity wakes the computer with `power.set on` and reports whether it is on, so a
 * start-up script can wake it and then wait until it answers:
 *
 *     - action: power.set
 *       target: { entity: propresenter-pc }
 *       data: { state: on }
 *     - wait_template: "{{ state('propresenter-pc/power') == 'on' }}"
 *       timeout: 3m
 *
 * Power reads `turning-on` from the magic packet until the computer answers, `on` while it
 * answers, and `off` when it stops (after two missed checks, so one dropped probe doesn't
 * flicker it). Without an address to check, power stays `unknown`. Wake-on-LAN can't turn a
 * computer off; that needs something on the computer itself.
 */
import dgram from 'node:dgram';
import {
  DriverError,
  defineDriver,
  type DeviceConfig,
  type DriverContext,
  type DriverInstance,
  type LocalCommand,
  type PowerStateValue,
} from '@enlighten/core';
import { manifest } from './manifest.ts';
import { magicPacket, parseMac, parsePorts, probe } from './protocol.ts';

export { manifest };

export interface WakeOnLanOptions {
  probeTimeoutMs?: number;
  /** How often to check while waiting for the computer to start. */
  startingPollMs?: number;
}

interface Settings {
  mac: Buffer;
  broadcast: string;
  port: number;
  host: string;
  ports: number[];
  pollMs: number;
  bootMs: number;
}

function settingsOf(config: DeviceConfig): Settings | string {
  const mac = parseMac(String(config.mac ?? ''));
  if (!mac) return 'The MAC address is not valid';
  const host = String(config.host ?? '').trim();
  const ports = parsePorts(String(config.checkPorts ?? ''));
  if (host !== '' && ports.length === 0) return 'Give at least one port to check';
  return {
    mac,
    broadcast: String(config.broadcast ?? '255.255.255.255').trim(),
    port: Number(config.port ?? 9),
    host,
    ports,
    pollMs: Number(config.pollInterval ?? 10) * 1000,
    bootMs: Number(config.bootTimeout ?? 180) * 1000,
  };
}

export function createWakeOnLanDriver(
  ctx: DriverContext,
  options: WakeOnLanOptions = {},
): DriverInstance {
  const probeTimeoutMs = options.probeTimeoutMs ?? 1_500;
  const startingPollMs = options.startingPollMs ?? 2_000;
  let settings: Settings | undefined;
  let socket: dgram.Socket | undefined;
  let state: PowerStateValue = 'unknown';
  /** While waking: when to give up. */
  let wakeDeadline: number | undefined;
  let misses = 0;
  let timer: NodeJS.Timeout | undefined;
  let alive = false;

  const report = (next: PowerStateValue) => {
    state = next;
    ctx.updateState('power', 'power', { state });
  };

  const check = async () => {
    if (!settings?.host) return;
    const up = await probe(settings.host, settings.ports, probeTimeoutMs);
    if (!alive) return;
    if (up) {
      misses = 0;
      wakeDeadline = undefined;
      report('on');
    } else if (wakeDeadline !== undefined) {
      if (Date.now() >= wakeDeadline) {
        ctx.log('warn', `The computer didn't answer within ${settings.bootMs / 1000} s of waking`);
        wakeDeadline = undefined;
        report('off');
      }
    } else if (state !== 'on' || ++misses >= 2) {
      report('off');
    }
  };

  const schedule = (delayMs?: number) => {
    clearTimeout(timer);
    if (!alive || !settings?.host) return;
    const delay = delayMs ?? (wakeDeadline !== undefined ? startingPollMs : settings.pollMs);
    timer = setTimeout(() => {
      void check().finally(() => schedule());
    }, delay);
  };

  const sendPacket = (packet: Buffer) =>
    new Promise<void>((resolve, reject) =>
      socket!.send(packet, settings!.port, settings!.broadcast, (error) =>
        error ? reject(error) : resolve(),
      ),
    );

  const wake = async () => {
    const packet = magicPacket(settings!.mac);
    try {
      // Three times, a moment apart: it's UDP, and a switch may drop the first.
      for (let i = 0; i < 3; i++) {
        if (i > 0) await new Promise((r) => setTimeout(r, 100));
        await sendPacket(packet);
      }
    } catch (error) {
      throw new DriverError('device_error', `Sending the magic packet failed: ${String(error)}`);
    }
    ctx.log('info', 'Sent the magic packet');
    if (!settings!.host) return;
    if (state !== 'on') {
      wakeDeadline = Date.now() + settings!.bootMs;
      report('turning-on');
      schedule(startingPollMs);
    }
  };

  return {
    async init(config) {
      const parsed = settingsOf(config);
      if (typeof parsed === 'string') {
        ctx.updateStatus('bad_config', parsed);
        throw new Error(parsed);
      }
      settings = parsed;
      socket = dgram.createSocket('udp4');
      socket.on('error', (error) => ctx.log('warn', `Socket error: ${error.message}`));
      await new Promise<void>((resolve) => socket!.bind(0, resolve));
      socket.setBroadcast(true);
      alive = true;
      misses = 0;
      wakeDeadline = undefined;

      ctx.setEntities([{ key: 'power', name: 'Power', capabilities: { power: {} } }]);
      report('unknown');
      if (settings.host) {
        await check();
        schedule();
      }
    },

    async destroy() {
      alive = false;
      clearTimeout(timer);
      timer = undefined;
      socket?.close();
      socket = undefined;
    },

    async handleCommand(command: LocalCommand) {
      if (command.capability !== 'power') {
        throw new DriverError('unsupported', 'This device only has power');
      }
      const wanted =
        command.action === 'set' ? command.params.state : state === 'on' ? 'off' : 'on';
      if (wanted !== 'on') {
        throw new DriverError('unsupported', 'Wake-on-LAN can turn a computer on, not off');
      }
      await wake();
    },
  };
}

export default defineDriver({ manifest, create: (ctx) => createWakeOnLanDriver(ctx) });
