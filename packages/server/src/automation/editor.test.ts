import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CommandResult } from '@enlighten/core';
import { silentLogger } from '../logger.ts';
import { StateStore } from '../state/store.ts';
import { AutomationEditor } from './editor.ts';
import { AutomationService, LOCK_FILE } from './service.ts';
import { ServiceLock } from './service-lock.ts';
import { SystemDevice } from './system-device.ts';

let root: string;
let service: AutomationService;
let editor: AutomationEditor;
const write = (file: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
};
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');

const OFF = 'scripts/off.yaml';
const off = (delay = 1) =>
  `# Everything off.\nalias: Room off\nsequence:\n  - delay: ${delay} # let it settle\n`;

function setup() {
  const store = new StateStore({ site: 'demo', room: 'main' }, silentLogger);
  store.setDeviceEntities('k3x9', [{ key: 'amp', name: 'Amp rack', capabilities: { switch: {} } }]);
  const device = new SystemDevice(store);
  service = new AutomationService({
    root,
    store,
    device,
    lock: new ServiceLock({
      device,
      load: () => undefined,
      save: () => {},
      log: silentLogger,
    }),
    execute: async (): Promise<CommandResult> => ({ ok: true }),
    room: () => ({ site: { id: 'demo' }, room: { id: 'main' } }),
    devices: () => [{ id: 'k3x9', label: 'Mixer (sim)' }],
    loadEnabled: () => undefined,
    saveEnabled: () => {},
    log: silentLogger,
  });
  service.reload();
  editor = new AutomationEditor({ automations: service, log: silentLogger });
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'enlighten-auto-editor-'));
  write(OFF, off());
  setup();
});
afterEach(() => {
  service.stop();
  rmSync(root, { recursive: true, force: true });
});

const publish = (file: string, text: string | null, more = {}) =>
  editor.publish({ file, base: editor.open(file).hash, text, ...more }, 'ada');

describe('AutomationEditor', () => {
  it('keeps a draft apart until it is published, comments and all', () => {
    const { hash, text } = editor.open(OFF);
    expect(text).toBe(off());
    editor.saveDraft({ file: OFF, base: hash, text: off(2) }, 'ada');
    expect(read(OFF)).toBe(off());
    expect(editor.open(OFF).draft).toMatchObject({ text: off(2), updatedBy: 'ada' });
    expect(editor.files()).toMatchObject([
      { file: OFF, items: ['script.off'], draft: { updatedBy: 'ada' } },
      { file: 'service-lock.yaml', hash: null },
    ]);

    expect(publish(OFF, off(2))).toMatchObject({ ok: true });
    expect(read(OFF)).toBe(off(2));
    expect(editor.open(OFF).draft).toBeNull();

    const [entry] = editor.open(OFF).history;
    expect(entry).toMatchObject({ by: 'ada', files: { [OFF]: true } });
    expect(editor.oldText(entry!.id, OFF)).toBe(off());
  });

  it('drops a draft that is back to what the file says', () => {
    editor.saveDraft({ file: OFF, base: null, text: off(2) }, 'ada');
    expect(editor.saveDraft({ file: OFF, base: null, text: off() }, 'ada')).toBeNull();
    expect(editor.open(OFF).draft).toBeNull();
  });

  it('refuses errors, with their lines, and changes nothing', () => {
    const typo = off().replace('sequence', 'sequense');
    expect(publish(OFF, typo)).toMatchObject({
      ok: false,
      reason: 'invalid',
      issues: expect.arrayContaining([expect.objectContaining({ severity: 'error', file: OFF })]),
    });
    expect(editor.check(OFF, 'alias: [\n').some((i) => i.severity === 'error')).toBe(true);
    expect(editor.check(OFF, '# nothing\n')[0]?.message).toMatch(/empty/);
    expect(read(OFF)).toBe(off());
    expect(service.issues().issues).toEqual([]);
    expect(editor.history()).toEqual([]);
  });

  it('refuses an id another file already has, whichever comes first', () => {
    const issues = editor.check('scripts/a.yaml', `id: off\n${off()}`);
    expect(issues).toMatchObject([{ severity: 'error', file: OFF }]);
  });

  it('checks a piece by the files that include it, or alone when none do', () => {
    write('scripts/_wait.yaml', '- delay: 1\n');
    write(OFF, 'sequence: !include _wait.yaml\n');
    service.reload();
    expect(editor.check('scripts/_wait.yaml', '- delay: 2\n')).toEqual([]);
    expect(editor.check('scripts/_wait.yaml', '- dellay: 2\n')).toMatchObject([
      { severity: 'error' },
    ]);
    // Removing it breaks the script.
    expect(publish('scripts/_wait.yaml', null)).toMatchObject({ ok: false, reason: 'invalid' });
    expect(editor.check('scripts/_other.yaml', 'a: [\n')).toHaveLength(1);
  });

  it('warns about references that go nowhere, but publishes', () => {
    const text = off().replace('delay: 1', 'action: switch.set\n    target: { entity: nope }');
    expect(editor.check(OFF, text)).toMatchObject([
      { severity: 'error' }, // data is missing
      { severity: 'warning', line: 5 },
    ]);
    const whole = text.replace('{ entity: nope }', '{ entity: nope }\n    data: { on: true }');
    expect(publish(OFF, whole)).toMatchObject({ ok: true });
  });

  it('notices a file changed on disk since', () => {
    const { hash } = editor.open(OFF);
    write(OFF, off(5));
    const change = { file: OFF, base: hash, text: off(2) };
    expect(editor.publish(change, 'ada')).toEqual({ ok: false, reason: 'conflict' });
    expect(editor.publish({ ...change, overwrite: true }, 'ada')).toMatchObject({ ok: true });
  });

  it('asks before stopping something that is running', async () => {
    service.routine('script.off')!.start({ kind: 'system' }, 'test');
    // A comment changes nothing it does.
    expect(publish(OFF, `# More.\n${off()}`)).toMatchObject({ ok: true });
    expect(service.routine('script.off')!.state.state).toBe('running');
    expect(publish(OFF, off(2))).toEqual({ ok: false, reason: 'running', names: ['Room off'] });
    expect(publish(OFF, off(2), { stop: true })).toMatchObject({ ok: true });
  });

  it('creates and deletes files, and knows what uses them', () => {
    const file = 'automations/night.yaml';
    const text =
      'triggers: [{ trigger: startup }]\nactions: [{ action: run.start, target: { entity: script.off } }]';
    expect(publish(file, text)).toMatchObject({ ok: true });
    expect(read(file)).toBe(`${text}\n`);
    expect(service.list().map((i) => i.key)).toEqual(['automation.night', 'script.off']);
    expect(service.usesOf('enlighten', { key: 'script.off', besides: OFF })).toEqual([
      { kind: 'automation', name: 'night' },
    ]);
    expect(service.usesOf('enlighten', { key: 'automation.night' })).toEqual([]);

    expect(publish(file, null)).toEqual({ ok: true, hash: null });
    expect(existsSync(path.join(root, file))).toBe(false);
    expect(editor.oldText(editor.history()[0]!.id, file)).toBe(`${text}\n`);
  });

  it('edits checklists as YAML, like scenes', () => {
    const file = 'checklists/between.yaml';
    const bad = 'sections:\n  - items:\n      - { id: a, title: A }\n      - { id: a, title: B }\n';
    expect(publish(file, bad)).toMatchObject({
      ok: false,
      reason: 'invalid',
      issues: [{ line: 4, message: 'Another item already has the id "a"' }],
    });
    expect(
      publish(file, 'alias: Between\nsections:\n  - items: [{ id: a, title: A }]'),
    ).toMatchObject({ ok: true });
    expect(editor.files().find((f) => f.file === file)?.items).toEqual(['checklist.between']);
    expect(() => editor.readForm(file, 'sections: []\n')).toThrow(/as YAML/);
  });

  it("keeps the file's Windows line endings", () => {
    write(OFF, off().replace(/\n/g, '\r\n'));
    expect(editor.open(OFF).text).toBe(off());
    expect(publish(OFF, off(2))).toMatchObject({ ok: true });
    expect(read(OFF)).toBe(off(2).replace(/\n/g, '\r\n'));
  });

  it('opens only automation files', () => {
    for (const file of [
      'main/dashboard.yaml',
      'entities.yaml',
      'scripts/../entities.yaml',
      'scripts\\..\\x.yaml',
      'scripts/.hidden.yaml',
      'scripts/a.yaml:stream.yaml',
      'scripts/a.txt',
      'scripts',
      '/scripts/a.yaml',
      '',
    ]) {
      expect(() => editor.open(file), file).toThrow(/can't open/);
      expect(() => editor.saveDraft({ file, base: null, text: '' }, 'ada'), file).toThrow();
      expect(() => publishRaw(file), file).toThrow();
    }
  });
  const publishRaw = (file: string) => editor.publish({ file, base: null, text: 'a: 1' }, 'ada');

  it('names entities for completion as config would', () => {
    expect(service.refs()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ref: 'mixer-sim/amp',
          id: expect.stringMatching(/\/k3x9\/amp$/) as string,
          name: 'Amp rack',
          capabilities: ['switch'],
        }),
        expect.objectContaining({ ref: 'script.off', name: 'Room off', capabilities: ['run'] }),
      ]),
    );
  });

  describe('forms', () => {
    it('reads text into a value with comments as notes, and writes it back for publishing', () => {
      const form = editor.readForm(OFF, read(OFF));
      expect(form.value).toEqual({
        notes: 'Everything off.',
        alias: 'Room off',
        sequence: [{ notes: 'delay — let it settle', delay: 1 }],
      });
      expect(form.editable).toBe(true);
      expect(form.lines[1]).toEqual(['alias']);
      const { text } = editor.writeForm(OFF, {
        ...(form.value as object),
        sequence: [{ delay: 2 }],
      });
      expect(text).toBe('notes: Everything off.\nalias: Room off\nsequence:\n  - delay: 2\n');
      expect(editor.check(OFF, text)).toEqual([]);
      const hash = editor.open(OFF).hash;
      expect(editor.publish({ file: OFF, base: hash, text }, 'ada')).toMatchObject({ ok: true });
      expect(read(OFF)).toBe(text);
    });

    it('leaves files that say editor: false to the YAML editor', () => {
      expect(editor.readForm(OFF, `editor: false\n${off()}`).editable).toBe(false);
    });

    it('has forms only for automations and scripts, and says where YAML won’t parse', () => {
      expect(() => editor.readForm('scenes/a.yaml', 'entities: {}\n')).toThrow(/as YAML/);
      expect(() => editor.writeForm(LOCK_FILE, {})).toThrow(/as YAML/);
      expect(() => editor.readForm(OFF, 'alias: [\n')).toThrow(/line/);
    });
  });
});
