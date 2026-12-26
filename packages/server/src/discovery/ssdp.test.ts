import { createSocket } from 'node:dgram';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { friendlyName, parseAnswer, searchSsdp } from './ssdp.ts';

const answer = (location: string, st = 'roku:ecp') =>
  `HTTP/1.1 200 OK\r\nCache-Control: max-age=3600\r\nST: ${st}\r\nUSN: uuid:roku:ecp:P0A07\r\nLOCATION: ${location}\r\n\r\n`;

describe('SSDP', () => {
  it('reads an answer', () => {
    expect(parseAnswer(answer('http://192.0.2.9:8060/'), '192.0.2.9')).toMatchObject({
      st: 'roku:ecp',
      usn: 'uuid:roku:ecp:P0A07',
    });
  });

  it('only believes one that describes the device it came from', () => {
    for (const location of ['http://192.0.2.10:8060/', 'https://192.0.2.9/', 'file:///x', 'no']) {
      expect(parseAnswer(answer(location), '192.0.2.9')).toBeUndefined();
    }
    expect(parseAnswer(answer('http://127.0.0.1/'), '127.0.0.1')).toBeUndefined();
    expect(parseAnswer('NOTIFY * HTTP/1.1\r\n', '192.0.2.9')).toBeUndefined();
  });

  it('reads the name from a description', () => {
    expect(friendlyName('<a><friendlyName>Lobby &amp; Caf&eacute;</friendlyName></a>')).toBe(
      'Lobby & Caf&eacute;',
    );
    expect(friendlyName('<a/>')).toBeUndefined();
  });

  it('asks, listens and looks the name up', async () => {
    const web = createServer((_request, response) =>
      response.end('<root><friendlyName>Lobby TV</friendlyName></root>'),
    );
    await new Promise<void>((resolve) => web.listen(0, '127.0.0.1', resolve));
    const { port } = web.address() as AddressInfo;
    const device = createSocket('udp4');
    const questions: string[] = [];
    device.on('message', (message, sender) => {
      questions.push(message.toString());
      for (const st of ['roku:ecp', 'upnp:rootdevice']) {
        device.send(answer(`http://127.0.0.1:${port}/`, st), sender.port, sender.address);
      }
    });
    await new Promise<void>((resolve) => device.bind(0, '127.0.0.1', resolve));
    try {
      const found = await searchSsdp(['roku:ecp'], {
        waitMs: 300,
        from: ['127.0.0.1'],
        to: { address: '127.0.0.1', port: device.address().port },
        // The real one refuses this computer's own addresses.
        parse: (text) => {
          const parsed = parseAnswer(text.replaceAll('127.0.0.1', '192.0.2.9'), '192.0.2.9');
          return parsed && { ...parsed, location: new URL(`http://127.0.0.1:${port}/`) };
        },
      });
      expect(questions[0]).toMatch(/^M-SEARCH \* HTTP\/1\.1\r\n[^]*ST: roku:ecp\r\n\r\n$/);
      expect(found).toEqual([
        {
          key: 'uuid:roku:ecp:p0a07',
          source: 'ssdp',
          service: 'roku:ecp',
          name: 'Lobby TV',
          host: '127.0.0.1',
          port,
          addresses: ['127.0.0.1'],
          txt: { usn: 'uuid:roku:ecp:P0A07' },
        },
      ]);
    } finally {
      device.close();
      web.close();
    }
  });
});
