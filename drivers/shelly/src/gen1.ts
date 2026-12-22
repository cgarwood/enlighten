/**
 * Gen1 devices (Shelly 1, 1PM, 2.5, 4Pro, Plug, Plug S, …): HTTP requests, with basic
 * authentication if a login is set. They can push over CoIoT (multicast) or MQTT, but both need
 * setting up on the device, so the driver polls `/status`, and `/settings` once a minute for
 * the names. Two failed polls in a row mean the device is gone.
 */
import { DriverError } from '@enlighten/core';
import { messageOf } from '@enlighten/driver-kit';
import { getJson, type Address, type ClientEvents, type ShellyClient } from './client.ts';
import { gen1Snapshot, type Json } from './snapshot.ts';

const SETTINGS_REFRESH_MS = 60_000;

export class Gen1Client implements ShellyClient {
  readonly #address: Address;
  readonly #type: string;
  readonly #pollMs: number;
  readonly #events: ClientEvents;
  #settings: Json = {};
  #settingsReadAt = 0;
  #closed = false;
  #timer: NodeJS.Timeout | undefined;
  #polling = false;
  /** A command was sent while a poll was running, so its answer may already be old. */
  #pollAgain = false;
  #misses = 0;

  constructor(address: Address, type: string, pollMs: number, events: ClientEvents) {
    this.#address = address;
    this.#type = type;
    this.#pollMs = pollMs;
    this.#events = events;
  }

  async connect(): Promise<void> {
    await this.#read();
    this.#schedule(this.#pollMs);
  }

  async setRelay(id: number, to: 'on' | 'off' | 'toggle'): Promise<void> {
    const answer = await getJson(this.#address, `/relay/${id}?turn=${to}`, true);
    if (this.#polling) this.#pollAgain = true;
    else this.#schedule(0);
    if (to === 'on' && answer.ison === false) {
      throw new DriverError(
        'device_error',
        answer.overpower === true
          ? 'The Shelly kept the relay off because it was overloaded'
          : 'The Shelly kept the relay off',
      );
    }
  }

  close(): void {
    this.#closed = true;
    clearTimeout(this.#timer);
  }

  async #read(): Promise<void> {
    if (Date.now() - this.#settingsReadAt >= SETTINGS_REFRESH_MS) {
      this.#settings = await getJson(this.#address, '/settings', true);
      this.#settingsReadAt = Date.now();
    }
    const status = await getJson(this.#address, '/status', true);
    if (!this.#closed) this.#events.snapshot(gen1Snapshot(this.#type, this.#settings, status));
  }

  #schedule(delayMs: number): void {
    clearTimeout(this.#timer);
    if (!this.#closed) this.#timer = setTimeout(() => void this.#poll(), delayMs);
  }

  async #poll(): Promise<void> {
    this.#polling = true;
    this.#pollAgain = false;
    try {
      await this.#read();
      this.#misses = 0;
    } catch (error) {
      if (this.#closed) return;
      if (++this.#misses >= 2) {
        this.close();
        this.#events.lost(`The Shelly stopped answering (${messageOf(error)})`);
        return;
      }
      this.#events.debug(`A poll failed, trying again: ${messageOf(error)}`);
    } finally {
      this.#polling = false;
    }
    this.#schedule(this.#pollAgain ? 0 : this.#pollMs);
  }
}
