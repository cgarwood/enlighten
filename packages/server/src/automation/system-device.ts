/**
 * The built-in "Enlighten" device: entities the server itself provides rather than a driver.
 * The service lock, every automation, script and scene live here, so panels and automations
 * use them like any other entity (`call service-lock switch.set`, `state('script.room_on')`).
 *
 * It sits in the same state store and behind the same command router as real devices, so
 * commands to it are validated, logged and subject to the service lock like any other.
 */
import type {
  CommandOrigin,
  CommandResult,
  LocalCommand,
  LocalEntityDefinition,
  StatefulCapabilityType,
} from '@enlighten/core';
import type { CommandTarget } from '../commands/router.ts';
import type { StateStore } from '../state/store.ts';

/** Its device id. Generated device ids are 8 characters, so this can't collide with one. */
export const SYSTEM_DEVICE_ID = 'enlighten';
export const SYSTEM_DEVICE_LABEL = 'Enlighten';

export type SystemCommandHandler = (
  command: LocalCommand,
  origin: CommandOrigin | undefined,
) => CommandResult | Promise<CommandResult>;

export interface SystemEntity {
  definition: LocalEntityDefinition;
  handle: SystemCommandHandler;
}

/** A provider of system entities, e.g. the service lock or the automation service. */
export interface SystemEntitySource {
  entities(): SystemEntity[];
}

export class SystemDevice implements CommandTarget {
  readonly #store: StateStore;
  readonly #sources: SystemEntitySource[] = [];
  #handlers = new Map<string, SystemCommandHandler>();

  constructor(store: StateStore) {
    this.#store = store;
    store.setDeviceStatus(SYSTEM_DEVICE_ID, 'ok');
  }

  addSource(source: SystemEntitySource): void {
    this.#sources.push(source);
    this.refresh();
  }

  /** Publish the entity list again; call when a source's entities change. */
  refresh(): void {
    const entities = this.#sources.flatMap((source) => source.entities());
    this.#handlers = new Map(entities.map((e) => [e.definition.key, e.handle]));
    this.#store.setDeviceEntities(
      SYSTEM_DEVICE_ID,
      entities.map((e) => e.definition),
    );
  }

  setState(key: string, capability: StatefulCapabilityType, state: unknown): void {
    this.#store.updateState(SYSTEM_DEVICE_ID, key, capability, state);
  }

  /** The id of one of its entities. */
  entityId(key: string): string {
    return this.#store.entityId(SYSTEM_DEVICE_ID, key);
  }

  async sendCommand(command: LocalCommand, origin?: CommandOrigin): Promise<CommandResult> {
    const handler = this.#handlers.get(command.entity);
    if (!handler) {
      return { ok: false, error: { code: 'unknown_entity', message: `No "${command.entity}"` } };
    }
    return handler(command, origin);
  }
}
