import { describe, expect, it } from 'vitest';
import type { SystemInfo } from '@enlighten/core';
import { attention, type AttentionInput } from './attention.ts';

const input = (more: Partial<AttentionInput> = {}): AttentionInput => ({
  devices: [],
  dashboardIssues: [],
  automationIssues: [],
  pairings: 0,
  moduleProblems: [],
  ...more,
});
const discovery = {
  available: true,
  enabled: true,
  found: [
    {
      key: 'a',
      name: 'Home',
      address: '192.0.2.1',
      options: [{ driverId: 'home-assistant', driverName: 'Home Assistant', config: {} }],
    },
  ],
  moved: [{ deviceId: 'hub', label: 'Hub', address: '192.0.2.9', config: {} }],
  ignored: [],
};

describe('what needs attention', () => {
  it('is nothing when all is well, also while devices connect or are turned off', () => {
    const devices = (['ok', 'connecting', 'disabled'] as const).map((status) => ({
      id: status,
      label: status,
      status,
    }));
    expect(attention(input({ devices }))).toEqual([]);
  });

  it('lists devices that fail with the reason, and where one has moved to', () => {
    const list = attention(
      input({
        discovery: { ...discovery, found: [] },
        devices: [
          { id: 'w', label: 'Warm amp', status: 'unknown_warning', message: 'Too warm' },
          { id: 'hub', label: 'Hub', status: 'connection_failure', message: 'timed out' },
          { id: 'tv', label: 'TV', status: 'authentication_failure' },
          { id: 'x', label: 'X', status: 'connection_failure', message: 'connect ECONNREFUSED' },
        ],
      }),
    );
    expect(list.map((a) => [a.severity, a.title, a.text])).toEqual([
      ['error', 'Hub', 'It can’t be reached, but was seen at a new address, 192.0.2.9.'],
      ['error', 'TV', 'It refused the sign-in.'],
      ['error', 'X', 'It can’t be reached. (connect ECONNREFUSED)'],
      ['warning', 'Warm amp', 'Too warm'],
    ]);
  });

  it('leaves out what is off, and what only lost its power source', () => {
    const failed = { status: 'connection_failure', message: 'timed out' } as const;
    const list = attention(
      input({
        devices: [
          { id: 'rack', label: 'Rack', ...failed, condition: 'problem' },
          { id: 'desk', label: 'Desk', ...failed, condition: 'problem', behind: 'rack' },
          { id: 'tv', label: 'TV', ...failed, condition: 'off' },
          { id: 'pc', label: 'PC', ...failed, condition: 'maybe-off' },
          { id: 'amp', label: 'Amp', ...failed, condition: 'starting' },
          // Trying again doesn't make it go away.
          { id: 'hub', label: 'Hub', status: 'connecting', condition: 'problem' },
        ],
      }),
    );
    expect(list.map((a) => [a.title, a.text])).toEqual([
      ['Rack', 'timed out. It powers Desk.'],
      ['Hub', 'It can’t be reached.'],
    ]);
  });

  it('puts problems before news, and counts errors rather than warnings', () => {
    const list = attention(
      input({
        discovery,
        pairings: 1,
        dashboardIssues: [
          { severity: 'warning', message: 'odd' },
          { severity: 'error', message: 'broken' },
        ],
        automationIssues: [{ severity: 'warning', message: 'unused' }],
        system: { disk: { total: 1e12, free: 1e6 } } as SystemInfo,
      }),
    );
    expect(list.map((a) => a.title)).toEqual([
      'Dashboards: 1 error',
      'Automations: 1 warning',
      'The server’s disk is nearly full',
      '1 screen waiting to be paired',
      '1 new device found on the network',
    ]);
    expect(list[0]!.text).toBe('broken');
  });
});
