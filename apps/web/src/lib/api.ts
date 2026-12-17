/** The admin REST API. */
import type { DeviceConfig, DeviceStatus, DriverManifest } from '@enlighten/core';

export interface DeviceInfo {
  id: string;
  driverId: string;
  driverName: string;
  label: string;
  enabled: boolean;
  config: DeviceConfig;
  secretsSet: string[];
  status: DeviceStatus;
  statusMessage?: string;
  entityCount: number;
}

export class ApiError extends Error {
  readonly fields: Record<string, string>;

  constructor(message: string, fields: Record<string, string> = {}) {
    super(message);
    this.fields = fields;
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  // Only send a JSON content type with a body: Fastify rejects an empty JSON body.
  const response = await fetch(path, {
    method,
    ...(body === undefined
      ? {}
      : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
  });
  const text = await response.text();
  const data = text ? (JSON.parse(text) as unknown) : undefined;
  if (!response.ok) {
    const error = data as { error?: string; fields?: Record<string, string> } | undefined;
    throw new ApiError(error?.error ?? `Request failed (${response.status})`, error?.fields);
  }
  return data as T;
}

export const api = {
  drivers: () => request<DriverManifest[]>('GET', '/api/drivers'),
  devices: () => request<DeviceInfo[]>('GET', '/api/devices'),
  createDevice: (body: {
    driverId: string;
    label: string;
    enabled: boolean;
    config: DeviceConfig;
    secrets: Record<string, string>;
  }) => request<DeviceInfo>('POST', '/api/devices', body),
  updateDevice: (
    id: string,
    body: {
      label?: string;
      enabled?: boolean;
      config?: DeviceConfig;
      secrets?: Record<string, string>;
    },
  ) => request<DeviceInfo>('PUT', `/api/devices/${id}`, body),
  deleteDevice: (id: string) => request<void>('DELETE', `/api/devices/${id}`),
};
