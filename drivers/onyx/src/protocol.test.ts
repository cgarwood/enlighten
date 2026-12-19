import { describe, expect, it } from 'vitest';
import {
  ReplyParser,
  commands,
  managerVersion,
  parseActiveReply,
  parseCuelistSpec,
  parseListReply,
  parseYesNo,
  type Reply,
} from './protocol.ts';

const parse = (...chunks: string[]) => {
  const parser = new ReplyParser();
  return chunks.flatMap((c) => parser.push(c));
};

describe('ReplyParser', () => {
  it('reads Manager’s welcome banner as one info reply', () => {
    const [banner] = parse(
      '200-*************Welcome to Onyx Manager v4.0.1010 build 0!*************\r\n',
      '200-Type HELP for a list of available commands\r\n200\r\n',
    );
    expect(banner).toEqual({
      kind: 'info',
      code: 200,
      lines: [
        '*************Welcome to Onyx Manager v4.0.1010 build 0!*************',
        'Type HELP for a list of available commands',
      ],
    });
    expect(managerVersion(banner!)).toBe('4.0.1010');
  });

  it('reads an unknown-command error with the command echoed', () => {
    const [reply] = parse(
      '400-I never heard that command before... are you sure?\r\n400-Type HELP for a list of commands\r\n400 hello\r\n',
    );
    expect(reply).toMatchObject({ kind: 'info', code: 400 });
    expect((reply as { lines: string[] }).lines.at(-1)).toBe('hello');
  });

  it('reads data replies split across chunks', () => {
    const replies = parse(
      '200 Ok\r\n00006 - Morning ',
      'Prayer\r\n.\r\n200 Ok\r\nNo Active Qlist in List\r\n.\r\n',
    );
    expect(replies).toEqual([
      {
        kind: 'data',
        code: 200,
        status: 'Ok',
        lines: ['00006 - Morning Prayer'],
        terminated: true,
      },
      {
        kind: 'data',
        code: 200,
        status: 'Ok',
        lines: ['No Active Qlist in List'],
        terminated: true,
      },
    ]);
  });

  it('closes a data reply that never sent its "." when the next reply starts', () => {
    const replies = parse('200 Ok\r\n200 Ok\r\n00018 - Actual Chaos\r\n.\r\n');
    expect(replies.map((r) => (r as { lines: string[] }).lines)).toEqual([
      [],
      ['00018 - Actual Chaos'],
    ]);
    expect((replies[0] as { terminated: boolean }).terminated).toBe(false);
  });

  it('closes an open data reply on flush', () => {
    const parser = new ReplyParser();
    expect(parser.push('200 Ok\r\nYes\r\n')).toEqual([]);
    expect(parser.open).toBe(true);
    expect(parser.flush()).toEqual([
      { kind: 'data', code: 200, status: 'Ok', lines: ['Yes'], terminated: false },
    ]);
    expect(parser.open).toBe(false);
  });

  it('reads a bare "400" from ONYX’s own server as a complete error', () => {
    expect(parse('400\r\n')).toEqual([
      { kind: 'data', code: 400, status: '', lines: [], terminated: true },
    ]);
  });

  it('passes other lines through as text', () => {
    expect(parse('something else\r\n')).toEqual([{ kind: 'text', text: 'something else' }]);
  });
});

const data = (...lines: string[]): Reply => ({
  kind: 'data',
  code: 200,
  status: 'Ok',
  lines,
  terminated: true,
});

describe('reading replies', () => {
  it('reads QLList', () => {
    expect(parseListReply(data('00002 - House Lights', '00101 - BOL 8/26'))).toEqual([
      { number: 2, name: 'House Lights' },
      { number: 101, name: 'BOL 8/26' },
    ]);
  });

  it('reads QLActive, including none active', () => {
    expect(parseActiveReply(data('00018 - Actual Chaos', '00101 - BOL 8/26'))).toEqual(
      new Set([18, 101]),
    );
    expect(parseActiveReply(data('No Active Qlist in List'))).toEqual(new Set());
  });

  it('refuses a reply that belongs to some other command', () => {
    expect(parseActiveReply(data('MxCmd:[0003] GOTO CUE - CueListId:1 CueId:2'))).toBeUndefined();
    expect(parseActiveReply(data())).toBeUndefined();
    expect(parseListReply(data('Yes'))).toBeUndefined();
    expect(
      parseActiveReply({ kind: 'data', code: 400, status: '', lines: [], terminated: true }),
    ).toBeUndefined();
  });

  it('reads Yes/No', () => {
    expect(parseYesNo(data('Yes'))).toBe(true);
    expect(parseYesNo(data('No'))).toBe(false);
    expect(parseYesNo(data('Maybe'))).toBeUndefined();
  });
});

describe('commands', () => {
  it('formats commands as the manual shows them', () => {
    expect(commands.go(14)).toBe('GQL 14');
    expect(commands.release(14)).toBe('RQL 14');
    expect(commands.pause(4)).toBe('PQL 4');
    expect(commands.level(12, 255)).toBe('SetQLLevel 12,255');
    expect(commands.level(12, 300)).toBe('SetQLLevel 12,255');
    expect(() => commands.go(0)).toThrow();
  });
});

describe('parseCuelistSpec', () => {
  it('reads numbers, ranges and names', () => {
    expect([...parseCuelistSpec('1-3, 101; 5=Walk-in; 12 = Sermon ')]).toEqual([
      [1, undefined],
      [2, undefined],
      [3, undefined],
      [101, undefined],
      [5, 'Walk-in'],
      [12, 'Sermon'],
    ]);
  });

  it('keeps a name given before the same number appears in a range', () => {
    expect(parseCuelistSpec('2=Wash; 1-3').get(2)).toBe('Wash');
  });

  it('is empty for an empty field', () => {
    expect(parseCuelistSpec('  ').size).toBe(0);
  });

  it('rejects nonsense', () => {
    expect(() => parseCuelistSpec('one')).toThrow(/Cuelists/);
    expect(() => parseCuelistSpec('5-2')).toThrow(/backwards/);
    expect(() => parseCuelistSpec('0')).toThrow(/within/);
  });
});
