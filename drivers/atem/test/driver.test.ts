/**
 * ATEM driver tests against a fake switcher that stands in for `atem-connection`'s `Atem`.
 * They check the driver's mapping and lifecycle, not the ATEM protocol itself (that is the
 * library's job); no real switcher has been tested yet.
 */
import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AtemState } from 'atem-connection';
import type {
  DriverContext,
  DriverInstance,
  LocalCommand,
  LocalEntityDefinition,
} from '@enlighten/core';
import { createAtemDriver, type AtemLike } from '../src/index.ts';

const ME1 = 1;
const ME2 = 2;

function input(inputId: number, longName: string, meAvailability = ME1 | ME2) {
  return { inputId, longName, shortName: longName.slice(0, 4), meAvailability };
}

class FakeAtem extends EventEmitter {
  calls: string[] = [];
  connectError: Error | undefined;
  answer = true;
  destroyed = false;
  state = {
    info: { productIdentifier: 'ATEM Fake 2 M/E', capabilities: { mixEffects: 2 } },
    video: {
      mixEffects: [
        { programInput: 1, previewInput: 2 },
        { programInput: 3, previewInput: 1 },
      ],
    },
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

  /** Change state the way the library reports it: mutate, then emit the changed paths. */
  change(mutate: (state: AtemState) => void, paths: string[]) {
    mutate(this.state);
    this.emit('stateChanged', this.state, paths);
  }
}

function recordingContext() {
  const record = {
    entities: [] as LocalEntityDefinition[],
    state: new Map<string, unknown>(),
    lost: [] as string[],
  };
  const ctx: DriverContext = {
    deviceId: 'atem',
    log: () => {},
    updateStatus: () => {},
    setEntities: (entities) => (record.entities = entities),
    updateState: (key, _capability, state) => record.state.set(key, state),
    setEntityAvailability: () => {},
    publishTelemetry: () => {},
    emitEvent: () => {},
    connectionLost: (reason) => record.lost.push(reason),
  };
  return { ctx, record };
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
    expect(record.state.get('me1-program')).toEqual({
      selected: 'in-1',
      options: [
        { id: 'in-1', label: 'ProPresenter' },
        { id: 'in-2', label: 'Camera 1' },
        { id: 'in-1000', label: 'Color Bars' },
      ],
    });
    expect(record.state.get('me1-preview')).toMatchObject({ selected: 'in-2' });
  });

  it('labels buses when showing several M/Es, offering only inputs available on each', async () => {
    await connect(4); // the switcher has only 2
    expect(record.entities.filter((e) => e.key.endsWith('program')).map((e) => e.name)).toEqual([
      'M/E 1 Program',
      'M/E 2 Program',
    ]);
    const me2 = record.state.get('me2-program') as { options: { id: string }[] };
    expect(me2.options.map((o) => o.id)).toContain('in-3');
    const me1 = record.state.get('me1-program') as { options: { id: string }[] };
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
    expect(record.state.get('me1-program')).toMatchObject({ selected: 'in-2' });

    fake.change(
      (s) => {
        s.inputs[2]!.longName = 'Pastor cam';
      },
      ['inputs.2'],
    );
    expect(record.state.get('me1-program')).toMatchObject({
      options: expect.arrayContaining([{ id: 'in-2', label: 'Pastor cam' }]),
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
});
