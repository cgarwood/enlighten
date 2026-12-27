/**
 * Messages between the server and a driver's child process, over Node's IPC channel.
 * Internal to the server: driver authors never see these.
 */
import type {
  Availability,
  BrowseResult,
  CommandError,
  CommandResult,
  ConfigField,
  DeviceConfig,
  DeviceSecrets,
  DeviceStatus,
  EventSubscription,
  LocalBrowseRequest,
  LocalCommand,
  LogLevel,
  SignInFinish,
  SignInStart,
} from '@enlighten/core';

/** Server → child. */
export type ParentMessage =
  | {
      t: 'start';
      deviceId: string;
      /** URL of the driver module; its default export is a `Driver`. */
      driverEntry: string;
      config: DeviceConfig;
      secrets: DeviceSecrets;
    }
  | { t: 'config'; config: DeviceConfig; secrets: DeviceSecrets }
  | { t: 'command'; id: number; command: LocalCommand }
  | { t: 'browse'; id: number; request: LocalBrowseRequest }
  | { t: 'asset'; id: number; path: string }
  /** How to open and encode a `video` entity's source (see `videoSource` in the driver). */
  | { t: 'video-source'; id: number; key: string }
  /** Start or finish signing in to the device's online account (see `signIn` in the manifest). */
  | { t: 'sign-in'; id: number; step: 'begin'; start: SignInStart }
  | { t: 'sign-in'; id: number; step: 'finish'; finish: SignInFinish }
  /**
   * Ask for the settings form of a driver with `dynamicConfig`. With `load`, a process that was
   * never started loads the driver just to answer this; the driver is not initialised.
   */
  | { t: 'config-fields'; id: number; load?: { deviceId: string; driverEntry: string } }
  /** What automations watch this device's entities for; replaces the previous list. */
  | { t: 'subscriptions'; subscriptions: EventSubscription[] }
  /** Its power came on: try to connect now, and often for a while. Or went off: expect failures. */
  | { t: 'power'; on: true; startupMs: number }
  | { t: 'power'; on: false }
  | { t: 'ping' }
  | { t: 'stop' };

export interface TelemetryItem {
  key: string;
  capability: string;
  values: number[];
}

/** Child → server. Content is validated by the state store, not trusted. */
export type ChildMessage =
  | { t: 'log'; level: LogLevel; message: string }
  | { t: 'status'; status: Exclude<DeviceStatus, 'disabled'>; message?: string }
  /** Settings the driver changes by itself; the rest stay as they are. */
  | { t: 'save-config'; config: DeviceConfig; secrets: DeviceSecrets }
  | { t: 'entities'; entities: unknown[] }
  | { t: 'state'; key: string; capability: string; state: unknown }
  | { t: 'availability'; key: string; availability: Availability }
  | { t: 'telemetry'; frames: TelemetryItem[] }
  | { t: 'event'; key: string; capability: string; event: unknown }
  | { t: 'command-result'; id: number; result: CommandResult }
  | { t: 'browse-result'; id: number; result: BrowseOutcome }
  | { t: 'asset-result'; id: number; result: AssetOutcome }
  | { t: 'video-source-result'; id: number; result: VideoSourceOutcome }
  | { t: 'config-fields-result'; id: number; result: ConfigFieldsOutcome }
  | { t: 'sign-in-result'; id: number; result: SignInOutcome }
  | { t: 'pong' }
  | { t: 'stopped' };

/** A browse answer as it crosses IPC; the server validates `result` before using it. */
export type BrowseOutcome = { ok: true; result: BrowseResult } | { ok: false; error: CommandError };

/** A settings form as it crosses IPC; the server validates `fields` before using them. */
export type ConfigFieldsOutcome =
  { ok: true; fields: ConfigField[] } | { ok: false; error: CommandError };

/** An asset as it crosses IPC: the bytes as base64, since the channel carries JSON. */
export type AssetOutcome =
  { ok: true; contentType: string; data: string } | { ok: false; error: CommandError };

/** A video source as it crosses IPC; the server validates `source` before using it. */
export type VideoSourceOutcome = { ok: true; source: unknown } | { ok: false; error: CommandError };

/** A sign-in step's answer: the page to open when beginning, nothing when finishing. */
export type SignInOutcome = { ok: true; url?: string } | { ok: false; error: CommandError };
