/**
 * ATEM driver tests against a fake switcher that stands in for `atem-connection`'s `Atem`.
 * They check the driver's mapping and lifecycle, not the ATEM protocol itself (that is the
 * library's job). See TESTING.md for what was tried on a real switcher.
 */
import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AtemState } from 'atem-connection';
import type { DriverInstance, LocalCommand } from '@enlighten/core';
import { recordingContext } from '@enlighten/driver-kit/testing';
import { createAtemDriver, type AtemLike } from '../src/index.ts';

const ME1 = 1;
const ME2 = 2;

function input(inputId: number, longName: string, meAvailability = ME1 | ME2) {
  return { inputId, longName, shortName: longName.slice(0, 4), meAvailability };
}

/** `gain=-Infinity`: JSON would lose the infinity. */
const show = (props: object) =>
  Object.entries(props)
    .map(([name, value]) => `${name}=${value}`)
    .join(' ');

class FakeAtem extends EventEmitter {
  calls: string[] = [];
  connectError: Error | undefined;
  answer = true;
  destroyed = false;
  state = {
    info: { productIdentifier: 'ATEM Fake 2 M/E', capabilities: { mixEffects: 2 } },
    video: {
      mixEffects: [
        { programInput: 1, previewInput: 2, upstreamKeyers: [] },
        { programInput: 3, previewInput: 1, upstreamKeyers: [] },
      ],
      downstreamKeyers: [],
    },
    macro: { macroPlayer: { isRunning: false, isWaiting: false }, macroProperties: [] },
    inputs: {
      1: input(1, 'ProPresenter'),
      2: input(2, 'Camera 1'),
      3: input(3, 'Camera 2', ME2),
      1000: input(1000, 'Color Bars'),
    },
  } as unknown as AtemState;

  async connect(): Promise<void> {
    if (this.connectError) throw this.connectError;
    if (this.answer) setImmediate(() => this.emit('connected'));
  }
  async destroy(): Promise<void> {
    this.destroyed = true;
  }
  async changeProgramInput(input: number, me = 0) {
    this.calls.push(`program ${me} ${input}`);
  }
  async changePreviewInput(input: number, me = 0) {
    this.calls.push(`preview ${me} ${input}`);
  }
  async cut(me = 0) {
    this.calls.push(`cut ${me}`);
  }
  async autoTransition(me = 0) {
    this.calls.push(`auto ${me}`);
  }
  async setUpstreamKeyerOnAir(on: boolean, me = 0, keyer = 0) {
    this.calls.push(`usk ${me} ${keyer} ${on}`);
  }
  async setDownstreamKeyOnAir(on: boolean, key = 0) {
    this.calls.push(`dsk ${key} ${on}`);
  }
  async autoDownstreamKey(key = 0) {
    this.calls.push(`dsk-auto ${key}`);
  }
  async macroRun(index = 0) {
    this.calls.push(`macro ${index}`);
  }
  async macroStop() {
    this.calls.push('macro-stop');
  }
  async macroContinue() {
    this.calls.push('macro-continue');
  }
  async setClassicAudioMixerInputProps(index: number, props: object) {
    this.calls.push(`audio ${index} ${show(props)}`);
  }
  async setClassicAudioMixerMasterProps(props: object) {
    this.calls.push(`audio-master ${show(props)}`);
  }
  async setFairlightAudioMixerSourceProps(index: number, source: string, props: object) {
    this.calls.push(`fairlight ${index} ${source} ${show(props)}`);
  }
  async setFairlightAudioMixerMasterProps(props: object) {
    this.calls.push(`fairlight-master ${show(props)}`);
  }

  /** Change state the way the library reports it: mutate, then emit the changed paths. */
  change(mutate: (state: AtemState) => void, paths: string[]) {
    mutate(this.state);
    this.emit('stateChanged', this.state, paths);
  }
}

const selectCmd = (entity: string, option: string): LocalCommand => ({
  entity,
  capability: 'source-select',
  action: 'select',
  params: { option },
});
const fire = (entity: string): LocalCommand => ({
  entity,
  capability: 'trigger',
  action: 'fire',
  params: {},
});

const toggle = (entity: string, on?: boolean): LocalCommand =>
  on === undefined
    ? { entity, capability: 'switch', action: 'toggle', params: {} }
    : { entity, capability: 'switch', action: 'set', params: { on } };
const mute = (entity: string, muted?: boolean): LocalCommand =>
  muted === undefined
    ? { entity, capability: 'mute', action: 'toggle', params: {} }
    : { entity, capability: 'mute', action: 'set', params: { muted } };
const level = (entity: string, value: number): LocalCommand => ({
  entity,
  capability: 'level',
  action: 'set',
  params: { value },
});

describe('ATEM driver', () => {
  let fake: FakeAtem;
  let driver: DriverInstance;
  let record: ReturnType<typeof recordingContext>['record'];

  const connect = async (mixEffects = 1) => {
    const { ctx, record: r } = recordingContext();
    record = r;
    driver = createAtemDriver({
      createAtem: async () => fake as unknown as AtemLike,
      connectTimeoutMs: 200,
    }).create(ctx);
    await driver.init({ host: '10.0.0.20', mixEffects }, {});
  };

  beforeEach(() => {
    fake = new FakeAtem();
  });

  it('exposes program, preview, cut and auto for one M/E', async () => {
    await connect(1);
    expect(record.entities.map((e) => [e.key, e.name])).toEqual([
      ['me1-program', 'Program'],
      ['me1-preview', 'Preview'],
      ['me1-cut', 'Cut'],
      ['me1-auto', 'Auto'],
    ]);
    expect(record.state.get('me1-program/source-select')).toEqual({
      selected: 'in-1',
      options: [
        { id: 'in-1', label: 'ProPresenter' },
        { id: 'in-2', label: 'Camera 1' },
        { id: 'in-1000', label: 'Color Bars' },
      ],
    });
    expect(record.state.get('me1-preview/source-select')).toMatchObject({ selected: 'in-2' });
  });

  it('labels buses when showing several M/Es, offering only inputs available on each', async () => {
    await connect(4); // the switcher has only 2
    expect(record.entities.filter((e) => e.key.endsWith('program')).map((e) => e.name)).toEqual([
      'M/E 1 Program',
      'M/E 2 Program',
    ]);
    const me2 = record.state.get('me2-program/source-select') as { options: { id: string }[] };
    expect(me2.options.map((o) => o.id)).toContain('in-3');
    const me1 = record.state.get('me1-program/source-select') as { options: { id: string }[] };
    expect(me1.options.map((o) => o.id)).not.toContain('in-3');
  });

  it('sends source changes and transitions to the right M/E', async () => {
    await connect(2);
    await driver.handleCommand(selectCmd('me1-program', 'in-2'));
    await driver.handleCommand(selectCmd('me2-preview', 'in-3'));
    await driver.handleCommand(fire('me2-cut'));
    await driver.handleCommand(fire('me1-auto'));
    expect(fake.calls).toEqual(['program 0 2', 'preview 1 3', 'cut 1', 'auto 0']);
  });

  it('rejects sources not available on that M/E and unknown entities', async () => {
    await connect(2);
    await expect(driver.handleCommand(selectCmd('me1-program', 'in-3'))).rejects.toMatchObject({
      code: 'invalid_params',
    });
    await expect(driver.handleCommand(selectCmd('me1-program', 'in-99'))).rejects.toMatchObject({
      code: 'invalid_params',
    });
    await expect(driver.handleCommand(fire('me3-cut'))).rejects.toMatchObject({
      code: 'unknown_entity',
    });
    await expect(driver.handleCommand(selectCmd('me1-cut', 'in-1'))).rejects.toMatchObject({
      code: 'unsupported',
    });
  });

  it('reports state changes made on the switcher itself', async () => {
    await connect(1);
    fake.change(
      (s) => {
        s.video.mixEffects[0]!.programInput = 2;
      },
      ['video.mixEffects.0.programInput'],
    );
    expect(record.state.get('me1-program/source-select')).toMatchObject({ selected: 'in-2' });

    fake.change(
      (s) => {
        s.inputs[2]!.longName = 'Pastor cam';
      },
      ['inputs.2'],
    );
    expect(record.state.get('me1-program/source-select')).toMatchObject({
      options: expect.arrayContaining([{ id: 'in-2', label: 'Pastor cam' }]),
    });

    // An input can have no name at all, as one does on a real switcher.
    fake.change(
      (s) => {
        s.inputs[2]!.longName = '';
        s.inputs[2]!.shortName = '';
      },
      ['inputs.2'],
    );
    expect(record.state.get('me1-program/source-select')).toMatchObject({
      options: expect.arrayContaining([{ id: 'in-2', label: 'Input 2' }]),
    });
  });

  it('hands reconnection to the host and stops the library on destroy', async () => {
    await connect(1);
    fake.emit('disconnected');
    expect(record.lost).toEqual(['Lost connection to the ATEM']);
    await driver.destroy();
    expect(fake.destroyed).toBe(true);
  });

  it('fails to connect when the ATEM never answers', async () => {
    fake.answer = false;
    await expect(connect()).rejects.toThrow('No answer from the ATEM at 10.0.0.20');
  });

  it('passes on errors from the library while connecting', async () => {
    fake.connectError = new Error('An Application Control policy has blocked this file');
    await expect(connect()).rejects.toThrow('Application Control');
  });

  describe('keyers', () => {
    beforeEach(() => {
      fake.change((s) => {
        s.video.mixEffects[0]!.upstreamKeyers.push(
          ...([{ onAir: false }, { onAir: true }] as never[]),
        );
        s.video.mixEffects[1]!.upstreamKeyers.push(...([{ onAir: false }] as never[]));
        s.video.downstreamKeyers.push(...([{ onAir: false }] as never[]));
      }, []);
    });

    it('shows each as a switch, only for the M/Es shown', async () => {
      await connect(1);
      const keys = record.entities.map((e) => e.key);
      expect(keys).toEqual(
        expect.arrayContaining(['me1-key-1', 'me1-key-2', 'dsk-1', 'dsk-1-auto']),
      );
      expect(keys).not.toContain('me2-key-1');
      expect(record.state.get('me1-key-2/switch')).toEqual({ on: true });
      fake.change(
        (s) => {
          (s.video.downstreamKeyers[0] as { onAir: boolean }).onAir = true;
        },
        ['video.downstreamKeyers.0'],
      );
      expect(record.state.get('dsk-1/switch')).toEqual({ on: true });
      expect(record.entityCalls).toBe(1);
    });

    it('sets, toggles and fades them', async () => {
      await connect(2);
      await driver.handleCommand(toggle('me1-key-1', true));
      await driver.handleCommand(toggle('me1-key-2'));
      await driver.handleCommand(toggle('me2-key-1', true));
      await driver.handleCommand(toggle('dsk-1'));
      await driver.handleCommand(fire('dsk-1-auto'));
      expect(fake.calls).toEqual([
        'usk 0 0 true',
        'usk 0 1 false',
        'usk 1 0 true',
        'dsk 0 true',
        'dsk-auto 0',
      ]);
      await expect(driver.handleCommand(fire('dsk-1'))).rejects.toMatchObject({
        code: 'unsupported',
      });
    });
  });

  describe('macros', () => {
    beforeEach(() => {
      fake.change((s) => {
        s.macro.macroProperties.push(
          { isUsed: true, name: 'Walk in' } as never,
          { isUsed: false, name: '' } as never,
          { isUsed: true, name: '' } as never,
        );
      }, []);
    });

    it('offers the recorded ones by slot, and follows renames', async () => {
      await connect();
      const names = () =>
        record.entities.filter((e) => /^macro-\d/.test(e.key)).map((e) => [e.key, e.name]);
      expect(names()).toEqual([
        ['macro-1', 'Walk in'],
        ['macro-3', 'Macro 3'],
      ]);
      await driver.handleCommand(fire('macro-3'));
      await driver.handleCommand(fire('macro-stop'));
      await driver.handleCommand(fire('macro-continue'));
      expect(fake.calls).toEqual(['macro 2', 'macro-stop', 'macro-continue']);

      fake.change(
        (s) => {
          s.macro.macroProperties[2] = { isUsed: true, name: 'Lower third' } as never;
        },
        ['macro.macroProperties.2'],
      );
      expect(names()[1]).toEqual(['macro-3', 'Lower third']);
    });

    it('says which one is running or waiting', async () => {
      await connect();
      expect(record.state.get('macro-status/status')).toEqual({ value: 'Idle', severity: 'ok' });
      const play = (isWaiting: boolean) =>
        fake.change(
          (s) => {
            s.macro.macroPlayer = { isRunning: true, isWaiting, loop: false, macroIndex: 0 };
          },
          ['macro.macroPlayer'],
        );
      play(false);
      expect(record.state.get('macro-status/status')).toMatchObject({ value: 'Running Walk in' });
      play(true);
      expect(record.state.get('macro-status/status')).toEqual({
        value: 'Walk in: waiting to continue',
        severity: 'warning',
      });
    });
  });

  describe('classic audio', () => {
    beforeEach(() => {
      fake.change((s) => {
        s.audio = {
          channels: {
            1: { sourceType: 0, portType: 1, mixOption: 2, gain: 0 },
            2: { sourceType: 0, portType: 1, mixOption: 0, gain: -Infinity },
            1001: { sourceType: 2, portType: 32, mixOption: 1, gain: 6 },
            2001: { sourceType: 1, portType: 256, mixOption: 1, gain: -60 },
          },
          master: { gain: 0 },
        } as never;
      }, []);
    });

    it('shows levels and mutes, with names from the inputs and jacks', async () => {
      await connect();
      expect(
        record.entities.filter((e) => e.key.startsWith('audio')).map((e) => [e.key, e.name]),
      ).toEqual([
        ['audio-1', 'ProPresenter audio'],
        ['audio-2', 'Camera 1 audio'],
        ['audio-1001', 'XLR audio'],
        ['audio-2001', 'Media player 1 audio'],
        ['audio-master', 'Audio master'],
      ]);
      expect(record.state.get('audio-1/level')).toEqual({ value: 60 / 66, db: 0 });
      expect(record.state.get('audio-1/mute')).toEqual({ muted: false });
      // Silence has no dB value: infinity can't be sent.
      expect(record.state.get('audio-2/level')).toEqual({ value: 0 });
      expect(record.state.get('audio-2/mute')).toEqual({ muted: true });
      expect(record.state.get('audio-1001/level')).toEqual({ value: 1, db: 6 });
      expect(record.state.has('audio-master/mute')).toBe(false);
    });

    it('moves faders, silent at the bottom', async () => {
      await connect();
      await driver.handleCommand(level('audio-1', 1));
      await driver.handleCommand(level('audio-1', 0));
      await driver.handleCommand(level('audio-master', 0.5));
      expect(fake.calls).toEqual([
        'audio 1 gain=6',
        'audio 1 gain=-Infinity',
        'audio-master gain=-27',
      ]);
      await expect(driver.handleCommand(mute('audio-master'))).rejects.toMatchObject({
        code: 'unsupported',
      });
    });

    it('unmutes to audio-follow-video if that is what it was', async () => {
      await connect();
      await driver.handleCommand(mute('audio-1', false)); // already is: left alone
      await driver.handleCommand(mute('audio-1', true));
      fake.change(
        (s) => {
          s.audio!.channels[1]!.mixOption = 0;
        },
        ['audio.channels.1'],
      );
      expect(record.state.get('audio-1/mute')).toEqual({ muted: true });
      await driver.handleCommand(mute('audio-1'));
      await driver.handleCommand(mute('audio-2')); // what it was isn't known: on
      expect(fake.calls).toEqual([
        'audio 1 mixOption=0',
        'audio 1 mixOption=2',
        'audio 2 mixOption=1',
      ]);
    });
  });

  it('controls a Fairlight mixer, whose gains are in hundredths of a dB', async () => {
    const source = (mixOption: number, faderGain: number, supportedMixOptions = [1, 2, 4]) => ({
      properties: { mixOption, faderGain, supportedMixOptions },
    });
    fake.change((s) => {
      s.fairlight = {
        inputs: {
          1: { properties: { inputType: 0 }, sources: { '-65280': source(4, 0) } },
          1301: {
            properties: { inputType: 2, externalPortType: 512 },
            sources: { '-255': source(1, -10000, [1, 4]), '-256': source(2, 1000) },
          },
        },
        master: { properties: { faderGain: -500 } },
      } as never;
    }, []);
    await connect();
    expect(
      record.entities.filter((e) => e.key.startsWith('audio')).map((e) => [e.key, e.name]),
    ).toEqual([
      ['audio-1', 'ProPresenter audio'],
      ['audio-1301-1', 'TS jack audio ch 1'],
      ['audio-1301-2', 'TS jack audio ch 2'],
      ['audio-master', 'Audio master'],
    ]);
    expect(record.state.get('audio-1301-1/level')).toEqual({ value: 1, db: 10 });
    expect(record.state.get('audio-1301-2/level')).toEqual({ value: 0 });
    expect(record.state.get('audio-1301-2/mute')).toEqual({ muted: true });
    expect(record.state.get('audio-master/level')).toMatchObject({ db: -5 });

    await driver.handleCommand(level('audio-1', 0));
    await driver.handleCommand(mute('audio-1'));
    await driver.handleCommand(mute('audio-1301-2', false));
    await driver.handleCommand(level('audio-master', 1));
    expect(fake.calls).toEqual([
      'fairlight 1 -65280 faderGain=-10000',
      'fairlight 1 -65280 mixOption=1',
      'fairlight 1301 -255 mixOption=4',
      'fairlight-master faderGain=1000',
    ]);
  });
});
