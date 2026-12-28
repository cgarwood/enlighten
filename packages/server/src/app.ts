/**
 * Builds the Enlighten server: state store, config database, device manager, command router,
 * REST API, WebSocket endpoint and (when built) the web app.
 */
import { randomUUID } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { Readable } from 'node:stream';
import { isDeepStrictEqual } from 'node:util';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket, { type WebSocket } from '@fastify/websocket';
import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  parseEntityId,
  SetupSteps,
  slugify,
  WEBSOCKET_PATH,
  variableKey,
  type DeviceUse,
  type EntityId,
  type EntityListing,
  type NamedRef,
  type Overview,
  type OverviewRoom,
  type RoomInfo,
  type VariableDefinitionInput,
  DEFAULT_RELOCK_MINUTES,
} from '@enlighten/core';
import {
  AutomationDraftBody,
  AutomationEditor,
  AutomationPublishBody,
  FormReadBody,
  FormWriteBody,
} from './automation/editor.ts';
import { AutomationService } from './automation/service.ts';
import { SYSTEM_DEVICE_ID, SYSTEM_DEVICE_LABEL, SystemDevice } from './automation/system-device.ts';
import { EXAMPLE_VARIABLES } from './automation/example-variables.ts';
import { VariableError, VariableService } from './automation/variables.ts';
import { AuthError, AuthStore } from './auth/auth-store.ts';
import { registerAuth } from './auth/http.ts';
import { PairingManager } from './auth/pairing.ts';
import { PanelLocks } from './auth/panel-locks.ts';
import { RateLimiter } from './auth/rate-limit.ts';
import { actorOf, CLOSE_UNAUTHORIZED, ConnectionRegistry } from './auth/principal.ts';
import type { ScryptCost } from './auth/secrets.ts';
import { CommandRouter } from './commands/router.ts';
import {
  ConfigExportSchema,
  ConfigStore,
  MAX_POWER_SOURCES,
  PowerSourceRef,
  StartupSeconds,
} from './db/config-store.ts';
import { LabelError, labelKey, type LabelPatch, type StoredLabel } from './db/entity-labels.ts';
import type { PlacementPatch } from './db/rooms.ts';
import { DashboardService } from './dashboards/service.ts';
import type { HelpGuide } from '@enlighten/core/dashboard';
import { DashboardEditor, DraftBody, EditorError } from './dashboards/editor.ts';
import { readRaw, writeRaw } from './dashboards/raw.ts';
import type { DiscoverySource, SourceEvents } from './discovery/process.ts';
import { DiscoveryService } from './discovery/service.ts';
import { AssetCache } from './drivers/assets.ts';
import type { PowerSettings } from './state/power-monitor.ts';
import { DeviceError, DeviceManager } from './drivers/device-manager.ts';
import {
  SIGN_IN_CALLBACK_PATH,
  SignInFlows,
  signInPage,
  type SignInReply,
} from './drivers/sign-in.ts';
import type { DeviceProcessOptions } from './drivers/device-process.ts';
import { ModuleManager } from './drivers/modules.ts';
import { builtInDrivers, DriverRegistry, moduleDrivers } from './drivers/registry.ts';
import type { Logger } from './logger.ts';
import { StateStore } from './state/store.ts';
import { systemInfo } from './system-info.ts';
import { VideoRelay, type VideoRelayOptions } from './video/relay.ts';
import { registerVideoRoutes } from './video/routes.ts';
import { ClientSession } from './ws/session.ts';

export interface ServerOptions {
  /** SQLite file path, or ":memory:". */
  dbPath: string;
  siteName: string;
  roomName: string;
  /** Directory of the built web app to serve at "/", if any. */
  webDir?: string;
  logLevel?: string;
  drivers?: DriverRegistry;
  /** Folder of installed Companion modules, each of which becomes a driver. */
  modulesDir?: string;
  commandTimeoutMs?: number;
  processOptions?: Partial<DeviceProcessOptions>;
  /**
   * The room's config folder: dashboards (see dashboards/service.ts) and automations, scripts,
   * scenes and checklists (see automation/service.ts). Without it there are none.
   */
  dashboardsDir?: string;
  /** Add any missing simulator devices (one per profile), for demos and development. */
  seedSimulator?: boolean;
  /** How often connected browsers are checked; one that misses a whole round is dropped. */
  clientPingMs?: number;
  /** Origins besides the server's own allowed to send state-changing requests. */
  trustedOrigins?: string[];
  /**
   * Trust X-Forwarded-* headers from a reverse proxy: `true`, or the proxy's address(es).
   * Needed behind an HTTPS proxy so cookies are marked Secure and clients are told apart.
   */
  trustProxy?: boolean | string;
  /** Password hashing cost; tests lower it. */
  scryptCost?: ScryptCost;
  /** Live video: server-wide limits (`limits`), and timings and a fake ffmpeg for tests. */
  video?: Partial<Omit<VideoRelayOptions, 'store' | 'sourceFor' | 'log'>>;
  /**
   * Look for devices on the network (off unless given): `true`, or a stand-in for the network in
   * tests. An admin can still turn it off.
   */
  discovery?: true | ((events: SourceEvents) => DiscoverySource);
}

export interface EnlightenServer {
  app: FastifyInstance;
  state: StateStore;
  config: ConfigStore;
  devices: DeviceManager;
  router: CommandRouter;
  auth: AuthStore;
  dashboards: DashboardService | undefined;
  automations: AutomationService | undefined;
  locks: PanelLocks;
  variables: VariableService;
  video: VideoRelay;
  discovery: DiscoveryService;
  /** Stops drivers, closes connections and the database. */
  close(): Promise<void>;
}

/** See state/power-monitor.ts. */
const PowerBody = {
  /** `<device id>/<entity key>` of each. */
  poweredBy: z.array(PowerSourceRef).max(MAX_POWER_SOURCES).optional(),
  /** null for the default. */
  startupSeconds: StartupSeconds.nullable().optional(),
  mayBeOff: z.boolean().optional(),
};

const DeviceCreateBody = z.strictObject({
  driverId: z.string().min(1),
  label: z.string().max(200).default(''),
  enabled: z.boolean().optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  secrets: z.record(z.string(), z.unknown()).optional(),
  room: z.string().nullable().optional(),
  zone: z.string().nullable().optional(),
  ...PowerBody,
});

const SignInFinishBody = z.strictObject({ url: z.string().min(1).max(4_000) });

const UnlockBody = z.strictObject({ pin: z.string().regex(/^\d{1,8}$/) });

const DevicePatchBody = z.strictObject({
  label: z.string().max(200).optional(),
  enabled: z.boolean().optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  secrets: z.record(z.string(), z.string()).optional(),
  /** Its room's id and its zone's; null (or "") for none. A zone implies its room. */
  room: z.string().nullable().optional(),
  zone: z.string().nullable().optional(),
  ...PowerBody,
});

const SettingsBody = z.strictObject({
  siteName: z.string().trim().min(1).max(200).optional(),
  roomName: z.string().trim().min(1).max(200).optional(),
});

const DiscoveryBody = z.strictObject({ enabled: z.boolean() });
const DiscoveryKeyBody = z.strictObject({ key: z.string().min(1).max(1_000) });
const DiscoveryUpdateBody = z.strictObject({ deviceId: z.string(), address: z.string() });

const SetupSiteBody = z.strictObject({
  siteName: z.string().trim().min(1).max(200),
  roomName: z.string().trim().min(1).max(200),
});
/** null: finished, or skipped. */
const SetupStepBody = z.strictObject({ step: z.enum(SetupSteps).nullable() });
/** Where the first-run setup is (`config.getValue`); absent or "done" when there is none to do. */
const SETUP_STEP_KEY = 'setup-step';

const LabelBody = z.strictObject({
  name: z.string().max(200).nullable().optional(),
  room: z.string().nullable().optional(),
  zone: z.string().nullable().optional(),
});
const RoomBody = z.strictObject({ name: z.string().max(200) });
const RoomPatchBody = z.strictObject({
  name: z.string().max(200).optional(),
  quickActions: z.array(z.string().max(500)).max(50).optional(),
});
const OrderBody = z.strictObject({ ids: z.array(z.string()).max(1000) });

const VariableOrderBody = z.strictObject({ ids: z.array(z.string()).max(1000) });

const ImportQuery = z.object({ restoreSettings: z.enum(['true', 'false']).optional() });

function badRequest(reply: FastifyReply, error: z.ZodError) {
  return reply.code(400).send({ error: 'Invalid request', details: z.prettifyError(error) });
}

function labelError(reply: FastifyReply, error: unknown) {
  if (error instanceof LabelError)
    return reply.code(error.statusCode).send({ error: error.message });
  throw error;
}

function variableError(reply: FastifyReply, error: unknown) {
  if (error instanceof VariableError)
    return reply.code(error.statusCode).send({ error: error.message });
  throw error;
}

/** A room and zone as a request gave them: "" or null clears, absent leaves alone. */
function placementPatch(
  room: string | null | undefined,
  zone: string | null | undefined,
): PlacementPatch {
  return {
    ...(room !== undefined ? { room: room || null } : {}),
    ...(zone !== undefined ? { zone: zone || null } : {}),
  };
}

/** The power settings a request gave; undefined if none. */
function powerPatch(body: {
  [K in keyof PowerSettings]?: PowerSettings[K] | undefined;
}): Partial<PowerSettings> | undefined {
  const { poweredBy, startupSeconds, mayBeOff } = body;
  const patch = {
    ...(poweredBy === undefined ? {} : { poweredBy: [...new Set(poweredBy)] }),
    ...(startupSeconds === undefined ? {} : { startupSeconds }),
    ...(mayBeOff === undefined ? {} : { mayBeOff }),
  };
  return Object.keys(patch).length > 0 ? patch : undefined;
}

function deviceError(reply: FastifyReply, error: unknown) {
  if (error instanceof DeviceError) {
    return reply
      .code(error.statusCode)
      .send({ error: error.message, ...(error.fields ? { fields: error.fields } : {}) });
  }
  throw error;
}

export async function createServer(options: ServerOptions): Promise<EnlightenServer> {
  const app = Fastify({
    logger: { level: options.logLevel ?? 'info' },
    // Commands go over WebSocket; REST bodies are small config documents.
    bodyLimit: 5 * 1024 * 1024,
    ...(options.trustProxy === undefined ? {} : { trustProxy: options.trustProxy }),
  });
  const log = app.log as unknown as Logger;

  const config = new ConfigStore({
    path: options.dbPath,
    defaultSettings: { siteName: options.siteName, roomName: options.roomName },
  });
  const { site, room } = config.getSettings();
  const state = new StateStore({ site: site.id, room: room.id }, log.child({ component: 'state' }));
  // Names, rooms and zones; scripts and checklists get their rooms from their files (below).
  const relabel = () => {
    const own = new Map(
      [...(automations?.rooms() ?? [])].map(([key, roomId]) => [
        labelKey(SYSTEM_DEVICE_ID, key),
        { room: roomId },
      ]),
    );
    state.setLabels(config.labels.lookup(own));
  };
  state.setLabels(config.labels.lookup());
  const modules = options.modulesDir
    ? moduleDrivers(options.modulesDir)
    : { drivers: [], problems: [] };
  for (const problem of modules.problems) log.warn(`Companion module not usable: ${problem}`);
  // Native drivers first: they are the ones to use where there is a choice.
  const drivers = new DriverRegistry([
    ...(options.drivers ?? builtInDrivers()).list(),
    ...modules.drivers,
  ]);
  const devices = new DeviceManager({
    config,
    state,
    drivers,
    log: log.child({ component: 'devices' }),
    ...(options.processOptions ? { processOptions: options.processOptions } : {}),
  });
  const moduleManager = options.modulesDir
    ? new ModuleManager({
        folder: options.modulesDir,
        drivers,
        devices,
        log: log.child({ component: 'modules' }),
      })
    : undefined;
  // The server's own entities: variables, automations, scripts and scenes.
  const system = new SystemDevice(state);
  // The room's own variables (`variable.<id>`), defined under Admin › Variables.
  const variables = new VariableService({
    store: config.variables,
    device: system,
    log: log.child({ component: 'variables' }),
    // Both only called once a command or connection arrives, by which time `auth` exists.
    role: (id) => auth.getUser(id)?.role,
    panel: (id) => auth.getPanel(id),
  });
  const targetFor = (deviceId: string) =>
    deviceId === SYSTEM_DEVICE_ID ? system : devices.targetFor(deviceId);
  const router = new CommandRouter({
    store: state,
    targetFor,
    // Only called once a command arrives, by which time `locks` (below) exists.
    guard: (command, origin) => locks.check(command, origin) ?? variables.check(command, origin),
    log: log.child({ component: 'commands' }),
    ...(options.commandTimeoutMs ? { timeoutMs: options.commandTimeoutMs } : {}),
  });

  const assets = new AssetCache({ targetFor: devices.targetFor });
  // Live video: ffmpeg runs here, one per watched source; the drivers only describe sources.
  const video = new VideoRelay({
    ...options.video,
    store: state,
    sourceFor: async (deviceId, key) => {
      const target = devices.targetFor(deviceId);
      return target?.videoSource
        ? target.videoSource(key)
        : { ok: false, error: { code: 'unavailable', message: 'The device is not running' } };
    },
    log: log.child({ component: 'video' }),
  });
  const signIns = new SignInFlows(devices);
  const discovery = new DiscoveryService({
    drivers,
    devices: () => devices.list(),
    getValue: (key) => config.getValue(key),
    setValue: (key, value) => config.setValue(key, value),
    log: log.child({ component: 'discovery' }),
    available: options.discovery !== undefined,
    ...(typeof options.discovery === 'function' ? { source: options.discovery } : {}),
  });

  // References name the Enlighten device like any other, as `enlighten/<key>`.
  const deviceList = () => [
    ...config.listDevices(),
    { id: SYSTEM_DEVICE_ID, label: SYSTEM_DEVICE_LABEL },
  ];
  const automations: AutomationService | undefined = options.dashboardsDir
    ? new AutomationService({
        root: options.dashboardsDir,
        store: state,
        device: system,
        execute: (command, origin) => router.execute(command, origin),
        room: () => config.getSettings(),
        devices: () => config.listDevices(),
        rooms: () => config.rooms.list(),
        loadEnabled: () => config.getValue('automations-enabled'),
        saveEnabled: (enabled) => config.setValue('automations-enabled', enabled),
        checklistTicks: config.checklistTicks,
        systemAliases: () => variables.aliases(),
        log: log.child({ component: 'automations' }),
      })
    : undefined;
  const dashboards: DashboardService | undefined = options.dashboardsDir
    ? new DashboardService({
        root: options.dashboardsDir,
        room: () => config.getSettings(),
        devices: deviceList,
        aliases: () => automations?.aliases() ?? {},
        rooms: () => config.rooms.list().map(({ id, name }) => ({ id, name })),
        log: log.child({ component: 'dashboards' }),
      })
    : undefined;
  // New or removed automations change what `script.x` and friends name on dashboards, and
  // which rooms the server's own entities are in.
  automations?.on('changed', () => {
    dashboards?.devicesChanged();
    relabel();
  });
  const editor = dashboards
    ? new DashboardEditor({ dashboards, log: log.child({ component: 'dashboard-editor' }) })
    : undefined;
  const automationEditor = automations
    ? new AutomationEditor({ automations, log: log.child({ component: 'automation-editor' }) })
    : undefined;

  // --- access -------------------------------------------------------------------------------

  const auth = new AuthStore({
    db: config.db,
    ...(options.scryptCost ? { scryptCost: options.scryptCost } : {}),
  });
  // What locks a panel is an entity by its device's id, as in `poweredBy`. A variable may have
  // been renamed since.
  const lockEntity = (ref: string) => {
    const [deviceId, key] = ref.split('/') as [string, string];
    const now = deviceId === SYSTEM_DEVICE_ID ? (variables.aliases()[key] ?? key) : key;
    return state.entityId(deviceId, now);
  };
  const locks: PanelLocks = new PanelLocks({
    store: state,
    settings: () => auth.panelLocks(),
    resolve: lockEntity,
    panel: (id) => auth.getPanel(id),
    emergencyEntities: (panel) => dashboards?.emergencyEntities(panel) ?? new Set(),
    load: () => config.getValue('panel-locks'),
    save: (value) => config.setValue('panel-locks', value),
    log: log.child({ component: 'locks' }),
  });
  const pairing = new PairingManager({ auth });
  const connections = new ConnectionRegistry(auth);
  if (auth.userCount() === 0) {
    log.warn('No accounts yet. Open Enlighten in a browser to set it up.');
  }
  const setupStep = () => {
    const stored = config.getValue(SETUP_STEP_KEY);
    return SetupSteps.find((step) => step === stored);
  };
  // Before the auth hooks: the plugin's own request hook must see an upgrade first, so that it
  // closes the socket when the auth hook refuses the upgrade.
  await app.register(fastifyWebsocket, { options: { maxPayload: 256 * 1024 } });
  await registerAuth(app, {
    auth,
    pairing,
    connections,
    setupStep,
    onFirstAdmin: () => {
      // A server that already has rooms or devices (the demo's, or a restored database) has
      // nothing to be walked through.
      if (config.listDevices().length > 0 || config.rooms.list().length > 0) return;
      config.setValue(SETUP_STEP_KEY, 'site');
    },
    ...(options.trustedOrigins ? { trustedOrigins: options.trustedOrigins } : {}),
    placePanel: (id, roomId) => config.rooms.placePanel(id, roomId || null),
    locks: {
      info: (id) => locks.info(id),
      validate: ({ when }, id) => {
        const same = id !== undefined && isDeepStrictEqual(when, locks.info(id)?.when);
        // What is chosen already may be out of reach just now.
        if (!when || same) return;
        const capabilities = state.get(lockEntity(when.entity))?.definition.capabilities;
        const fits =
          typeof when.is === 'string'
            ? capabilities?.['source-select']
            : (capabilities?.switch ?? capabilities?.power);
        if (!fits) {
          const message = capabilities ? 'That can’t lock a panel' : 'There is no such entity';
          throw new AuthError(400, message, { lock: message });
        }
      },
      set: (id, { when, pin, relockMinutes }) => {
        const before = auth.panelLocks().get(id);
        const kept = pin === undefined ? before?.pin : pin;
        auth.setPanelLock(id, {
          when,
          relockMinutes:
            relockMinutes === undefined
              ? (before?.relockMinutes ?? DEFAULT_RELOCK_MINUTES)
              : relockMinutes,
          ...(kept ? { pin: kept } : {}),
        });
        locks.refresh();
      },
    },
    log: log.child({ component: 'auth' }),
  });

  // Sessions can expire and panels can be removed while their WebSockets are open.
  const revalidateTimer = setInterval(() => {
    auth.pruneExpiredSessions();
    connections.revalidate();
  }, 60_000);
  revalidateTimer.unref();

  // --- REST API -----------------------------------------------------------------------------
  // Routes are admin-only unless their config says otherwise (see auth/http.ts).

  app.get('/api/health', { config: { access: 'public' } }, async () => ({ ok: true }));

  app.get('/api/system', async () => systemInfo(options.dbPath));

  app.get('/api/settings', { config: { access: 'signed-in' } }, async () => config.getSettings());

  app.put('/api/settings', async (request, reply) => {
    const body = SettingsBody.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    const names: { siteName?: string; roomName?: string } = {};
    if (body.data.siteName !== undefined) names.siteName = body.data.siteName;
    if (body.data.roomName !== undefined) names.roomName = body.data.roomName;
    const renamed = config.renameRoom(names);
    namesChanged();
    return renamed;
  });

  // --- first-run setup ----------------------------------------------------------------------

  const namesChanged = () => {
    const { site, room } = config.getSettings();
    for (const session of sessions) session.push({ type: 'names-changed', site, room });
  };

  /**
   * `{ siteName, roomName }`: names the site and makes its first room. Until there is a device
   * (or anything else that would hold an entity id) this sets the ids too; going back to it
   * later only renames.
   */
  app.post('/api/setup/site', async (request, reply) => {
    const body = SetupSiteBody.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    if (!setupStep()) return reply.code(409).send({ error: 'Setup is already finished' });
    const names = body.data;
    const [first, ...others] = config.rooms.list();
    const unused =
      config.listDevices().length === 0 &&
      others.length === 0 &&
      config.rooms.listZones().length === 0 &&
      (dashboards?.list(request.principal!) ?? []).length === 0;
    try {
      let made: { id: string; name: string };
      if (unused) {
        if (first) config.rooms.remove(first.id);
        made = config.rooms.create(names.roomName);
        const { site, room } = config.nameSite(names);
        state.setNamespace({ site: site.id, room: room.id });
        automations?.devicesChanged();
      } else {
        made = first
          ? config.rooms.update(first.id, { name: names.roomName })
          : config.rooms.create(names.roomName);
        config.renameRoom(names);
      }
      config.setValue(SETUP_STEP_KEY, 'devices');
      roomsChanged();
      namesChanged();
      return { room: { id: made.id, name: made.name } };
    } catch (error) {
      return labelError(reply, error);
    }
  });

  /** `{ step }`: remember where the setup is, so it can be left and resumed; null ends it. */
  app.put('/api/setup/step', async (request, reply) => {
    const body = SetupStepBody.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    if (!setupStep()) return reply.code(409).send({ error: 'Setup is already finished' });
    config.setValue(SETUP_STEP_KEY, body.data.step ?? 'done');
    return reply.code(204).send();
  });

  // --- dashboards -------------------------------------------------------------------------

  app.get('/api/dashboards', { config: { access: 'signed-in' } }, async (request) =>
    dashboards ? dashboards.list(request.principal!) : [],
  );

  app.get('/api/dashboards/issues', async () =>
    dashboards ? dashboards.issues() : { issues: [], loadedAt: 0 },
  );

  app.get<{ Params: { id: string } }>(
    '/api/dashboards/:id',
    { config: { access: 'signed-in' } },
    async (request, reply) => {
      const dashboard = dashboards?.get(request.params.id, request.principal!);
      return dashboard ?? reply.code(404).send({ error: 'No such dashboard' });
    },
  );

  // The guide of a step someone does by hand: a script may use any topic, whether or not the
  // dashboard on screen lists it.
  app.get<{ Params: { '*': string } }>(
    '/api/help/*',
    { config: { access: 'signed-in' } },
    async (request, reply): Promise<HelpGuide | FastifyReply> => {
      const topics = dashboards?.helpTopics() ?? {};
      const wanted = request.params['*'];
      const topic = Object.hasOwn(topics, wanted) ? topics[wanted] : undefined;
      if (!topic) return reply.code(404).send({ error: 'This guide isn’t there' });
      const { id, title, icon, html, tabs } = topic;
      return { id, title, icon, html, tabs };
    },
  );

  // A locked panel's PIN, typed on its lock screen. It opens this panel only, for a while; what
  // locked it stays as it is. Wrong tries are counted, so a keypad can't be used to guess it.
  const unlockLimiter = new RateLimiter({ limit: 10, windowMs: 5 * 60 * 1000 });
  app.post('/api/panel/unlock', { config: { access: 'signed-in' } }, async (request, reply) => {
    const body = UnlockBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'Enter the PIN' });
    if (request.principal?.kind !== 'panel') {
      return reply.code(400).send({ error: 'Only panels have a PIN' });
    }
    const { id, name } = request.principal.panel;
    const wait = unlockLimiter.blocked(id);
    if (wait !== undefined) {
      return reply
        .code(429)
        .send({ error: `Too many tries. Wait ${Math.ceil(wait / 60)} min and try again.` });
    }
    const ok = locks.unlock(id, body.data.pin);
    if (ok === undefined) return reply.code(404).send({ error: 'This panel has no PIN' });
    if (!ok) {
      unlockLimiter.hit(id);
      log.info(`Wrong PIN on panel "${name}" from ${request.ip}`);
      return reply.code(403).send({ error: 'Wrong PIN' });
    }
    unlockLimiter.reset(id);
    log.info(`Panel "${name}" opened with its PIN`);
    return reply.code(204).send();
  });

  /** End what the PIN opened early: the Lock button on a panel its PIN opened. */
  app.post('/api/panel/lock', { config: { access: 'signed-in' } }, async (request, reply) => {
    if (request.principal?.kind === 'panel') locks.lockAgain(request.principal.panel.id);
    return reply.code(204).send();
  });

  // Theme stylesheets, wallpapers and fonts from the dashboards folder. YAML is never served.
  app.get<{ Params: { '*': string } }>(
    '/api/dashboard-files/*',
    { config: { access: 'signed-in' } },
    async (request, reply) => {
      const asset = dashboards?.asset(request.params['*']);
      if (!asset) return reply.code(404).send({ error: 'Not found' });
      return reply
        .type(asset.type)
        .header('cache-control', 'no-cache')
        .send(createReadStream(asset.file));
    },
  );

  // --- dashboard editor (admins only) -------------------------------------------------------

  const callEditor = async <E, T>(reply: FastifyReply, e: E | undefined, work: (e: E) => T) => {
    if (!e) return reply.code(404).send({ error: 'No dashboards folder' });
    try {
      return work(e);
    } catch (error) {
      if (error instanceof EditorError)
        return reply.code(error.status).send({ error: error.message });
      if (error instanceof z.ZodError) return badRequest(reply, error);
      throw error;
    }
  };
  const editorCall = <T>(reply: FastifyReply, work: (e: DashboardEditor) => T) =>
    callEditor(reply, editor, work);

  app.get('/api/editor/workspace', async (_request, reply) =>
    editorCall(reply, (e) => e.workspace()),
  );

  /**
   * Every entity, for the editor's entity picker: room by room in the rooms' order, by zone
   * within each (those in no zone first), then those in no room.
   */
  app.get('/api/editor/entities', async () => {
    const labels = new Map(devices.list().map((d) => [d.id, d.label]));
    const roomOrder = new Map(config.rooms.list().map((r, i) => [r.id, i]));
    const zoneOrder = new Map(config.rooms.listZones().map((z, i) => [z.id, i + 1]));
    const position = (s: { definition: { room?: { id: string }; zone?: { id: string } } }) => [
      s.definition.room ? (roomOrder.get(s.definition.room.id) ?? roomOrder.size) : roomOrder.size,
      s.definition.zone ? (zoneOrder.get(s.definition.zone.id) ?? 0) : 0,
    ];
    const snapshots = state.snapshot('*').sort((a, b) => {
      const [ra, za] = position(a) as [number, number];
      const [rb, zb] = position(b) as [number, number];
      return ra - rb || za - zb;
    });
    return snapshots.map((s) => {
      const deviceId = s.definition.deviceId;
      return {
        id: s.definition.id,
        key: s.definition.key,
        name: s.definition.name,
        ...(s.definition.driverName ? { driverName: s.definition.driverName } : {}),
        ...(s.definition.room ? { room: s.definition.room } : {}),
        ...(s.definition.zone ? { zone: s.definition.zone } : {}),
        device: deviceId,
        deviceLabel: labels.get(deviceId) ?? deviceId,
        capabilities: Object.keys(s.definition.capabilities),
      };
    });
  });

  app.get<{ Params: { id: string } }>('/api/editor/drafts/:id', async (request, reply) =>
    editorCall(reply, (e) => e.draft(request.params.id) ?? null),
  );

  app.put<{ Params: { id: string } }>('/api/editor/drafts/:id', async (request, reply) =>
    editorCall(reply, (e) => {
      const body = DraftBody.parse(request.body);
      const draft = e.saveDraft(
        request.params.id,
        body.files as never,
        actorOf(request.principal!).name,
      );
      return { updatedAt: draft.updatedAt };
    }),
  );

  app.delete<{ Params: { id: string } }>('/api/editor/drafts/:id', async (request, reply) =>
    editorCall(reply, (e) => {
      e.discardDraft(request.params.id);
      return reply.code(204).send();
    }),
  );

  /** Errors publishing would add, without writing anything. */
  app.get<{ Params: { id: string } }>('/api/editor/drafts/:id/check', async (request, reply) =>
    editorCall(reply, (e) => ({ issues: e.check(request.params.id) })),
  );

  app.post<{ Params: { id: string }; Body: { force?: boolean } | undefined }>(
    '/api/editor/drafts/:id/publish',
    async (request, reply) =>
      editorCall(reply, (e) => {
        const result = e.publish(request.params.id, actorOf(request.principal!).name, {
          force: request.body?.force === true,
        });
        return result.ok ? result : reply.code(409).send(result);
      }),
  );

  app.get('/api/editor/history', async (_request, reply) => editorCall(reply, (e) => e.history()));

  app.get<{ Params: { id: string } }>('/api/editor/history/:id', async (request, reply) =>
    editorCall(reply, (e) => e.historyFiles(request.params.id)),
  );

  app.post<{ Params: { id: string } }>('/api/editor/history/:id/restore', async (request, reply) =>
    editorCall(reply, (e) => e.restore(request.params.id, actorOf(request.principal!).name)),
  );

  /** YAML text for one value in the editor's style, for its "Edit YAML" boxes. */
  app.post<{ Body: { file?: string; value?: unknown } }>(
    '/api/editor/yaml/write',
    async (request) => ({
      text: writeRaw(request.body?.file ?? 'snippet.yaml', (request.body?.value ?? null) as never),
    }),
  );

  app.post<{ Body: { text?: string } }>('/api/editor/yaml/read', async (request, reply) => {
    try {
      return { value: readRaw(String(request.body?.text ?? '')).value };
    } catch (error) {
      return reply
        .code(400)
        .send({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  // Devices added, removed or renamed change which entities `device/key` references name.
  app.addHook('onResponse', async (request) => {
    const route = request.routeOptions.url ?? '';
    if (request.method !== 'GET' && /^\/api\/(devices|settings|config\/import)/.test(route)) {
      automations?.devicesChanged();
      dashboards?.devicesChanged();
    }
    // Dashboards and variables list panels by name.
    if (request.method !== 'GET' && route.startsWith('/api/panels')) {
      locks.refresh();
      variables.panelsChanged();
      dashboards?.panelsChanged();
    }
  });

  // --- automations --------------------------------------------------------------------------

  app.get('/api/automations', async () => ({
    items: automations?.list() ?? [],
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    ...(automations?.issues() ?? { issues: [], loadedAt: 0 }),
  }));

  // Editing their files: text, with drafts and history like the dashboards'.
  const automationCall = <T>(reply: FastifyReply, work: (e: AutomationEditor) => T) =>
    callEditor(reply, automationEditor, work);
  type FileQuery = { Querystring: { file?: string } };

  app.get('/api/automation-editor/files', async (_request, reply) =>
    automationCall(reply, (e) => e.files()),
  );

  app.get('/api/automation-editor/refs', async () => automations?.refs() ?? []);

  app.get<FileQuery>('/api/automation-editor/file', async (request, reply) =>
    automationCall(reply, (e) => e.open(request.query.file ?? '')),
  );

  /** What else uses the things this file defines, to warn before deleting it. */
  app.get<FileQuery>('/api/automation-editor/uses', async (request) => {
    const { file } = request.query;
    const uses = (automations?.list() ?? [])
      .filter((item) => item.file === file)
      .flatMap(({ key }): DeviceUse[] => [
        ...(dashboards?.usesOf(SYSTEM_DEVICE_ID, key) ?? []).map((d) => ({
          kind: 'dashboard' as const,
          name: d.title,
        })),
        ...automations!.usesOf(SYSTEM_DEVICE_ID, { key, ...(file ? { besides: file } : {}) }),
      ]);
    return [...new Map(uses.map((u) => [`${u.kind}|${u.name}`, u])).values()];
  });

  app.put('/api/automation-editor/draft', async (request, reply) =>
    automationCall(reply, (e) => {
      const body = AutomationDraftBody.parse(request.body);
      const draft = e.saveDraft(body, actorOf(request.principal!).name);
      return { saved: draft !== null };
    }),
  );

  app.delete<FileQuery>('/api/automation-editor/draft', async (request, reply) =>
    automationCall(reply, (e) => {
      e.discardDraft(request.query.file ?? '');
      return reply.code(204).send();
    }),
  );

  /** Problems with a file as typed, without writing anything. */
  app.post('/api/automation-editor/check', async (request, reply) =>
    automationCall(reply, (e) => {
      const body = AutomationDraftBody.pick({ file: true, text: true }).parse(request.body);
      return { issues: e.check(body.file, body.text) };
    }),
  );

  /** An automation or script file as the forms see it, and back. */
  app.post('/api/automation-editor/form/read', async (request, reply) =>
    automationCall(reply, (e) => {
      const body = FormReadBody.parse(request.body);
      return e.readForm(body.file, body.text);
    }),
  );
  app.post('/api/automation-editor/form/write', async (request, reply) =>
    automationCall(reply, (e) => {
      const body = FormWriteBody.parse(request.body);
      return e.writeForm(body.file, body.value);
    }),
  );

  app.post('/api/automation-editor/publish', async (request, reply) =>
    automationCall(reply, (e) => {
      const body = AutomationPublishBody.parse(request.body);
      const result = e.publish(body, actorOf(request.principal!).name);
      return result.ok ? result : reply.code(409).send(result);
    }),
  );

  app.get('/api/automation-editor/history', async (_request, reply) =>
    automationCall(reply, (e) => e.history()),
  );

  app.get<{ Params: { id: string }; Querystring: { file?: string } }>(
    '/api/automation-editor/history/:id',
    async (request, reply) =>
      automationCall(reply, (e) => ({
        text: e.oldText(request.params.id, request.query.file ?? ''),
      })),
  );

  app.get('/api/drivers', async () => drivers.list().map((d) => d.manifest));

  /** The settings form for adding a device, for drivers with `dynamicConfig` as for the rest. */
  app.get<{ Params: { id: string } }>('/api/drivers/:id/config-fields', async (request, reply) => {
    try {
      return await devices.driverConfigFields(request.params.id);
    } catch (error) {
      return deviceError(reply, error);
    }
  });

  app.get<{ Params: { id: string } }>('/api/devices/:id/config-fields', async (request, reply) => {
    try {
      return await devices.deviceConfigFields(request.params.id);
    } catch (error) {
      return deviceError(reply, error);
    }
  });

  // --- Companion modules --------------------------------------------------------------------

  app.get('/api/modules', async () => moduleManager?.list() ?? { modules: [], problems: [] });

  await app.register(async (scope) => {
    // Straight to a file: a package is too large to hold as a request body.
    scope.addContentTypeParser('application/octet-stream', (_request, payload, done) =>
      done(null, payload),
    );
    scope.post('/api/modules', async (request, reply) => {
      if (!moduleManager) return reply.code(404).send({ error: 'This server takes no modules' });
      if (!(request.body instanceof Readable)) {
        return reply.code(415).send({ error: 'Send the package as application/octet-stream' });
      }
      try {
        const installed = await moduleManager.install(request.body);
        discovery.driversChanged();
        return await reply.code(201).send(installed);
      } catch (error) {
        return deviceError(reply, error);
      }
    });
  });

  app.delete<{ Params: { id: string } }>('/api/modules/:id', async (request, reply) => {
    try {
      if (!moduleManager) throw new DeviceError(404, 'This server takes no modules');
      moduleManager.remove(request.params.id);
      discovery.driversChanged();
      return await reply.code(204).send();
    } catch (error) {
      return deviceError(reply, error);
    }
  });

  // --- rooms, zones, friendly names ---------------------------------------------------------

  /** Panels show the new names at once; pages that list labels refetch. */
  const labelsChanged = () => {
    relabel();
    for (const session of sessions) session.push({ type: 'entity-labels-changed' });
  };
  /** Rooms changed: config naming them is checked again. */
  const roomsChanged = () => {
    labelsChanged();
    automations?.roomsChanged();
    dashboards?.devicesChanged();
  };

  /** Every entity the server knows now, and those with a stored label whose device is quiet. */
  app.get('/api/entities', async () => {
    const stored = config.listDevices();
    const deviceLabels = new Map(stored.map((d) => [d.id, d.label]));
    const placements = new Map(stored.map((d) => [d.id, d]));
    const labels = new Map(config.labels.list().map((l) => [labelKey(l.deviceId, l.key), l]));
    const entities: EntityListing[] = [];
    const seen = new Set<string>();
    const place = (deviceId: string, label: StoredLabel | undefined) => {
      const device = placements.get(deviceId);
      return {
        ...(label?.room ? { room: label.room } : {}),
        ...(label?.zone ? { zone: label.zone } : {}),
        ...(device?.roomId ? { deviceRoom: device.roomId } : {}),
        ...(device?.zoneId ? { deviceZone: device.zoneId } : {}),
      };
    };
    for (const { definition } of state.snapshot('*')) {
      const { deviceId, key } = definition;
      // The server's own entities (scripts, the lock) are named in their YAML.
      if (!deviceLabels.has(deviceId)) continue;
      const label = labels.get(labelKey(deviceId, key));
      seen.add(labelKey(deviceId, key));
      entities.push({
        id: definition.id,
        deviceId,
        deviceLabel: deviceLabels.get(deviceId)!,
        key,
        driverName: definition.driverName ?? definition.name,
        ...(label?.name ? { name: label.name } : {}),
        ...place(deviceId, label),
        capabilities: Object.keys(definition.capabilities),
        reported: true,
      });
    }
    for (const label of labels.values()) {
      if (seen.has(labelKey(label.deviceId, label.key))) continue;
      entities.push({
        id: state.entityId(label.deviceId, label.key),
        deviceId: label.deviceId,
        deviceLabel: deviceLabels.get(label.deviceId) ?? label.deviceId,
        key: label.key,
        ...(label.name ? { name: label.name } : {}),
        ...place(label.deviceId, label),
        capabilities: [],
        reported: false,
      });
    }
    return { rooms: config.rooms.list(), zones: config.rooms.listZones(), entities };
  });

  /** `{ name?, room?, zone? }`: `null` or `""` clears; a part left out stays as it is. */
  app.put<{ Params: { id: string } }>('/api/entities/:id', async (request, reply) => {
    const body = LabelBody.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    const parts = parseEntityId(request.params.id);
    if (!parts || parts.site !== state.namespace.site || parts.room !== state.namespace.room) {
      return reply.code(404).send({ error: `No entity "${request.params.id}" on this server` });
    }
    try {
      const patch: LabelPatch = {};
      if (body.data.name !== undefined) patch.name = body.data.name;
      if (body.data.room !== undefined) patch.room = body.data.room || null;
      if (body.data.zone !== undefined) patch.zone = body.data.zone || null;
      const label = config.labels.set(parts.device, parts.entity, patch);
      labelsChanged();
      return { id: request.params.id as EntityId, ...label };
    } catch (error) {
      return labelError(reply, error);
    }
  });

  /** Rooms in order, each with its zones. Panels read it too, for the overview's names. */
  const roomList = (): RoomInfo[] => {
    const zones = config.rooms.listZones();
    return config.rooms.list().map((r) => ({
      ...r,
      zones: zones.filter((z) => z.room === r.id).map(({ id, name }) => ({ id, name })),
    }));
  };
  const roomCall = async (reply: FastifyReply, work: () => unknown, status = 200) => {
    try {
      const result = work();
      roomsChanged();
      return await reply.code(status).send(result ?? null);
    } catch (error) {
      return labelError(reply, error);
    }
  };

  app.get('/api/rooms', { config: { access: 'signed-in' } }, async () => roomList());

  app.post('/api/rooms', async (request, reply) => {
    const body = RoomBody.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    return roomCall(reply, () => config.rooms.create(body.data.name), 201);
  });

  /** `{ ids }`: the rooms in their new order. */
  app.post('/api/rooms/order', async (request, reply) => {
    const body = OrderBody.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    return roomCall(reply, () => config.rooms.reorder(body.data.ids));
  });

  /** `{ name?, quickActions? }`: quick actions are entity ids, in order. */
  app.put<{ Params: { id: string } }>('/api/rooms/:id', async (request, reply) => {
    const body = RoomPatchBody.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    const unknown = body.data.quickActions?.find((id) => !parseEntityId(id));
    if (unknown !== undefined) {
      return reply.code(400).send({ error: `"${unknown}" is not an entity id` });
    }
    const patch: { name?: string; quickActions?: string[] } = {};
    if (body.data.name !== undefined) patch.name = body.data.name;
    if (body.data.quickActions !== undefined) patch.quickActions = body.data.quickActions;
    return roomCall(reply, () => config.rooms.update(request.params.id, patch));
  });

  app.delete<{ Params: { id: string } }>('/api/rooms/:id', async (request, reply) =>
    roomCall(reply, () => config.rooms.remove(request.params.id), 204),
  );

  app.post<{ Params: { id: string } }>('/api/rooms/:id/zones', async (request, reply) => {
    const body = RoomBody.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    return roomCall(reply, () => config.rooms.createZone(request.params.id, body.data.name), 201);
  });

  /** `{ ids }`: the room's zones in their new order. */
  app.post<{ Params: { id: string } }>('/api/rooms/:id/zones/order', async (request, reply) => {
    const body = OrderBody.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    return roomCall(reply, () => config.rooms.reorderZones(request.params.id, body.data.ids));
  });

  /** Every zone, with its room's id. */
  app.get('/api/zones', async () => config.rooms.listZones());

  app.put<{ Params: { id: string } }>('/api/zones/:id', async (request, reply) => {
    const body = RoomBody.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    return roomCall(reply, () => config.rooms.renameZone(request.params.id, body.data.name));
  });

  app.delete<{ Params: { id: string } }>('/api/zones/:id', async (request, reply) =>
    roomCall(reply, () => config.rooms.removeZone(request.params.id), 204),
  );

  /** The building overview: every room with what it holds; live state comes over WebSocket. */
  app.get('/api/overview', { config: { access: 'signed-in' } }, async (): Promise<Overview> => {
    const rooms = roomList();
    const panelList = auth.listPanels();
    const deviceList = devices.list();
    const snapshots = state.snapshot('*');
    const card = (roomId: string | null, name: string, zones: NamedRef[]): OverviewRoom => {
      const inRoom = snapshots.filter((s) => (s.definition.room?.id ?? null) === roomId);
      const own = inRoom.filter((s) => s.definition.deviceId === SYSTEM_DEVICE_ID);
      const room = rooms.find((r) => r.id === roomId);
      const quickActions = (room?.quickActions ?? []).flatMap((id) => {
        const snapshot = state.get(id);
        if (!snapshot) return [];
        return [{ entityId: snapshot.definition.id, name: snapshot.definition.name }];
      });
      return {
        id: roomId,
        name,
        zones,
        devices: deviceList
          .filter((d) => (d.room ?? null) === roomId)
          .map((d) => ({
            id: d.id,
            label: d.label,
            status: d.status,
            ...(d.statusMessage ? { statusMessage: d.statusMessage } : {}),
            condition: d.condition,
            ...(d.conditionReason ? { conditionReason: d.conditionReason } : {}),
            ...(d.behind ? { behind: d.behind } : {}),
            ...(d.zone ? { zone: d.zone } : {}),
          })),
        entities: inRoom
          .filter((s) => s.definition.deviceId !== SYSTEM_DEVICE_ID)
          .map((s) => s.definition.id),
        routines: own.filter((s) => 'run' in s.definition.capabilities).map((s) => s.definition.id),
        checklists: own
          .filter((s) => 'checklist' in s.definition.capabilities)
          .map((s) => s.definition.id),
        quickActions,
        lockedPanels: panelList.filter(
          (p) => (p.room ?? null) === roomId && locks.info(p.id)?.locked,
        ).length,
        panels: panelList.filter((p) => (p.room ?? null) === roomId).length,
      };
    };
    const cards = rooms.map((r) => card(r.id, r.name, r.zones));
    const elsewhere = card(null, rooms.length ? 'Not in a room' : room.name, []);
    if (rooms.length === 0 || elsewhere.devices.length > 0 || elsewhere.entities.length > 0) {
      cards.push(elsewhere);
    }
    return {
      site,
      rooms: cards,
    };
  });

  // --- variables ------------------------------------------------------------------------------
  // Definitions are changed here, by admins; values change through commands like any entity's.

  /** The panels a device, or one entity of it, locks. */
  const panelsLockedBy = (deviceId: string, key?: string): DeviceUse[] =>
    locks
      .usedBy(deviceId, key)
      .map((id) => ({ kind: 'panel' as const, name: auth.getPanel(id)?.name ?? id }));

  app.get('/api/variables', async () => variables.list());

  app.post('/api/variables', async (request, reply) => {
    try {
      return await reply.code(201).send(variables.create(request.body));
    } catch (error) {
      return variableError(reply, error);
    }
  });

  /** `{ ids }`: the variables in their new order. */
  app.post('/api/variables/order', async (request, reply) => {
    const body = VariableOrderBody.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    try {
      return variables.reorder(body.data.ids);
    } catch (error) {
      return variableError(reply, error);
    }
  });

  app.put<{ Params: { id: string }; Body: VariableDefinitionInput }>(
    '/api/variables/:id',
    async (request, reply) => {
      try {
        return variables.update(request.params.id, request.body);
      } catch (error) {
        return variableError(reply, error);
      }
    },
  );

  app.delete<{ Params: { id: string } }>('/api/variables/:id', async (request, reply) => {
    try {
      variables.remove(request.params.id);
      return await reply.code(204).send();
    } catch (error) {
      return variableError(reply, error);
    }
  });

  /** What refers to the variable (by its id or an earlier one), to show before a rename or delete. */
  app.get<{ Params: { id: string } }>('/api/variables/:id/usage', async (request, reply) => {
    const { id } = request.params;
    if (!variables.get(id)) return reply.code(404).send({ error: `No variable "${id}"` });
    const key = variableKey(id);
    const uses: DeviceUse[] = [
      ...(dashboards?.usesOf(SYSTEM_DEVICE_ID, key) ?? []).map((d) => ({
        kind: 'dashboard' as const,
        name: d.title,
      })),
      ...(automations?.usesOf(SYSTEM_DEVICE_ID, { key }) ?? []),
      ...panelsLockedBy(SYSTEM_DEVICE_ID, key),
    ];
    return uses;
  });

  app.get('/api/devices', async () => devices.list());

  app.get<{ Params: { id: string } }>('/api/devices/:id', async (request, reply) => {
    const device = devices.get(request.params.id);
    return device ?? reply.code(404).send({ error: 'No such device' });
  });

  // Pictures a device serves for panels (slide thumbnails...), fetched through its driver.
  app.get<{ Params: { id: string; '*': string } }>(
    '/api/devices/:id/assets/*',
    { config: { access: 'signed-in' } },
    async (request, reply) => {
      const result = await assets.get(request.params.id, request.params['*']);
      if (!result.ok) {
        const status =
          result.error.code === 'not_found' || result.error.code === 'unknown_entity'
            ? 404
            : result.error.code === 'timeout'
              ? 504
              : 503;
        return reply.code(status).send({ error: result.error.message });
      }
      // Only pictures, and never anything a browser would run: the response is on our origin.
      const type = result.contentType.split(';')[0]!.trim().toLowerCase();
      if (!/^image\/(jpeg|png|gif|webp|svg\+xml)$/.test(type)) {
        log.warn(`Device ${request.params.id} sent an asset of type ${type}; refused`);
        return reply.code(502).send({ error: 'The device sent something that is not a picture' });
      }
      return reply
        .type(type)
        .header('cache-control', 'private, max-age=86400')
        .header('x-content-type-options', 'nosniff')
        .header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox")
        .send(result.data);
    },
  );

  /** What would stop working without this device. */
  app.get<{ Params: { id: string } }>('/api/devices/:id/usage', async (request, reply) => {
    const { id } = request.params;
    if (!devices.get(id)) return reply.code(404).send({ error: `No device "${id}"` });
    const uses: DeviceUse[] = [
      ...(dashboards?.usesOf(id) ?? []).map((d) => ({ kind: 'dashboard' as const, name: d.title })),
      ...(automations?.usesOf(id) ?? []),
      ...panelsLockedBy(id),
      ...devices.poweredFrom(id).map((name) => ({ kind: 'device' as const, name })),
    ];
    return uses;
  });

  app.post('/api/devices', async (request, reply) => {
    const body = DeviceCreateBody.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    const { driverId, label, enabled, config: deviceConfig, secrets } = body.data;
    const { room: roomId, zone } = body.data;
    const power = powerPatch(body.data);
    // Checked first, so a wrong room doesn't leave a device behind.
    try {
      config.rooms.resolvePlacement({}, placementPatch(roomId, zone));
    } catch (error) {
      return labelError(reply, error);
    }
    try {
      const device = await devices.create({
        driverId,
        label,
        ...(power ? { power } : {}),
        ...(enabled === undefined ? {} : { enabled }),
        ...(deviceConfig === undefined ? {} : { config: deviceConfig }),
        ...(secrets === undefined ? {} : { secrets }),
      });
      if (roomId || zone) {
        config.rooms.placeDevice(device.id, placementPatch(roomId, zone));
        labelsChanged();
      }
      return reply.code(201).send(devices.get(device.id) ?? device);
    } catch (error) {
      return deviceError(reply, error);
    }
  });

  app.put<{ Params: { id: string } }>('/api/devices/:id', async (request, reply) => {
    const body = DevicePatchBody.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    const { room: roomId, zone, label, enabled, config: deviceConfig, secrets } = body.data;
    const power = powerPatch(body.data);
    if (roomId !== undefined || zone !== undefined) {
      try {
        config.rooms.placeDevice(request.params.id, placementPatch(roomId, zone));
        labelsChanged();
      } catch (error) {
        return labelError(reply, error);
      }
    }
    try {
      const patch = Object.fromEntries(
        Object.entries({ label, enabled, config: deviceConfig, secrets, power }).filter(
          ([, value]) => value !== undefined,
        ),
      );
      // Moving a device to another room doesn't restart it.
      if (Object.keys(patch).length === 0) {
        return devices.get(request.params.id) ?? reply.code(404).send({ error: 'No such device' });
      }
      return await devices.update(request.params.id, patch);
    } catch (error) {
      return deviceError(reply, error);
    }
  });

  // Signing a device in to its online account (Spotify); see drivers/sign-in.ts.
  const redirectUri = () => {
    const address = app.server.address();
    return SignInFlows.redirectUri(
      typeof address === 'object' && address !== null ? address.port : 3000,
    );
  };
  const signInError = (reply: FastifyReply, result: Extract<SignInReply, { ok: false }>) =>
    reply
      .code(
        result.error.code === 'unknown_entity'
          ? 404
          : result.error.code === 'unavailable'
            ? 503
            : 400,
      )
      .send({ error: result.error.message });

  app.get<{ Params: { id: string } }>('/api/devices/:id/sign-in', async (request, reply) => {
    if (!devices.get(request.params.id)) return reply.code(404).send({ error: 'No such device' });
    return { redirectUri: redirectUri() };
  });

  app.post<{ Params: { id: string } }>('/api/devices/:id/sign-in', async (request, reply) => {
    const result = await signIns.begin(request.params.id, redirectUri());
    if (!result.ok) return signInError(reply, result);
    return { url: result.url, redirectUri: redirectUri() };
  });

  app.post<{ Params: { id: string } }>(
    '/api/devices/:id/sign-in/finish',
    async (request, reply) => {
      const body = SignInFinishBody.safeParse(request.body);
      if (!body.success) return badRequest(reply, body.error);
      const result = await signIns.finish(body.data.url, request.params.id);
      if (!result.ok) return signInError(reply, result);
      return reply.code(204).send();
    },
  );

  // Where the account's site sends the browser back to. Public: the browser on the server's own
  // computer is at 127.0.0.1, which has no session cookie. The one-time `state` is the check.
  app.get(SIGN_IN_CALLBACK_PATH, { config: { access: 'public' } }, async (request, reply) => {
    const result = await signIns.finish(`http://127.0.0.1${request.url}`);
    reply.type('text/html').header('cache-control', 'no-store');
    if (!result.ok) return reply.code(400).send(signInPage(false, result.error.message));
    return reply.send(
      signInPage(true, 'The device is signed in. You can close this tab and go back to Enlighten.'),
    );
  });

  app.delete<{ Params: { id: string } }>('/api/devices/:id', async (request, reply) => {
    try {
      await devices.remove(request.params.id);
      assets.forgetDevice(request.params.id);
      // Its labels went with it.
      labelsChanged();
      return reply.code(204).send();
    } catch (error) {
      return deviceError(reply, error);
    }
  });

  app.get<{ Querystring: { includeSecrets?: string } }>(
    '/api/config/export',
    async (request, reply) => {
      const includeSecrets = request.query.includeSecrets === 'true';
      const date = new Date().toISOString().slice(0, 10);
      const { room: currentRoom } = config.getSettings();
      return reply
        .header(
          'content-disposition',
          `attachment; filename="enlighten-${currentRoom.id}-${date}.json"`,
        )
        .send(config.exportConfig({ includeSecrets }));
    },
  );

  app.post('/api/config/import', async (request, reply) => {
    const query = ImportQuery.safeParse(request.query);
    const body = ConfigExportSchema.safeParse(request.body);
    if (!query.success) return badRequest(reply, query.error);
    if (!body.success) return badRequest(reply, body.error);
    try {
      const missingSecrets = await devices.importConfig(body.data, {
        restoreSettings: query.data.restoreSettings === 'true',
      });
      labelsChanged();
      variables.reload();
      return { ok: true, devices: devices.list().length, missingSecrets };
    } catch (error) {
      return deviceError(reply, error);
    }
  });

  // --- discovery ----------------------------------------------------------------------------
  // Devices found on the network (see discovery/service.ts). Nothing is added from here: the
  // page fills in the form of a new device, and an admin saves it.

  app.get('/api/discovery', async () => discovery.status());

  app.put('/api/discovery', async (request, reply) => {
    const body = DiscoveryBody.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    discovery.setEnabled(body.data.enabled);
    return discovery.status();
  });

  app.post('/api/discovery/search', async (_request, reply) => {
    if (!discovery.enabled) return reply.code(409).send({ error: 'Discovery is turned off' });
    discovery.search();
    return reply.code(204).send();
  });

  app.post('/api/discovery/ignore', async (request, reply) => {
    const body = DiscoveryKeyBody.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    if (!discovery.ignore(body.data.key)) {
      return reply.code(404).send({ error: 'It is no longer on the network' });
    }
    return discovery.status();
  });

  app.post('/api/discovery/unignore', async (request, reply) => {
    const body = DiscoveryKeyBody.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    discovery.unignore(body.data.key);
    return discovery.status();
  });

  /** Point a device that moved at its new address: the one the admin was shown, or not at all. */
  app.post('/api/discovery/update', async (request, reply) => {
    const body = DiscoveryUpdateBody.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    const { deviceId, address } = body.data;
    const moved = discovery.status().moved.find((m) => m.deviceId === deviceId);
    if (moved?.address !== address) {
      return reply.code(409).send({ error: 'That is out of date. Look at the list again' });
    }
    try {
      return await devices.update(deviceId, { config: moved.config });
    } catch (error) {
      return deviceError(reply, error);
    }
  });

  // --- WebSocket ------------------------------------------------------------------------------

  const sessions = new Set<ClientSession>();
  // Differs between runs of the server too, as files can change while it is stopped.
  const run = randomUUID().slice(0, 8);
  let configChanges = 0;
  const configVersion = () => `${run}-${configChanges}`;
  // Open panels refetch their dashboard when its files change, and the automations page when
  // automation files do. Those that aren't connected can tell from the version on `welcome`.
  const configChanged = () => {
    configChanges++;
    for (const session of sessions) {
      session.push({ type: 'dashboards-changed', configVersion: configVersion() });
    }
  };
  dashboards?.on('changed', configChanged);
  automations?.on('changed', configChanged);
  // Panels learn at once when they lock or open.
  locks.on('changed', () => {
    for (const session of sessions) {
      session.refreshLock();
      session.push({ type: 'panel-locks-changed' });
    }
  });
  // A variable added, removed or renamed changes what `variable.x` names in config; pages that
  // list them refetch, and panels learn which they may only look at.
  // Before start (demo mode adding the example's), loading at start sees them all at once.
  let started = false;
  variables.on('changed', () => {
    locks.refresh();
    if (started) automations?.reload();
    for (const session of sessions) session.push({ type: 'variables-changed' });
  });
  discovery.on('changed', () => {
    for (const session of sessions) session.push({ type: 'discovery-changed' });
  });
  variables.on('access', () => {
    for (const session of sessions) session.refreshReadOnly();
  });

  // A tablet that loses Wi-Fi or power doesn't close its connection. Browsers answer pings by
  // themselves, so one that doesn't is gone; dropping it keeps the Panels page truthful.
  const answered = new Map<WebSocket, boolean>();
  const pingTimer = setInterval(() => {
    for (const [socket, alive] of answered) {
      if (!alive) {
        socket.terminate();
        continue;
      }
      answered.set(socket, false);
      socket.ping();
    }
  }, options.clientPingMs ?? 15_000);
  pingTimer.unref();

  // Public at the HTTP level so that a client that isn't signed in gets a close code it can act
  // on (4401) rather than a failed upgrade it can't tell from a network error.
  app.get(WEBSOCKET_PATH, { websocket: true, config: { access: 'public' } }, (socket, request) => {
    const principal = request.principal;
    if (!principal) {
      socket.close(CLOSE_UNAUTHORIZED, 'Sign in first');
      return;
    }
    const id = randomUUID().slice(0, 8);
    const actor = actorOf(principal);
    const session = new ClientSession({
      id,
      socket,
      store: state,
      router,
      actor,
      log: log.child({ client: id, [actor.kind]: actor.name }),
      room: () => config.getSettings(),
      configVersion: configVersion(),
      lockState: (who) => locks.stateFor(who),
      readOnly: () => variables.readOnlyFor(actor),
    });
    sessions.add(session);
    answered.set(socket, true);
    socket.on('pong', () => answered.set(socket, true));
    const untrack = connections.add({
      principal,
      close: (code, reason) => socket.close(code, reason),
    });
    socket.on('message', (data) => {
      void session.receive(data.toString());
    });
    socket.on('close', () => {
      answered.delete(socket);
      untrack();
      session.close();
      sessions.delete(session);
    });
  });

  await registerVideoRoutes(app, {
    relay: video,
    connections,
    log: log.child({ component: 'video' }),
  });

  // --- web app --------------------------------------------------------------------------------

  if (options.webDir && existsSync(options.webDir)) {
    await app.register(fastifyStatic, { root: options.webDir, wildcard: false });
    // Client-side routes (e.g. /admin/devices) all load the app shell.
    app.setNotFoundHandler((request, reply) => {
      if (request.method === 'GET' && !request.url.startsWith('/api/')) {
        return reply.sendFile('index.html');
      }
      return reply.code(404).send({ error: 'Not found' });
    });
  }

  devices.startAll();
  if (options.seedSimulator) {
    // One simulated device per profile, matched by label, so existing development databases
    // gain any that are missing. Dashboards refer to these devices by their label's slug
    // (dlive-sim, onyx-sim, ...), so the labels must not change. "Simulator" comes first: the
    // hard-coded panel page binds to the first simulator device.
    const seeds: { label: string; profile: string }[] = [
      { label: 'Simulator', profile: 'basic' },
      { label: 'dLive (sim)', profile: 'dlive' },
      { label: 'ONYX (sim)', profile: 'onyx' },
      { label: 'ProPresenter Screens (sim)', profile: 'propresenter' },
      { label: 'ProPresenter LED (sim)', profile: 'propresenter' },
      { label: 'ATEM (sim)', profile: 'atem' },
      { label: 'Videohub (sim)', profile: 'videohub' },
      { label: 'Wireless (sim)', profile: 'wireless' },
      { label: 'Music (sim)', profile: 'music' },
      { label: 'Power (sim)', profile: 'power' },
      { label: 'Kids power (sim)', profile: 'power' },
    ];
    // A renamed one still counts, by its former name.
    const names = new Set(
      config.listDevices().flatMap((d) => [slugify(d.label), ...d.formerNames]),
    );
    for (const { label, profile } of seeds) {
      if (names.has(slugify(label))) continue;
      await devices.create({ driverId: 'simulator', label, config: { profile } });
    }
    // ffmpeg's test pattern, for the video widget. Without ffmpeg it says how to install it.
    if (!names.has(slugify('Test Pattern (sim)'))) {
      await devices.create({
        driverId: 'video-capture',
        label: 'Test Pattern (sim)',
        config: { source: 'test-pattern', resolution: '640x360', fps: 15, bitrate: 500 },
      });
    }
    seedRooms();
    // The example dashboards and automations use these; add them once, by id.
    for (const example of EXAMPLE_VARIABLES) {
      if (!variables.get(example.id)) variables.create(example);
    }
  }

  /**
   * The example's two rooms, each made once (by id), and a room for each simulated device that
   * has none. Rooms and devices an admin changed are left alone.
   */
  function seedRooms(): void {
    const plan: { id: string; name: string; zones: string[] }[] = [
      { id: 'main-room', name: 'Main room', zones: ['Stage', 'Booth'] },
      { id: 'kids-room', name: 'Kids room', zones: [] },
    ];
    for (const { id, name, zones } of plan) {
      const taken = config.rooms.list().some((r) => r.name.toLowerCase() === name.toLowerCase());
      if (config.rooms.get(id) || taken) continue;
      const made = config.rooms.create(name);
      if (made.id !== id) continue;
      for (const zone of zones) config.rooms.createZone(id, zone);
    }
    const zoneOf = (roomId: string, name: string) =>
      config.rooms.listZones().find((z) => z.room === roomId && z.name === name)?.id;
    const places: Record<string, [room: string, zone?: string]> = {
      'kids-power-sim': ['kids-room'],
      'dlive-sim': ['main-room', 'Booth'],
      'onyx-sim': ['main-room', 'Booth'],
      'atem-sim': ['main-room', 'Booth'],
      'videohub-sim': ['main-room', 'Booth'],
      'wireless-sim': ['main-room', 'Stage'],
      'propresenter-screens-sim': ['main-room', 'Booth'],
      'propresenter-led-sim': ['main-room', 'Booth'],
      'test-pattern-sim': ['main-room', 'Booth'],
    };
    for (const device of config.listDevices()) {
      const simulated = device.driverId === 'simulator' || slugify(device.label) in places;
      if (device.roomId || !simulated) continue;
      const [roomId, zoneName] = places[slugify(device.label)] ?? ['main-room'];
      if (!config.rooms.get(roomId)) continue;
      const zone = zoneName ? zoneOf(roomId, zoneName) : undefined;
      config.rooms.placeDevice(device.id, { room: roomId, ...(zone ? { zone } : {}) });
    }
    const actions: Record<string, string[]> = {
      'main-room': ['script.sunday_service', 'script.room_off'],
      'kids-room': ['script.kids_on', 'script.kids_off'],
    };
    for (const [roomId, keys] of Object.entries(actions)) {
      const found = config.rooms.get(roomId);
      if (!found || found.quickActions.length > 0) continue;
      config.rooms.update(roomId, { quickActions: keys.map((key) => system.entityId(key)) });
    }
    relabel();
  }

  started = true;
  automations?.start();
  dashboards?.start();
  discovery.start();

  return {
    app,
    state,
    config,
    devices,
    router,
    auth,
    dashboards,
    automations,
    locks,
    variables,
    video,
    discovery,
    async close() {
      discovery.stop();
      clearInterval(revalidateTimer);
      clearInterval(pingTimer);
      locks.close();
      video.close();
      automations?.stop();
      dashboards?.stop();
      await app.close();
      await devices.stopAll();
      config.close();
    },
  };
}
