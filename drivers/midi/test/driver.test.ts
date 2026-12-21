/**
 * The MIDI driver against a fake network MIDI peer (see fake-peer.ts for what that can't
 * prove) and a fake of the native port module. Port mode is only tested against the fake:
 * the real `@julusian/midi` binding needs a machine where it can load and a MIDI interface.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type {
  DriverContext,
  DriverInstance,
  LocalCommand,
  LocalEntityDefinition,
  MidiEvent,
} from '@enlighten/core';
import { createMidiDriver, type MidiDriverOptions, type MidiPorts } from '../src/index.ts';
import { FakePeer } from './fake-peer.ts';

function recordingContext() {
  const record = {
    entities: [] as LocalEntityDefinition[],
    state: new Map<string, unknown>(),
    statuses: [] as string[],
    events: [] as MidiEvent[],
    lost: [] as string[],
  };
  const ctx: DriverContext = {
    deviceId: 'midi-1',
    log: () => {},
    updateStatus: (status, message) =>
      record.statuses.push(message ? `${status}: ${message}` : status),
    setEntities: (entities) => (record.entities = entities),
    updateState: (key, _capability, state) => record.state.set(key, state),
    setEntityAvailability: () => {},
    publishTelemetry: () => {},
    emitEvent: (_key, _capability, event) => record.events.push(event as MidiEvent),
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

const note = (velocity?: number): LocalCommand => ({
  entity: 'midi',
  capability: 'midi',
  action: 'noteOn',
  params: { channel: 1, note: 60, ...(velocity === undefined ? {} : { velocity }) },
});

const freePort = () => 30_000 + Math.floor(Math.random() * 5_000) * 2;

let driver: DriverInstance | undefined;
let peer: FakePeer | undefined;

function start(options: MidiDriverOptions = {}) {
  const { ctx, record } = recordingContext();
  driver = createMidiDriver(options).create(ctx);
  return { driver, record };
}

afterEach(async () => {
  await driver?.destroy();
  await peer?.stop();
  driver = undefined;
  peer = undefined;
});

describe('network MIDI, waiting for a session', () => {
  it('accepts a session, reports incoming MIDI as events and sends to the peer', async () => {
    const port = freePort();
    const { driver, record } = start();
    await driver.init({ mode: 'rtp-listen', name: 'Enlighten', port }, {});
    expect(record.entities.map((e) => e.key)).toEqual(['midi', 'last-message']);
    expect(record.statuses.at(-1)).toBe(`ok: Waiting for a session on port ${port}`);

    // Nobody to send to yet.
    await expect(driver.handleCommand(note())).rejects.toMatchObject({ code: 'unavailable' });

    peer = new FakePeer();
    await peer.start();
    await peer.invite(port);
    await eventually(() => expect(record.statuses.at(-1)).toBe('ok: Connected: Fake Mac'));

    peer.sendMidi([
      [0x90, 60, 100],
      [0xb2, 7, 64],
    ]);
    await eventually(() => expect(record.events).toHaveLength(2));
    expect(record.events[0]).toEqual({
      type: 'noteOn',
      channel: 1,
      note: 60,
      velocity: 100,
      value: 100,
    });
    expect(record.events[1]).toMatchObject({ type: 'controlChange', channel: 3, controller: 7 });
    await eventually(() =>
      expect(record.state.get('last-message')).toEqual({
        value: 'Control change ch 3 cc 7 value 64',
        severity: 'ok',
      }),
    );

    await driver.handleCommand(note());
    await driver.handleCommand({
      entity: 'midi',
      capability: 'midi',
      action: 'send',
      params: { bytes: [0xc0, 5, 0xf0, 0x7e, 0xf7] },
    });
    await eventually(() =>
      expect(peer!.received).toEqual([
        [0x90, 60, 127],
        [0xc0, 5],
        [0xf0, 0x7e, 0xf7],
      ]),
    );

    // The initiator keeps the session alive; the driver answers its clock syncs.
    peer.sync();
    await eventually(() => expect(peer!.syncReplies).toBe(1));

    peer.bye();
    await eventually(() =>
      expect(record.statuses.at(-1)).toBe(`ok: Waiting for a session on port ${port}`),
    );
    expect(record.lost).toEqual([]);
  });

  it('says goodbye to its peers when destroyed', async () => {
    const port = freePort();
    const { driver } = start();
    await driver.init({ mode: 'rtp-listen', port }, {});
    peer = new FakePeer();
    await peer.start();
    await peer.invite(port);
    await driver.destroy();
    await eventually(() => expect(peer!.byes).toBe(1));
  });
});

describe('network MIDI, connecting to a host', () => {
  it('invites the host, keeps the session synced and sends to it', async () => {
    peer = new FakePeer();
    await peer.start();
    const { driver, record } = start({ syncIntervalMs: 30, syncTimeoutMs: 1_000 });
    await driver.init({ mode: 'rtp-connect', host: '127.0.0.1', port: peer.port }, {});
    expect(record.statuses.at(-1)).toBe('ok: Connected: Fake Mac');

    await eventually(() => expect(peer!.syncs).toBeGreaterThanOrEqual(3));
    await driver.handleCommand(note(90));
    await eventually(() => expect(peer!.received).toEqual([[0x90, 60, 90]]));

    peer.sendMidi([[0xe0, 0x00, 0x40]]);
    await eventually(() =>
      expect(record.events).toEqual([{ type: 'pitchBend', channel: 1, value: 0 }]),
    );
    expect(record.lost).toEqual([]);
  });

  it('reconnects when the host ends the session', async () => {
    peer = new FakePeer();
    await peer.start();
    const { driver, record } = start({ syncIntervalMs: 30 });
    await driver.init({ mode: 'rtp-connect', host: '127.0.0.1', port: peer.port }, {});
    peer.bye();
    await eventually(() => expect(record.lost).toEqual(['127.0.0.1 ended the session']));
  });

  it('reconnects when the host stops answering clock syncs', async () => {
    peer = new FakePeer();
    await peer.start();
    peer.silent = true;
    const { driver, record } = start({ syncIntervalMs: 20, syncTimeoutMs: 150 });
    await driver.init({ mode: 'rtp-connect', host: '127.0.0.1', port: peer.port }, {});
    await eventually(() => expect(record.lost).toEqual(['127.0.0.1 stopped answering']));
  });

  it('fails to connect when the host refuses or is not there', async () => {
    peer = new FakePeer();
    await peer.start();
    peer.refuse = true;
    const { driver } = start({ inviteWaitMs: 50 });
    await expect(
      driver.init({ mode: 'rtp-connect', host: '127.0.0.1', port: peer.port }, {}),
    ).rejects.toThrow('refused');
    await driver.destroy();

    const other = start({ inviteWaitMs: 30 });
    await expect(
      other.driver.init({ mode: 'rtp-connect', host: '127.0.0.1', port: freePort() }, {}),
    ).rejects.toThrow('No answer');
  });

  it('needs a host', async () => {
    const { driver, record } = start();
    await expect(driver.init({ mode: 'rtp-connect', host: '' }, {})).rejects.toThrow();
    expect(record.statuses.at(-1)).toBe('bad_config: Enter the host to connect to');
  });
});

/** A fake of the native port module. */
function fakePorts() {
  const fake = {
    inputs: ['Roland UM-ONE', 'IAC Bus 1'],
    outputs: ['Roland UM-ONE'],
    sent: [] as number[][],
    deliver: undefined as ((message: number[]) => void) | undefined,
    closed: 0,
  };
  const ports: MidiPorts = {
    inputNames: () => [...fake.inputs],
    outputNames: () => [...fake.outputs],
    openInput: (index, onMessage) => {
      expect(index).toBe(0);
      fake.deliver = onMessage;
      return { close: () => fake.closed++ };
    },
    openOutput: () => ({ send: (m) => fake.sent.push(m), close: () => fake.closed++ }),
    dispose: () => {},
  };
  return { fake, ports };
}

describe('MIDI ports', () => {
  it('opens ports by part of their name, receives and sends', async () => {
    const { fake, ports } = fakePorts();
    const { driver, record } = start({ loadPorts: async () => ports });
    await driver.init({ mode: 'port', inputPort: 'um-one', outputPort: 'UM-ONE' }, {});
    expect(record.statuses.at(-1)).toBe('ok: in: Roland UM-ONE, out: Roland UM-ONE');

    fake.deliver!([0x99, 36, 0]);
    expect(record.events).toEqual([
      { type: 'noteOff', channel: 10, note: 36, velocity: 0, value: 0 },
    ]);
    await driver.handleCommand({
      entity: 'midi',
      capability: 'midi',
      action: 'controlChange',
      params: { channel: 16, controller: 64, value: 127 },
    });
    expect(fake.sent).toEqual([[0xbf, 64, 127]]);
    await driver.destroy();
    expect(fake.closed).toBe(2);
  });

  it('refuses to send without an output port', async () => {
    const { ports } = fakePorts();
    const { driver } = start({ loadPorts: async () => ports });
    await driver.init({ mode: 'port', inputPort: 'UM-ONE', outputPort: '' }, {});
    await expect(driver.handleCommand(note())).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('lists the ports there are when the one named is missing', async () => {
    const { ports } = fakePorts();
    const { driver } = start({ loadPorts: async () => ports });
    await expect(driver.init({ mode: 'port', inputPort: 'Scarlett' }, {})).rejects.toThrow(
      'No MIDI input port matches "Scarlett". Available: "Roland UM-ONE", "IAC Bus 1"',
    );
  });

  it('reports bad config where the native module cannot load', async () => {
    const { driver, record } = start({
      loadPorts: async () => {
        throw new Error('An Application Control policy has blocked this file.');
      },
    });
    await expect(driver.init({ mode: 'port', inputPort: 'x' }, {})).rejects.toThrow();
    expect(record.statuses.at(-1)).toBe(
      'bad_config: MIDI ports are unavailable here: An Application Control policy has blocked this file.',
    );
  });

  it('reconnects when the interface is unplugged', async () => {
    const { fake, ports } = fakePorts();
    const { driver, record } = start({ loadPorts: async () => ports, portCheckMs: 10 });
    await driver.init({ mode: 'port', inputPort: 'UM-ONE' }, {});
    fake.inputs = ['IAC Bus 1'];
    await eventually(() =>
      expect(record.lost).toContain('The MIDI port "Roland UM-ONE" went away'),
    );
  });
});
