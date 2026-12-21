import { describe, expect, it } from 'vitest';
import { encodeCommand, LineSplitter, MAX_LINE, parseLine } from './protocol.ts';

describe('RossTalk lines', () => {
  it('ends a command with CR LF', () => {
    expect(encodeCommand(' GPI 5 ')).toBe('GPI 5\r\n');
  });

  it('splits a line into command and args, upper-casing the command', () => {
    expect(parseLine('gpi 5')).toEqual({ command: 'GPI', args: '5', text: 'GPI 5' });
    expect(parseLine('CC   2:7  ')).toEqual({ command: 'CC', args: '2:7', text: 'CC 2:7' });
    expect(parseLine('TAKE')).toEqual({ command: 'TAKE', args: '', text: 'TAKE' });
    expect(parseLine('   ')).toBeUndefined();
  });

  it('reads lines ended by CR LF, LF or CR, across chunks', () => {
    const lines = new LineSplitter();
    expect(lines.push('GPI 1\r\nGP')).toEqual(['GPI 1', '']);
    expect(lines.push('I 2\nMEM 3\r')).toEqual(['GPI 2', 'MEM 3']);
    expect(lines.end()).toEqual([]);
  });

  it('keeps the last command of a sender that closes without a line break', () => {
    const lines = new LineSplitter();
    expect(lines.push('GPI 9')).toEqual([]);
    expect(lines.end()).toEqual(['GPI 9']);
  });

  it('drops an over-long line but not the next one', () => {
    const lines = new LineSplitter();
    expect(lines.push('X'.repeat(MAX_LINE + 5))).toEqual([]);
    expect(lines.push('YYY\nGPI 1\n')).toEqual(['GPI 1']);
  });
});
