/**
 * The driver interface. See docs/driver-interface.md.
 *
 * A driver knows how to talk to one kind of device. The server runs each configured device in
 * its own child process; inside it, a small host loads the driver package and connects this
 * interface to the server over IPC. Driver code never sees the IPC layer.
 *
 * Names follow Bitfocus Companion's `InstanceBase` (@companion-module/base 2.x) wherever the
 * concepts match (init, destroy, configUpdated, updateStatus, log), so a Companion module host
 * can later sit behind this same interface.
 */
import type { DriverAsset, BrowseResult, LocalBrowseRequest } from './browse.ts';
import type { Availability, LocalEntityDefinition } from './entity.ts';
import type {
  CapabilityEvent,
  CapabilityState,
  EventCapabilityType,
  StatefulCapabilityType,
  TelemetryCapabilityType,
} from './capabilities.ts';
import type { EventSubscription } from './events.ts';
import type { CommandErrorCode, LocalCommand } from './commands.ts';
import type { ConfigField, DeviceConfig, DeviceSecrets } from './config.ts';
import type { DiscoveryRule } from './discovery.ts';
import type { VideoSource } from './video.ts';

/** Companion's `InstanceStatus` values, plus `disabled`, which only the server sets. */
export const DeviceStatuses = [
  'ok',
  'connecting',
  'disconnected',
  'connection_failure',
  'bad_config',
  'unknown_error',
  'unknown_warning',
  'authentication_failure',
  'insufficient_permissions',
  'disabled',
] as const;
export type DeviceStatus = (typeof DeviceStatuses)[number];

/**
 * What a device's status means, given what powers it. The server works this out; drivers only
 * report a status. `off`: what powers it is off. `maybe-off`: it can't be reached, which is normal
 * for it. `starting`: its power came on a moment ago.
 */
export type DeviceCondition =
  'online' | 'connecting' | 'starting' | 'off' | 'maybe-off' | 'problem' | 'disabled';

export interface DeviceHealth {
  condition: DeviceCondition;
  /** For people: "Off: Rack power". Absent when the status and its message say it all. */
  conditionReason?: string;
  /** The device whose problem this one's is part of: what powers it can't be reached. */
  behind?: string;
}

/** Something in the config that refers to a device, shown before the device is removed. */
export interface DeviceUse {
  kind: 'dashboard' | 'automation' | 'script' | 'scene' | 'checklist' | 'service-lock' | 'device';
  name: string;
}

/** An installed Companion module, as the admin API lists it. */
export interface InstalledModule {
  id: string;
  name: string;
  version: string;
  /** The version of Companion's module API it is made for. */
  apiVersion: string;
  /** The driver it became. */
  driverId: string;
  /** Labels of the devices that use it. */
  devices: string[];
  /** It was put there by hand or from the command line, and the server hasn't read it yet. */
  needsRestart: boolean;
}

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

/**
 * What a driver's device is for, in the order an admin sees them. A fixed list, so that there is one
 * word for each thing. A driver that names none is listed under "Other".
 */
export const DriverCategories = {
  audio: 'Audio',
  video: 'Video',
  lighting: 'Lighting',
  presentation: 'Presentation',
  displays: 'TVs and displays',
  power: 'Power',
  'control-systems': 'Control systems',
  protocols: 'Generic protocols',
} as const;
export type DriverCategory = keyof typeof DriverCategories;

export interface DriverManifest {
  /** Stable id, e.g. "blackmagic-videohub". Stored with each device; never rename. */
  id: string;
  name: string;
  version: string;
  manufacturer?: string;
  /** Where to list it when adding a device; more than one if people would look in both. */
  categories?: DriverCategory[];
  /** Other words people may search for: the kind of device, model names. Never shown. */
  keywords?: string[];
  description?: string;
  /** The settings form. Leave empty with `dynamicConfig`. */
  configFields: ConfigField[];
  /**
   * The settings form comes from the driver's `getConfigFields`, because it is only known once
   * the driver's code runs. The server asks for it before a device exists.
   */
  dynamicConfig?: boolean;
  /**
   * The driver connects and reconnects by itself. `init` then only starts it, and the device is
   * as connected as the driver's `updateStatus` says: the host never assumes `ok`. For wrapping
   * code that can't work the usual way, such as a Companion module.
   */
  managesConnection?: boolean;
  /**
   * The device signs in to an online account in the admin's browser (OAuth), as Spotify does.
   * Admin › Devices then offers a sign-in button; the driver implements `beginSignIn` and
   * `finishSignIn`.
   */
  signIn?: {
    /** The button, e.g. "Sign in to Spotify". */
    label: string;
    /** What to set up first, shown beside the button. */
    help?: string;
  };
  /**
   * How the device announces itself on the network, so the server can offer to add it. Any rule
   * that matches will do; put the one that tells most first.
   */
  discovery?: DiscoveryRule[];
}

/** Starting a sign-in: where the account's site sends the browser back to, and the check. */
export interface SignInStart {
  /** A loopback address on the server, e.g. `http://127.0.0.1:3000/api/sign-in/callback`. */
  redirectUri: string;
  /** A one-time value to put in the address; it comes back in the redirect. */
  state: string;
}

/** Finishing a sign-in, with the address the browser was sent back to. */
export interface SignInFinish extends SignInStart {
  /** The whole redirect address, with its `code` (or `error`) and `state`. */
  url: string;
}

/** What a driver can tell the server. Every call is cheap and never throws. */
export interface DriverContext {
  readonly deviceId: string;

  /** Write to the device's log. Same as Companion's `log`. */
  log(level: LogLevel, message: string): void;

  /** Report connection status. Same as Companion's `updateStatus`. */
  updateStatus(status: Exclude<DeviceStatus, 'disabled'>, message?: string): void;

  /**
   * Change the device's own settings, e.g. to keep a token from pairing. Only the values given
   * change, and the driver is not restarted. Use ids from the settings form; one marked `hidden`
   * holds what an admin shouldn't see. Same as Companion's `saveConfig`.
   */
  saveConfig(config: DeviceConfig, secrets?: DeviceSecrets): void;

  /**
   * Declare the device's full set of entities, replacing any earlier set. Call it once
   * connected, and again whenever the device's shape changes (e.g. a router reports a
   * different number of outputs). Like Companion's `setVariableDefinitions`.
   */
  setEntities(entities: LocalEntityDefinition[]): void;

  /**
   * Report the confirmed state of one capability. Send the whole capability state, not a
   * patch. Like Companion's `setVariableValues` plus `checkFeedbacks`.
   */
  updateState<C extends StatefulCapabilityType>(
    entityKey: string,
    capability: C,
    state: CapabilityState<C>,
  ): void;

  /**
   * Mark a single entity offline while the device itself stays connected (e.g. a mixer
   * channel that does not exist on this console). Entities are online by default whenever the
   * device status is `ok`.
   */
  setEntityAvailability(entityKey: string, availability: Availability): void;

  /** Send a high-rate telemetry frame (e.g. one meter reading). Frames may be dropped. */
  publishTelemetry(entityKey: string, capability: TelemetryCapabilityType, values: number[]): void;

  /**
   * Report an incoming message (a MIDI note, a changed DMX channel, a RossTalk command) for
   * automations to react to. Events are not stored. The host passes on only the events some
   * armed trigger is watching for, so call this for every message: unwatched ones stop here.
   */
  emitEvent<C extends EventCapabilityType>(
    entityKey: string,
    capability: C,
    event: CapabilityEvent<C>,
  ): void;

  /**
   * Tell the host the connection to the device was lost. The host calls `destroy()`, waits
   * with exponential backoff, then calls `init()` again. Drivers should not run their own
   * reconnect loops.
   */
  connectionLost(reason: string): void;
}

export interface DriverInstance {
  /**
   * Connect to the device. Resolve once connected and the initial state is reported; reject if
   * the device cannot be reached, and the host retries with backoff. Same role as
   * Companion's `init`.
   */
  init(config: DeviceConfig, secrets: DeviceSecrets): Promise<void>;

  /**
   * The settings form, for a driver with `dynamicConfig`. Same as Companion's `getConfigFields`.
   * Also called before `init`, when there are no settings yet, so it must not contact anything.
   */
  getConfigFields?(): Promise<ConfigField[]>;

  /** Disconnect and release every resource, including timers and sockets. Must not throw. */
  destroy(): Promise<void>;

  /**
   * Apply a changed config. When omitted, the host calls `destroy()` and then `init()`.
   */
  configUpdated?(config: DeviceConfig, secrets: DeviceSecrets): Promise<void>;

  /**
   * Carry out a command. Resolve once the device has accepted it; throw a `DriverError` if it
   * cannot. The resulting state change must still be reported through `updateState`, because
   * panels only show a change as confirmed when the state arrives.
   */
  handleCommand(command: LocalCommand): Promise<void>;

  /**
   * Answer a browse request for an entity with the `browse` capability: one level of its
   * tree. Throw a `DriverError` (`not_found` for a path that no longer exists). Required if
   * any entity has `browse`.
   */
  handleBrowse?(request: LocalBrowseRequest): Promise<BrowseResult>;

  /**
   * Fetch an asset named by an `AssetPath` the driver put in state or a browse answer, such as
   * a slide thumbnail. Throw `DriverError('not_found', ...)` when there is none.
   */
  fetchAsset?(path: string): Promise<DriverAsset>;

  /**
   * Describe the source of a `video` entity: how ffmpeg opens it and how to encode it. The server
   * asks each time it starts the source's encode, which it runs itself, once however many panels
   * watch; the driver never handles the pictures. Throw a `DriverError` when the source can't be
   * used now (`unavailable`, e.g. the capture card is unplugged). Required if any entity has
   * `video`.
   */
  videoSource?(entityKey: string): Promise<VideoSource>;

  /**
   * Start signing in, for a driver whose manifest has `signIn`: return the address of the
   * account's sign-in page. May be called whether or not the device is connected, and must not
   * change anything yet.
   */
  beginSignIn?(start: SignInStart): Promise<{ url: string }>;

  /**
   * Finish signing in from the redirect address: exchange the code, keep the token with
   * `ctx.saveConfig` and start using it. Throw a `DriverError` the admin can read when it fails.
   */
  finishSignIn?(finish: SignInFinish): Promise<void>;

  /**
   * The events automations are watching for changed. Called after every successful `init`
   * and on each change while connected. Optional: the host filters `emitEvent` calls by
   * itself; a driver implements this only to avoid work, e.g. to diff only the DMX channels
   * someone watches.
   */
  subscriptionsChanged?(subscriptions: readonly EventSubscription[]): void;
}

export interface Driver {
  manifest: DriverManifest;
  create(context: DriverContext): DriverInstance;
}

/** Identity helper that gives a driver module its types. */
export function defineDriver(driver: Driver): Driver {
  return driver;
}

/** Throw from `handleCommand` to report a specific failure to the client. */
export class DriverError extends Error {
  readonly code: CommandErrorCode;

  constructor(code: CommandErrorCode, message: string) {
    super(message);
    this.name = 'DriverError';
    this.code = code;
  }
}
