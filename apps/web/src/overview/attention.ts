/** What an admin should look at, worst first. Kept apart from the page so it can be tested. */
import type { DeviceCondition, DeviceStatus, DiscoveryStatus, SystemInfo } from '@enlighten/core';
import type { Issue } from '@enlighten/core/dashboard';
import { healthOf } from './summary.ts';

export type Severity = 'error' | 'warning' | 'info';

export interface Attention {
  key: string;
  severity: Severity;
  title: string;
  text: string;
  /** The page to sort it out on. */
  to: string;
}

export interface AttentionInput {
  devices: {
    id: string;
    label: string;
    status: DeviceStatus;
    message?: string | undefined;
    condition?: DeviceCondition;
    conditionReason?: string;
    /** The device whose problem this one's is part of. */
    behind?: string;
  }[];
  discovery?: DiscoveryStatus | undefined;
  dashboardIssues: Issue[];
  automationIssues: Issue[];
  /** Screens showing a pairing code now. */
  pairings: number;
  moduleProblems: string[];
  system?: SystemInfo | undefined;
}

const LOW_DISK = 1024 ** 3;

const STATUS_TEXT: Partial<Record<DeviceStatus, string>> = {
  // Trying again after a failure.
  connecting: 'It can’t be reached.',
  disconnected: 'Not connected.',
  connection_failure: 'It can’t be reached.',
  bad_config: 'Its settings aren’t right.',
  authentication_failure: 'It refused the sign-in.',
  insufficient_permissions: 'It didn’t allow something Enlighten needs.',
};

/** The driver's own words, unless they are only an error code: that goes behind plain ones. */
function reason(status: DeviceStatus, message?: string): string {
  const plain = STATUS_TEXT[status] ?? 'Something is wrong with it.';
  if (!message) return plain;
  return /\bE[A-Z]{5,}\b/.test(message) ? `${plain} (${message})` : message;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function issues(key: string, title: string, list: Issue[], to: string): Attention[] {
  if (list.length === 0) return [];
  const errors = list.filter((i) => i.severity === 'error').length;
  const first = list.find((i) => i.severity === 'error') ?? list[0]!;
  const count = errors ? plural(errors, 'error') : plural(list.length, 'warning');
  return [
    {
      key,
      severity: errors ? 'error' : 'warning',
      title: `${title}: ${count}`,
      text: first.message,
      to,
    },
  ];
}

export function attention(input: AttentionInput): Attention[] {
  const moved = new Map(input.discovery?.moved.map((m) => [m.deviceId, m.address]));
  const found = input.discovery?.enabled ? input.discovery.found.length : 0;
  const disk = input.system?.disk;
  const ids = new Set(input.devices.map((d) => d.id));
  const list: Attention[] = [
    // One that is off, starting up or still connecting for the first time isn't a problem.
    ...input.devices
      .filter((d) => {
        const health = healthOf(d.status, d.condition);
        if (health === 'offline') return !d.behind || !ids.has(d.behind);
        return d.status === 'unknown_warning';
      })
      .map((d): Attention => {
        const address = moved.get(d.id);
        const powers = input.devices.filter((o) => o.behind === d.id).map((o) => o.label);
        const text = address
          ? `It can’t be reached, but was seen at a new address, ${address}.`
          : (d.conditionReason ?? reason(d.status, d.message));
        return {
          key: `device:${d.id}`,
          severity: healthOf(d.status, d.condition) === 'offline' ? 'error' : 'warning',
          title: d.label,
          text: powers.length
            ? `${text.replace(/[.\s]+$/, '')}. It powers ${powers.join(', ')}.`
            : text,
          to: '/admin/devices',
        };
      }),
    ...issues('dashboards', 'Dashboards', input.dashboardIssues, '/admin/dashboards'),
    ...issues('automations', 'Automations', input.automationIssues, '/admin/automations'),
    ...(input.moduleProblems.length
      ? [
          {
            key: 'modules',
            severity: 'warning' as const,
            title: `${plural(input.moduleProblems.length, 'Companion module')} can’t be used`,
            text: input.moduleProblems[0]!,
            to: '/admin/modules',
          },
        ]
      : []),
    ...(disk && disk.free < LOW_DISK
      ? [
          {
            key: 'disk',
            severity: 'warning' as const,
            title: 'The server’s disk is nearly full',
            text: 'Free some space, or changes may not be saved.',
            to: '/admin',
          },
        ]
      : []),
    ...(input.pairings
      ? [
          {
            key: 'pairing',
            severity: 'info' as const,
            title: `${plural(input.pairings, 'screen')} waiting to be paired`,
            text: 'Enter the code it shows to add it.',
            to: '/admin/panels',
          },
        ]
      : []),
    ...(found
      ? [
          {
            key: 'found',
            severity: 'info' as const,
            title: `${plural(found, 'new device')} found on the network`,
            text: input.discovery!.found.map((f) => f.options[0]!.driverName).join(', '),
            to: '/admin/devices',
          },
        ]
      : []),
  ];
  const order: Severity[] = ['error', 'warning', 'info'];
  return list.sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity));
}
