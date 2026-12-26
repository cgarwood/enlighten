import { describe, expect, it } from 'vitest';
import { isVirtual, onNetwork, rankAddresses } from './addresses.ts';
import { decodeTxt, GONE_AFTER_MS, MdnsCache, type DnsRecord } from './mdns-cache.ts';
import type { Sighting } from './sighting.ts';

const TYPE = '_blackmagic._tcp.local';
const NAME = `Main 4.0 ATEM.${TYPE}`;
const ptr = (ttl = 120): DnsRecord => ({ type: 'PTR', name: TYPE, ttl, data: NAME });
const srv: DnsRecord = {
  type: 'SRV',
  name: NAME,
  ttl: 120,
  data: { target: 'atem.local', port: 9910 },
};
const txt: DnsRecord = { type: 'TXT', name: NAME, ttl: 120, data: [Buffer.from('Class=Atem')] };
const a = (address: string): DnsRecord => ({
  type: 'A',
  name: 'ATEM.local',
  ttl: 120,
  data: address,
});

function setUp() {
  const seen: Sighting[] = [];
  const gone: string[] = [];
  const asked: string[] = [];
  const clock = { now: 1_000_000 };
  const cache = new MdnsCache({
    report: (s) => seen.push(s),
    gone: (key) => gone.push(key),
    ask: (fqdn, host) => asked.push(`${fqdn} ${host ?? '-'}`),
    networks: () => [{ address: '192.0.2.5', netmask: '255.255.255.0' }],
    now: () => clock.now,
  });
  cache.setTypes(['blackmagic.tcp']);
  return { seen, gone, asked, clock, cache };
}

describe('putting mDNS answers together', () => {
  it('reads a whole answer once, with a dotted name', () => {
    const { cache, seen, asked } = setUp();
    expect(cache.questions).toEqual([TYPE]);
    const packet = { answers: [ptr()], additionals: [a('192.0.2.9'), srv, txt] };
    cache.receive(packet, '192.0.2.9');
    cache.receive(packet, '192.0.2.9');
    expect(seen).toEqual([
      {
        key: NAME.toLowerCase(),
        source: 'mdns',
        service: 'blackmagic.tcp',
        name: 'Main 4.0 ATEM',
        host: 'atem.local',
        port: 9910,
        addresses: ['192.0.2.9'],
        txt: { class: 'Atem' },
      },
    ]);
    expect(asked).toEqual([]);
  });

  it('asks for what is missing, and takes it from later packets', () => {
    const { cache, seen, asked } = setUp();
    cache.receive({ answers: [ptr()] }, '192.0.2.9');
    cache.receive({ answers: [srv, txt] }, '192.0.2.9');
    expect(seen).toEqual([]);
    expect(asked).toEqual([`${NAME} -`, `${NAME} atem.local`]);
    cache.receive({ answers: [a('192.0.2.9')] }, '192.0.2.9');
    expect(seen).toHaveLength(1);
  });

  it('gathers the addresses of several adapters, and settles on one that can be reached', () => {
    const { cache, seen, clock } = setUp();
    const round = () => {
      cache.receive({ answers: [ptr(), srv, a('172.19.16.1')] }, '172.19.16.1');
      clock.now += 50;
      cache.receive({ answers: [ptr(), srv, a('192.0.2.9')] }, '192.0.2.9');
      // Repeated by a router.
      cache.receive({ answers: [ptr(), srv, a('192.0.2.9')] }, '192.0.2.1');
    };
    round();
    expect(seen.at(-1)!.addresses).toEqual(['192.0.2.9', '172.19.16.1']);
    const reports = seen.length;
    clock.now += 5 * 60_000;
    round();
    clock.now += 5 * 60_000;
    round();
    expect(seen.at(-1)!.addresses).toEqual(['192.0.2.9', '172.19.16.1']);
    // At most one passing change per round, never a wrong last word.
    expect(seen.length - reports).toBeLessThanOrEqual(4);
  });

  it('drops an address that is no longer announced', () => {
    const { cache, seen, clock } = setUp();
    cache.receive({ answers: [ptr(), srv, a('192.0.2.9')] }, '192.0.2.9');
    clock.now += 5 * 60_000;
    cache.receive({ answers: [ptr(), srv, a('192.0.2.77')] }, '192.0.2.77');
    expect(seen.at(-1)!.addresses).toEqual(['192.0.2.77']);
  });

  it('forgets services that say goodbye, fall silent or are no longer wanted', () => {
    const { cache, gone, clock } = setUp();
    const arrive = () => cache.receive({ answers: [ptr(), srv, a('192.0.2.9')] }, '192.0.2.9');
    arrive();
    cache.receive({ answers: [ptr(0)] }, '192.0.2.9');
    expect(gone).toHaveLength(1);
    arrive();
    cache.sweep();
    expect(gone).toHaveLength(1);
    clock.now += GONE_AFTER_MS + 1;
    cache.sweep();
    expect(gone).toHaveLength(2);
    arrive();
    cache.setTypes(['shelly.tcp']);
    expect(gone).toHaveLength(3);
  });

  it('is not upset by nonsense', () => {
    const { cache, seen } = setUp();
    const odd = [
      { type: 'PTR', name: TYPE, data: 7 },
      { type: 'PTR', name: TYPE, data: 'elsewhere.local' },
      { type: 'SRV', name: NAME, data: null },
      { type: 'A', name: 'atem.local', data: 'nowhere' },
      null as unknown as DnsRecord,
    ];
    cache.receive({ answers: odd }, '192.0.2.9');
    cache.receive({ answers: [ptr(), srv, a('nowhere'), a('127.0.0.1')] }, '192.0.2.9');
    for (let i = 0; i < 2_000; i++) {
      cache.receive({ answers: [{ ...ptr(), data: `n${i}.${TYPE}` }] }, '192.0.2.9');
    }
    expect(seen).toEqual([]);
  });

  it('reads TXT records', () => {
    expect(
      decodeTxt([Buffer.from('Unique ID=7c=1'), 'flag', 'flag=2', '=x', '__proto__=y', 5]),
    ).toEqual({ 'unique id': '7c=1', flag: '' });
    expect(decodeTxt(undefined)).toEqual({});
  });
});

describe('addresses', () => {
  it('knows which are on a network', () => {
    const net = { address: '10.0.0.41', netmask: '255.255.254.0' };
    expect(onNetwork('10.0.1.200', net)).toBe(true);
    expect(onNetwork('10.0.2.1', net)).toBe(false);
    expect(onNetwork('200.0.0.1', { address: '200.0.0.9', netmask: '255.255.255.0' })).toBe(true);
  });

  it('puts the best first and leaves out the useless', () => {
    const list = ['172.19.16.1', '203.0.113.4', 'fe80::1', '127.0.0.1', '224.0.0.251', '10.0.0.9'];
    const networks = [{ address: '10.0.0.41', netmask: '255.255.255.0' }];
    expect(rankAddresses(list, new Set(['203.0.113.4']), networks)).toEqual([
      '10.0.0.9',
      '203.0.113.4',
      '172.19.16.1',
    ]);
  });

  it('prefers a real network to a virtual one, for a program on this computer', () => {
    // ProPresenter on a PC with WSL announces both, each from its own adapter.
    const both = ['172.19.16.1', '192.0.2.5'];
    const networks = [
      { address: '172.19.16.1', netmask: '255.255.240.0', virtual: true },
      { address: '192.0.2.5', netmask: '255.255.255.0', virtual: false },
    ];
    expect(rankAddresses(both, new Set(both), networks)).toEqual(['192.0.2.5', '172.19.16.1']);
    expect(rankAddresses(['172.19.16.1'], new Set(), networks)).toEqual(['172.19.16.1']);
    expect(isVirtual('vEthernet (WSL (Hyper-V firewall))')).toBe(true);
    expect(isVirtual('docker0')).toBe(true);
    expect(isVirtual('Ethernet')).toBe(false);
    expect(isVirtual('eth0')).toBe(false);
  });
});
