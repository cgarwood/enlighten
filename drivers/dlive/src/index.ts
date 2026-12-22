/**
 * Allen & Heath dLive driver.
 *
 * Talks MIDI over TCP to the MixRack, which holds the mix and the current show's scenes, so it
 * works with the Surface switched off. Entities, each listed in the device's config:
 *
 * - `ip-<n>` input, `main-<n>` main, `dca-<n>` DCA: level and mute
 * - `mute-group-<n>`: mute
 * - `scene`: source-select over the scenes listed in config; selecting one recalls it
 *
 * Channel names come from the desk. Scene names don't (the protocol can't read them), so the
 * admin names scenes in the config.
 *
 * Protocol details and their sources are in protocol.ts.
 */
import { Socket } from 'node:net';
import {
  DriverError,
  defineDriver,
  type DeviceConfig,
  type DriverContext,
  type LocalCommand,
  type LocalEntityDefinition,
} from '@enlighten/core';
import { connectTcp } from '@enlighten/driver-kit';
import { manifest } from './manifest.ts';
import {
  DEFAULT_PORT,
  DliveDecoder,
  KINDS,
  MidiParser,
  addressKey,
  addressOf,
  faderMessage,
  faderToDb,
  getFaderMessage,
  getMuteMessage,
  getNameMessage,
  muteMessage,
  parseNumberList,
  parseSceneList,
  sceneRecallMessage,
  type Address,
  type ChannelKind,
  type DliveEvent,
  type SceneEntry,
} from './protocol.ts';

export interface DliveTimings {
  connectTimeoutMs: number;
  /** How long after connecting to wait for the MixRack's first answer. */
  firstReplyTimeoutMs: number;
  /** Delay before reading a value back after changing it. */
  confirmDelayMs: number;
  /** Kept between a fader move and a query: see `write`. */
  faderGapMs: number;
  /** Delay before re-reading everything after a scene recall. */
  sceneSettleMs: number;
  /** Overrides the config's poll interval (tests). */
  pollMs?: number;
  /** Treat the MixRack as gone after this long without a byte; default 3 polls, at least 10 s. */
  staleMs?: number;
  /** Re-read channel names every this many polls. */
  namePollEvery: number;
}

const DEFAULT_TIMINGS: DliveTimings = {
  connectTimeoutMs: 10_000,
  firstReplyTimeoutMs: 5_000,
  confirmDelayMs: 50,
  faderGapMs: 40,
  sceneSettleMs: 500,
  namePollEvery: 12,
};

type MessageKind = 'fader' | 'query' | 'other';

interface Outgoing {
  data: Buffer;
  kind: MessageKind;
  resolve: () => void;
  reject: (error: Error) => void;
}

interface Channel {
  key: string;
  kind: ChannelKind;
  number: number;
  address: Address;
  hasFader: boolean;
}

const SCENE_KEY = 'scene';
const sceneId = (scene: number) => `scene-${scene}`;

interface ParsedConfig {
  host: string;
  port: number;
  base: number;
  pollMs: number;
  channels: Channel[];
  scenes: SceneEntry[];
}

function parseConfig(config: DeviceConfig, pollOverride?: number): ParsedConfig {
  const base = Number(config.midiChannel ?? 12) - 1;
  const lists: [ChannelKind, string, string][] = [
    ['input', 'inputs', 'Inputs'],
    ['main', 'mains', 'Mains'],
    ['dca', 'dcas', 'DCAs'],
    ['mute-group', 'muteGroups', 'Mute groups'],
  ];
  const channels: Channel[] = [];
  for (const [kind, field, label] of lists) {
    const spec = KINDS[kind];
    for (const number of parseNumberList(String(config[field] ?? ''), spec.count, label)) {
      channels.push({
        key: `${spec.keyPrefix}-${number}`,
        kind,
        number,
        address: addressOf(kind, number, base),
        hasFader: spec.hasFader,
      });
    }
  }
  return {
    host: String(config.host ?? ''),
    port: Number(config.port ?? DEFAULT_PORT),
    base,
    pollMs: pollOverride ?? Number(config.pollSeconds ?? 5) * 1000,
    channels,
    scenes: parseSceneList(String(config.scenes ?? '')),
  };
}

/** Create the driver; tests pass shorter timings. */
export function createDliveDriver(timings: Partial<DliveTimings> = {}) {
  const t = { ...DEFAULT_TIMINGS, ...timings };

  return defineDriver({
    manifest,
    create(ctx: DriverContext) {
      let socket: Socket | undefined;
      let cfg: ParsedConfig | undefined;
      let byAddress = new Map<string, Channel>();
      let byKey = new Map<string, Channel>();
      const names = new Map<string, string>();
      const faders = new Map<string, number>();
      const mutes = new Map<string, boolean>();
      let selectedScene: number | null = null;

      let lastReceived = 0;
      let pollTimer: NodeJS.Timeout | undefined;
      let pollCount = 0;
      let entitiesTimer: NodeJS.Timeout | undefined;
      let sceneTimer: NodeJS.Timeout | undefined;
      const confirmTimers = new Map<string, NodeJS.Timeout>();
      let onFirstReply: (() => void) | undefined;

      const outgoing: Outgoing[] = [];
      let outgoingTimer: NodeJS.Timeout | undefined;
      /** The last fader move or query sent. */
      let last: { kind: MessageKind; at: number } | undefined;

      const publishEntities = () => {
        if (!cfg) return;
        const entities: LocalEntityDefinition[] = cfg.channels.map((c) => ({
          key: c.key,
          name: names.get(c.key) || `${KINDS[c.kind].label} ${c.number}`,
          capabilities: c.hasFader ? { level: { hasDb: true }, mute: {} } : { mute: {} },
        }));
        if (cfg.scenes.length > 0) {
          entities.push({ key: SCENE_KEY, name: 'Scene', capabilities: { 'source-select': {} } });
        }
        ctx.setEntities(entities);
      };

      const scheduleEntities = () => {
        if (entitiesTimer) return;
        entitiesTimer = setTimeout(() => {
          entitiesTimer = undefined;
          publishEntities();
          for (const c of cfg?.channels ?? []) publishChannel(c);
          publishScene();
        }, 50);
      };

      const publishChannel = (c: Channel) => {
        const lv = faders.get(c.key);
        if (c.hasFader && lv !== undefined) {
          const db = faderToDb(lv);
          ctx.updateState(c.key, 'level', {
            value: lv / 127,
            ...(Number.isFinite(db) ? { db } : {}),
          });
        }
        const muted = mutes.get(c.key);
        if (muted !== undefined) ctx.updateState(c.key, 'mute', { muted });
      };

      const publishScene = () => {
        if (!cfg || cfg.scenes.length === 0) return;
        const options = cfg.scenes.map((s) => ({
          id: sceneId(s.scene),
          label: s.label ?? `Scene ${s.scene}`,
        }));
        if (selectedScene !== null && !cfg.scenes.some((s) => s.scene === selectedScene)) {
          options.push({ id: sceneId(selectedScene), label: `Scene ${selectedScene}` });
        }
        ctx.updateState(SCENE_KEY, 'source-select', {
          selected: selectedScene === null ? null : sceneId(selectedScene),
          options,
        });
      };

      const notConnected = () => new DriverError('unavailable', 'Not connected to the MixRack');

      /** Send what is waiting, in order, stopping where a gap is due. */
      const pump = () => {
        clearTimeout(outgoingTimer);
        outgoingTimer = undefined;
        for (let next = outgoing[0]; next; next = outgoing[0]) {
          const { data, kind, resolve, reject } = next;
          if (kind !== 'other') {
            const wait = last && last.kind !== kind ? last.at + t.faderGapMs - Date.now() : 0;
            if (wait > 0) {
              outgoingTimer = setTimeout(pump, wait);
              return;
            }
            last = { kind, at: Date.now() };
          }
          outgoing.shift();
          if (!socket || socket.destroyed) {
            reject(notConnected());
            continue;
          }
          socket.write(data, (error) =>
            error
              ? reject(new DriverError('unavailable', `Could not send: ${error.message}`))
              : resolve(),
          );
        }
      };

      /**
       * A real MixRack drops a fader move when a query follows it within about 5 ms (20 ms was
       * enough). So everything goes out in order through one queue, with a gap between a fader
       * move and a query, whichever comes first.
       */
      const write = (data: Buffer, kind: MessageKind = 'other'): Promise<void> =>
        new Promise((resolve, reject) => {
          if (!socket || socket.destroyed) {
            reject(notConnected());
            return;
          }
          outgoing.push({ data, kind, resolve, reject });
          if (!outgoingTimer) pump();
        });

      /** Fire-and-forget write for queries; a broken socket is noticed by the close handler. */
      const send = (data: Buffer) => write(data, 'query').catch(() => {});

      const query = (c: Channel, withName: boolean) => {
        if (withName && c.kind !== 'mute-group') send(getNameMessage(c.address));
        if (c.hasFader) send(getFaderMessage(c.address));
        send(getMuteMessage(c.address));
      };

      const queryAll = (withNames: boolean) => {
        for (const c of cfg?.channels ?? []) query(c, withNames);
      };

      /** Read a channel back shortly after changing it, as the MixRack doesn't echo changes. */
      const confirm = (c: Channel) => {
        clearTimeout(confirmTimers.get(c.key));
        confirmTimers.set(
          c.key,
          setTimeout(() => {
            confirmTimers.delete(c.key);
            query(c, false);
          }, t.confirmDelayMs),
        );
      };

      const refreshAfterScene = () => {
        clearTimeout(sceneTimer);
        sceneTimer = setTimeout(() => queryAll(true), t.sceneSettleMs);
      };

      const handle = (event: DliveEvent) => {
        if (event.type === 'scene') {
          selectedScene = event.scene;
          publishScene();
          refreshAfterScene();
          return;
        }
        const c = byAddress.get(addressKey(event.address));
        if (!c) return;
        switch (event.type) {
          case 'fader':
            if (!c.hasFader) return;
            faders.set(c.key, event.value);
            publishChannel(c);
            return;
          case 'mute':
            mutes.set(c.key, event.muted);
            publishChannel(c);
            return;
          case 'name':
            if (names.get(c.key) !== event.name) {
              names.set(c.key, event.name);
              scheduleEntities();
            }
            return;
        }
      };

      const teardown = () => {
        clearInterval(pollTimer);
        clearTimeout(outgoingTimer);
        outgoingTimer = last = undefined;
        for (const { reject } of outgoing.splice(0)) reject(notConnected());
        clearTimeout(entitiesTimer);
        clearTimeout(sceneTimer);
        for (const timer of confirmTimers.values()) clearTimeout(timer);
        confirmTimers.clear();
        pollTimer = entitiesTimer = sceneTimer = undefined;
        onFirstReply = undefined;
        socket?.removeAllListeners();
        socket?.destroy();
        socket = undefined;
      };

      const channelFor = (command: LocalCommand): Channel => {
        const c = byKey.get(command.entity);
        if (!c) throw new DriverError('unknown_entity', `No channel "${command.entity}"`);
        return c;
      };

      return {
        async init(config: DeviceConfig) {
          try {
            cfg = parseConfig(config, t.pollMs);
          } catch (error) {
            ctx.updateStatus('bad_config', (error as Error).message);
            throw error;
          }
          const { host, port, base, pollMs } = cfg;
          byAddress = new Map(cfg.channels.map((c) => [addressKey(c.address), c]));
          byKey = new Map(cfg.channels.map((c) => [c.key, c]));
          names.clear();
          faders.clear();
          mutes.clear();
          selectedScene = null;
          pollCount = 0;

          const parser = new MidiParser();
          const decoder = new DliveDecoder(base);
          const connection = new Socket();
          socket = connection;
          connection.on('data', (chunk: Buffer) => {
            lastReceived = Date.now();
            onFirstReply?.();
            for (const message of parser.push(chunk)) {
              const event = decoder.decode(message);
              if (event) handle(event);
            }
          });

          await connectTcp(connection, { host, port, timeoutMs: t.connectTimeoutMs });

          // The MixRack says nothing until asked, so ask, and wait for any answer at all. A
          // channel's name is a query every desk answers, whatever the config lists.
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => {
              onFirstReply = undefined;
              reject(
                new Error(
                  `Connected to ${host}:${port}, but it did not answer MIDI queries within ${t.firstReplyTimeoutMs} ms. Is this a dLive MixRack or Surface?`,
                ),
              );
            }, t.firstReplyTimeoutMs);
            onFirstReply = () => {
              onFirstReply = undefined;
              clearTimeout(timer);
              resolve();
            };
            const fail = (error: Error) => {
              onFirstReply = undefined;
              clearTimeout(timer);
              reject(error);
            };
            connection.once('error', fail);
            connection.once('close', () =>
              fail(new Error(`${host}:${port} closed the connection`)),
            );
            send(getNameMessage(addressOf('input', 1, base)));
            queryAll(true);
          });

          connection.on('error', (error) => ctx.log('warn', `Socket error: ${error.message}`));
          connection.on('close', () => {
            teardown();
            ctx.connectionLost('The MixRack closed the connection');
          });

          publishEntities();
          for (const c of cfg.channels) publishChannel(c);
          publishScene();
          ctx.log(
            'info',
            `Connected to dLive at ${host}:${port}: ${cfg.channels.length} channels, ${cfg.scenes.length} scenes`,
          );

          const staleMs = t.staleMs ?? Math.max(3 * pollMs, 10_000);
          pollTimer = setInterval(() => {
            if (Date.now() - lastReceived > staleMs) {
              teardown();
              ctx.connectionLost('The MixRack stopped answering');
              return;
            }
            pollCount++;
            const withNames = pollCount % t.namePollEvery === 0;
            // Name of input 1 doubles as a heartbeat when nothing else is configured.
            if (cfg!.channels.length === 0) send(getNameMessage(addressOf('input', 1, base)));
            queryAll(withNames);
          }, pollMs);
        },

        async destroy() {
          teardown();
        },

        async handleCommand(command: LocalCommand) {
          if (command.entity === SCENE_KEY) {
            if (command.capability !== 'source-select') {
              throw new DriverError('unsupported', 'Scenes can only be recalled');
            }
            const scene = Number(/^scene-(\d+)$/.exec(command.params.option)?.[1]);
            if (!cfg?.scenes.some((s) => s.scene === scene)) {
              throw new DriverError(
                'invalid_params',
                `Scene "${command.params.option}" is not in this device's scene list`,
              );
            }
            await write(sceneRecallMessage(scene, cfg.base));
            // The protocol has no way to read the current scene, and the MixRack doesn't echo
            // our own recall back, so the sent recall is the best confirmation there is.
            selectedScene = scene;
            publishScene();
            refreshAfterScene();
            return;
          }

          const c = channelFor(command);
          switch (command.capability) {
            case 'level': {
              if (!c.hasFader) throw new DriverError('unsupported', 'A mute group has no fader');
              await write(faderMessage(c.address, Math.round(command.params.value * 127)), 'fader');
              confirm(c);
              return;
            }
            case 'mute': {
              let muted: boolean;
              if (command.action === 'toggle') {
                const current = mutes.get(c.key);
                if (current === undefined) {
                  throw new DriverError('unavailable', 'The mute state is not known yet');
                }
                muted = !current;
              } else {
                muted = command.params.muted;
              }
              await write(muteMessage(c.address, muted));
              confirm(c);
              return;
            }
            default:
              throw new DriverError('unsupported', `A dLive channel has no ${command.capability}`);
          }
        },
      };
    },
  });
}

export default createDliveDriver();
