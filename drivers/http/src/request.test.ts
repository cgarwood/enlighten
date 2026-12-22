import { describe, expect, it } from 'vitest';
import { validateConfig } from '@enlighten/core';
import { manifest } from './manifest.ts';
import { buildRequest, buildUrl, type Auth } from './request.ts';

const noAuth: Auth = { username: '', password: '', token: '', apiKeyHeader: '', apiKey: '' };

describe('HTTP requests', () => {
  it('puts the path under the base URL', () => {
    expect(buildUrl('http://h:8080/api', '/scenes/1', undefined).href).toBe(
      'http://h:8080/api/scenes/1',
    );
    expect(buildUrl('http://h:8080/api/', '/x', { a: 1, b: true }).href).toBe(
      'http://h:8080/api/x?a=1&b=true',
    );
    expect(buildUrl('http://h', undefined, undefined).href).toBe('http://h/');
  });

  it('never leaves the device, whatever the path says', () => {
    for (const path of ['/\\evil.example/x', '/\\\\evil.example']) {
      expect(() => buildUrl('http://h', path, undefined)).toThrow(/stay under/);
      expect(buildUrl('http://h/api', path, undefined).host).toBe('h');
    }
  });

  it.each([
    '/../admin/users/1',
    '/scenes/../../admin',
    '/%2e%2e/admin',
    '/.%2E\\admin',
    '/..',
    '/../apiary',
    '/..%2fadmin',
    '/x%2f..%2f..%2fadmin',
    '/%2e%2e%5cadmin',
    'ary',
  ])('never leaves the base path: %s', (path) => {
    expect(() => buildUrl('http://h/api', path, undefined)).toThrow(/stay under/);
    expect(() => buildUrl('http://h/api/', path, undefined)).toThrow(/stay under/);
  });

  it.each([
    ['/a/../b', '/api/b'],
    ['/files/a%2Fb', '/api/files/a%2Fb'],
    ['/v1..2/x...y', '/api/v1..2/x...y'],
    ['?input=../x', '/api'],
  ])('still allows %s', (path, pathname) => {
    expect(buildUrl('http://h/api', path, undefined).pathname).toBe(pathname);
  });

  it('refuses a login in the base URL without repeating it', () => {
    for (const url of ['http://tech:hunter2@h/api', 'http://tech:hunter2@', 'http://hunter2@h']) {
      expect(() => buildUrl(url, '/x', undefined)).toThrow(/base URL/);
      expect(() => buildUrl(url, '/x', undefined)).not.toThrow(/hunter2/);
      expect(validateConfig(manifest.configFields, { baseUrl: url }).ok).toBe(false);
    }
    const ok = { baseUrl: 'http://10.0.0.20:8080/api/@me' };
    expect(validateConfig(manifest.configFields, ok).ok).toBe(true);
  });

  it('sends objects as JSON and defaults to POST when there is a body', () => {
    const request = buildRequest('http://h', noAuth, { path: '/x', body: { on: true } });
    expect(request.init.method).toBe('POST');
    expect(request.init.body).toBe('{"on":true}');
    expect(request.init.headers.get('content-type')).toBe('application/json');
    expect(buildRequest('http://h', noAuth, { path: '/x' }).init.method).toBe('GET');
  });

  it('lets the command set its own headers', () => {
    const request = buildRequest('http://h', noAuth, {
      body: '<x/>',
      headers: { 'Content-Type': 'application/xml' },
    });
    expect(request.init.headers.get('content-type')).toBe('application/xml');
  });

  it('adds the configured login', () => {
    const basic = buildRequest('http://h', { ...noAuth, username: 'a', password: 'b' }, {});
    expect(basic.init.headers.get('authorization')).toBe('Basic YTpi');
    const bearer = buildRequest('http://h', { ...noAuth, token: 't' }, {});
    expect(bearer.init.headers.get('authorization')).toBe('Bearer t');
    const key = buildRequest('http://h', { ...noAuth, apiKeyHeader: 'X-Key', apiKey: 'k' }, {});
    expect(key.init.headers.get('x-key')).toBe('k');
  });

  it('refuses a body on GET', () => {
    expect(() => buildRequest('http://h', noAuth, { method: 'GET', body: 'x' })).toThrow(/body/);
  });
});
