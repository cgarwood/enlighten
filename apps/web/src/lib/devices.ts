/** The device types and the devices, kept current while a page shows them. */
import { onMounted, ref, watch } from 'vue';
import type { DeviceHealth, DeviceStatus, DriverManifest } from '@enlighten/core';
import { api, type DeviceInfo } from './api.ts';
import { live } from './live.ts';

export function useDevices() {
  const drivers = ref<DriverManifest[]>([]);
  const devices = ref<DeviceInfo[]>([]);
  const loadError = ref<string>();

  async function load() {
    try {
      [drivers.value, devices.value] = await Promise.all([api.drivers(), api.devices()]);
      loadError.value = undefined;
    } catch (error) {
      loadError.value = error instanceof Error ? error.message : String(error);
    }
  }
  onMounted(load);
  // Refresh entity counts whenever any device's status changes.
  watch(
    () => [...live.devices.entries()].map(([id, s]) => `${id}:${s.status}:${s.condition}`).join(),
    load,
  );
  // Statuses may have changed while the connection was lost.
  watch(
    () => live.connection,
    (now, before) => {
      if (now === 'connected' && before === 'disconnected') void load();
    },
  );

  /** Live status from the WebSocket, falling back to what the list loaded with. */
  function statusOf(device: DeviceInfo): { status: DeviceStatus; message?: string } & DeviceHealth {
    const current = live.devices.get(device.id);
    if (current) return current;
    const { status, statusMessage, condition, conditionReason, behind } = device;
    return {
      status,
      condition,
      ...(statusMessage === undefined ? {} : { message: statusMessage }),
      ...(conditionReason === undefined ? {} : { conditionReason }),
      ...(behind === undefined ? {} : { behind }),
    };
  }

  return { drivers, devices, loadError, load, statusOf };
}
