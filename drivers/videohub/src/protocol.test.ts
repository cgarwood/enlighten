/**
 * Parser tests. Examples are taken from Blackmagic's "Videohub Ethernet Protocol v2.3"
 * developer document wherever it gives one.
 */
import { describe, expect, it } from 'vitest';
import { BlockParser, PING, interpretBlock, requestBlock, routeCommand } from './protocol.ts';

/** The documented initial dump of a 16×16 Smart Videohub, shortened to 3 ports. */
const INITIAL_DUMP = [
  'PROTOCOL PREAMBLE:',
  'Version: 2.3',
  '',
  'VIDEOHUB DEVICE:',
  'Device present: true',
  'Model name: Blackmagic Smart Videohub',
  'Video inputs: 16',
  'Video processing units: 0',
  'Video outputs: 16',
  'Video monitoring outputs: 0',
  'Serial ports: 0',
  '',
  'INPUT LABELS:',
  '0 VTR 1',
  '1 VTR 2',
  '2 Camera with a long name',
  '',
  'OUTPUT LABELS:',
  '0 Output feed 1',
  '1 Output feed 2',
  '',
  'VIDEO OUTPUT ROUTING:',
  '0 5',
  '1 3',
  '',
  'VIDEO OUTPUT LOCKS:',
  '0 U',
  '1 L',
  '2 O',
  '',
  '',
].join('\n');

const parseAll = (text: string) => new BlockParser().push(text).map(interpretBlock);

describe('BlockParser', () => {
  it('splits the documented initial dump into blocks', () => {
    const blocks = new BlockParser().push(INITIAL_DUMP);
    expect(blocks.map((b) => b.header)).toEqual([
      'PROTOCOL PREAMBLE',
      'VIDEOHUB DEVICE',
      'INPUT LABELS',
      'OUTPUT LABELS',
      'VIDEO OUTPUT ROUTING',
      'VIDEO OUTPUT LOCKS',
    ]);
  });

  it('reassembles blocks split across TCP chunks at any point', () => {
    const whole = new BlockParser().push(INITIAL_DUMP);
    for (let size = 1; size <= 17; size += 4) {
      const parser = new BlockParser();
      const blocks = [];
      for (let i = 0; i < INITIAL_DUMP.length; i += size) {
        blocks.push(...parser.push(INITIAL_DUMP.slice(i, i + size)));
      }
      expect(blocks).toEqual(whole);
    }
  });

  it('accepts CRLF and bare CR line endings, including a CRLF split across chunks', () => {
    const crlf = INITIAL_DUMP.replaceAll('\n', '\r\n');
    expect(new BlockParser().push(crlf)).toEqual(new BlockParser().push(INITIAL_DUMP));

    const parser = new BlockParser();
    expect(parser.push('ACK\r')).toEqual([]);
    expect(parser.push('\n\r\n')).toEqual([{ header: 'ACK', lines: [] }]);

    // A bare CR ends a line, but one at the very end of a chunk waits for the next byte.
    expect(new BlockParser().push('ACK\r\rNAK\r\r')).toEqual([{ header: 'ACK', lines: [] }]);
  });

  it('keeps an incomplete block until its blank line arrives', () => {
    const parser = new BlockParser();
    expect(parser.push('VIDEO OUTPUT ROUTING:\n7 2\n')).toEqual([]);
    expect(parser.push('\n')).toEqual([{ header: 'VIDEO OUTPUT ROUTING', lines: ['7 2'] }]);
  });
});

describe('interpretBlock', () => {
  it('reads the preamble and device information', () => {
    const [preamble, device] = parseAll(INITIAL_DUMP);
    expect(preamble).toEqual({ type: 'preamble', version: '2.3' });
    expect(device).toEqual({
      type: 'device',
      device: {
        present: true,
        presence: 'true',
        modelName: 'Blackmagic Smart Videohub',
        videoInputs: 16,
        videoOutputs: 16,
      },
    });
  });

  it('treats a missing device or one needing a firmware update as not present', () => {
    expect(parseAll('VIDEOHUB DEVICE:\nDevice present: false\n\n')[0]).toMatchObject({
      device: { present: false },
    });
    // The document prints this value as "needs _ update"; any value other than "true" counts.
    expect(parseAll('VIDEOHUB DEVICE:\nDevice present: needs_update\n\n')[0]).toMatchObject({
      device: { present: false, presence: 'needs_update' },
    });
  });

  it('reads labels with spaces, and empty labels', () => {
    const messages = parseAll(INITIAL_DUMP);
    expect(messages[2]).toEqual({
      type: 'input-labels',
      labels: new Map([
        [0, 'VTR 1'],
        [1, 'VTR 2'],
        [2, 'Camera with a long name'],
      ]),
    });
    expect(parseAll('OUTPUT LABELS:\n4\n5 \n\n')[0]).toEqual({
      type: 'output-labels',
      labels: new Map([
        [4, ''],
        [5, ''],
      ]),
    });
  });

  it('reads routing and locks, including partial updates', () => {
    const messages = parseAll(INITIAL_DUMP);
    expect(messages[4]).toEqual({
      type: 'output-routing',
      routes: new Map([
        [0, 5],
        [1, 3],
      ]),
    });
    expect(messages[5]).toEqual({
      type: 'output-locks',
      locks: new Map([
        [0, 'unlocked'],
        [1, 'locked'],
        [2, 'owned'],
      ]),
    });
    // The document's example of a change: only the changed line is sent.
    expect(parseAll('VIDEO OUTPUT ROUTING:\n7 2\n\n')[0]).toEqual({
      type: 'output-routing',
      routes: new Map([[7, 2]]),
    });
  });

  it('skips lines it does not understand, as the protocol requires', () => {
    expect(parseAll('VIDEO OUTPUT ROUTING:\n0 1\ngarbage\n2 x\n3 4\n\n')[0]).toEqual({
      type: 'output-routing',
      routes: new Map([
        [0, 1],
        [3, 4],
      ]),
    });
    expect(parseAll('VIDEO OUTPUT LOCKS:\n0 Q\n1 U\n\n')[0]).toEqual({
      type: 'output-locks',
      locks: new Map([[1, 'unlocked']]),
    });
  });

  it('reports ACK, NAK and blocks it does not use', () => {
    expect(parseAll('ACK\n\nNAK\n\nSERIAL PORT LABELS:\n0 Deck 1\n\n')).toEqual([
      { type: 'ack' },
      { type: 'nak' },
      { type: 'other', header: 'SERIAL PORT LABELS' },
    ]);
  });
});

describe('commands', () => {
  it('formats the documented route change, ping and status request', () => {
    // "to change the route of output port 8 to input port 3"
    expect(routeCommand(7, 2)).toBe('VIDEO OUTPUT ROUTING:\n7 2\n\n');
    expect(PING).toBe('PING:\n\n');
    expect(requestBlock('OUTPUT LABELS')).toBe('OUTPUT LABELS:\n\n');
  });
});
