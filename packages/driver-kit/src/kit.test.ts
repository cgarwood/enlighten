import http from 'node:http';
import { Socket } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LocalEntityDefinition } from '@enlighten/core';
import { connectTcp, fetchDevice, reasonOf } from './index.ts';
import { closeServer, freeTcpPort, listenLocally, recordingContext } from './testing/index.ts';

describe('reasonOf', () => {
  it('prefers the cause, then its code, then the message', () => {
    expect(reasonOf(new Error('fetch failed', { cause: new Error('refused') }))).toBe('refused');
    const unnamed = Object.assign(new Error(''), { code: 'ECONNREFUSED' });
    expect(reasonOf(new Error('fetch failed', { cause: unnamed }))).toBe('ECONNREFUSED');
    expect(reasonOf(new Error('plain'))).toBe('plain');
    expect(reasonOf('text')).toBe('text');
  });
});

describe('fetchDevice', () => {
  let server: http.Server;
  let base: string;
  const get = (url: string) =>
    fetchDevice(url, { device: 'the lamp', timeoutMs: 200, read: (r) => r.text() });

  beforeEach(async () => {
    server = http.createServer((req, res) => {
      if (req.url === '/stalls') res.writeHead(200).write('half');
      else res.writeHead(418).end('teapot');
    });
    base = `http://127.0.0.1:${await listenLocally(server)}`;
  });
  afterEach(() => closeServer(server));

  it('leaves an error status to the caller', async () => {
    const { response, body } = await get(`${base}/`);
    expect([response.status, body]).toEqual([418, 'teapot']);
  });

  it('times out a device that stops half way through its answer', async () => {
    await expect(get(`${base}/stalls`)).rejects.toMatchObject({
      code: 'timeout',
      message: 'The lamp didn’t answer',
    });
  });

  it('says why a device cannot be reached', async () => {
    await expect(get(`http://127.0.0.1:${await freeTcpPort()}/`)).rejects.toMatchObject({
      code: 'unavailable',
      message: expect.stringMatching(/^Can’t reach the lamp: .*ECONNREFUSED/) as string,
    });
  });
});

describe('connectTcp', () => {
  it('rejects when refused, and when nothing answers in time', async () => {
    const socket = new Socket();
    const port = await freeTcpPort();
    await expect(connectTcp(socket, { host: '127.0.0.1', port, timeoutMs: 1_000 })).rejects.toThrow(
      /ECONNREFUSED/,
    );
    // A socket that never gets anywhere, whatever this computer's network does.
    const stuck = new Socket();
    stuck.connect = () => stuck;
    await expect(connectTcp(stuck, { host: 'lamp', port: 9, timeoutMs: 50 })).rejects.toThrow(
      'No connection to lamp:9 within 50 ms',
    );
  });
});

describe('recordingContext', () => {
  const lamp: LocalEntityDefinition = { key: 'lamp', name: 'Lamp', capabilities: { switch: {} } };

  it('records state only for declared entities, as the server does', () => {
    const { ctx, record } = recordingContext();
    ctx.updateState('lamp', 'switch', { on: true });
    expect(record.state.size).toBe(0);
    ctx.setEntities([lamp]);
    ctx.updateState('lamp', 'switch', { on: true });
    expect(record.state.get('lamp/switch')).toEqual({ on: true });
  });

  it('throws on what the server would refuse', () => {
    const { ctx } = recordingContext();
    expect(() => ctx.setEntities([{ ...lamp, key: 'Not a key!' }])).toThrow(/would drop entity/);
    expect(() => ctx.setEntities([lamp, lamp])).toThrow(/twice/);
    ctx.setEntities([lamp]);
    expect(() => ctx.updateState('lamp', 'mute', { muted: true })).toThrow(/has no mute/);
    expect(() => ctx.updateState('lamp', 'switch', { on: 'yes' } as never)).toThrow(/would drop/);
  });
});
