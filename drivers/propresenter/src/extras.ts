/**
 * Messages, props, the stage message, stage screen layouts and capture.
 *
 * - `message-<uuid>`: a `message` per audience message; showing one fills in its text tokens.
 * - `prop-<uuid>`: a `switch` per prop (on = showing).
 * - `stage-message`: `text`; an empty value hides it.
 * - `stage-screen-<uuid>`: `source-select` over the stage layouts.
 * - `capture`: `switch` (recording) and `status` (state and running time).
 *
 * Props have no stream: they are re-read when the props layer changes, after a prop command
 * and every minute.
 */
import { DriverError, type LocalCommand, type LocalEntityDefinition } from '@enlighten/core';
import type { Part, PartContext } from './api.ts';
import {
  messageTriggerBody,
  parseCaptureStatus,
  parseIdentifiers,
  parseLayoutMap,
  parseMessages,
  parseProps,
  type CaptureStatus,
  type Message,
  type Prop,
} from './content.ts';
import { keySegment, type ItemId } from './protocol.ts';

const messageKey = (uuid: string) => `message-${keySegment(uuid)}`;
const propKey = (uuid: string) => `prop-${keySegment(uuid)}`;
const stageScreenKey = (uuid: string) => `stage-screen-${keySegment(uuid)}`;
const named = (item: ItemId, fallback: string) =>
  item.name.trim() || `${fallback} ${item.index + 1}`;

export class Extras implements Part {
  readonly streams = [
    'messages',
    'stage/message',
    'stage/screens',
    'stage/layouts',
    'stage/layout_map',
    'capture/status',
  ] as const;
  readonly #ctx: PartContext;
  #messages: Message[] = [];
  #props: Prop[] = [];
  #stageScreens: ItemId[] = [];
  #stageLayouts: ItemId[] = [];
  #layoutMap = new Map<string, string>();
  #stageMessage = '';
  #capture: CaptureStatus | undefined;
  #propsLayer: boolean | undefined;
  #generation = 0;

  constructor(ctx: PartContext) {
    this.#ctx = ctx;
  }

  entities(): LocalEntityDefinition[] {
    return [
      ...this.#messages.map((m) => ({
        key: messageKey(m.id.uuid),
        name: named(m.id, 'Message'),
        capabilities: { message: {} },
      })),
      ...this.#props.map((p) => ({
        key: propKey(p.id.uuid),
        name: named(p.id, 'Prop'),
        capabilities: { switch: {} },
      })),
      { key: 'stage-message', name: 'Stage message', capabilities: { text: { maxLength: 1000 } } },
      ...this.#stageScreens.map((s) => ({
        key: stageScreenKey(s.uuid),
        name: `${named(s, 'Stage screen')} layout`,
        capabilities: { 'source-select': {} },
      })),
      { key: 'capture', name: 'Capture', capabilities: { switch: {}, status: {} } },
    ];
  }

  async load() {
    const get = (path: string) => this.#ctx.api.tryGet(path);
    const [messages, props, screens, layouts, map, stage, capture] = await Promise.all([
      get('/v1/messages'),
      get('/v1/props'),
      get('/v1/stage/screens'),
      get('/v1/stage/layouts'),
      get('/v1/stage/layout_map'),
      get('/v1/stage/message'),
      get('/v1/capture/status'),
    ]);
    this.#messages = parseMessages(messages);
    this.#props = parseProps(props);
    this.#stageScreens = parseIdentifiers(screens);
    this.#stageLayouts = parseIdentifiers(layouts);
    this.#layoutMap = parseLayoutMap(map);
    this.#stageMessage = typeof stage === 'string' ? stage : '';
    this.#capture = parseCaptureStatus(capture);
  }

  async refresh() {
    await this.#loadProps();
  }

  async #loadProps() {
    const generation = this.#generation;
    const props = await this.#ctx.api.tryGet('/v1/props');
    if (props === undefined || generation !== this.#generation) return;
    const before = this.#props.map((p) => `${p.id.uuid}:${p.id.name}`).join();
    this.#props = parseProps(props);
    if (this.#props.map((p) => `${p.id.uuid}:${p.id.name}`).join() !== before) {
      this.#ctx.entitiesChanged();
    }
    this.#publishProps();
  }

  publish() {
    this.#publishMessages();
    this.#publishProps();
    this.#publishStageMessage();
    this.#publishStageScreens();
    this.#publishCapture();
  }

  #publishMessages() {
    for (const message of this.#messages) {
      this.#ctx.updateState(messageKey(message.id.uuid), 'message', {
        visible: message.active,
        text: message.text,
        fields: message.tokens
          .filter((t) => t.kind === 'text')
          .map((t) => ({ name: t.name, value: t.text })),
      });
    }
  }

  #publishProps() {
    for (const prop of this.#props) {
      this.#ctx.updateState(propKey(prop.id.uuid), 'switch', { on: prop.active });
    }
  }

  #publishStageMessage() {
    this.#ctx.updateState('stage-message', 'text', { value: this.#stageMessage });
  }

  #publishStageScreens() {
    const options = this.#stageLayouts.map((l) => ({ id: l.uuid, label: named(l, 'Layout') }));
    for (const screen of this.#stageScreens) {
      this.#ctx.updateState(stageScreenKey(screen.uuid), 'source-select', {
        selected: this.#layoutMap.get(screen.uuid) ?? null,
        options,
      });
    }
  }

  #publishCapture() {
    const capture = this.#capture;
    this.#ctx.updateState('capture', 'switch', { on: capture?.state === 'active' });
    const words = {
      active: `Recording${capture?.time ? ` ${capture.time}` : ''}`,
      inactive: 'Not recording',
      caution: 'Recording, with a warning',
      error: 'Capture error',
    };
    this.#ctx.updateState('capture', 'status', {
      value: capture
        ? [words[capture.state], capture.description].filter(Boolean).join(': ')
        : 'Unknown',
      severity:
        capture?.state === 'error' ? 'error' : capture?.state === 'caution' ? 'warning' : 'ok',
    });
  }

  apply(url: string, data: unknown): boolean {
    switch (url) {
      case 'messages': {
        const before = this.#messages.map((m) => `${m.id.uuid}:${m.id.name}`).join();
        this.#messages = parseMessages(data);
        if (this.#messages.map((m) => `${m.id.uuid}:${m.id.name}`).join() !== before) {
          this.#ctx.entitiesChanged();
        }
        this.#publishMessages();
        return true;
      }
      case 'stage/message':
        this.#stageMessage = typeof data === 'string' ? data : '';
        this.#publishStageMessage();
        return true;
      case 'stage/screens':
      case 'stage/layouts': {
        const list = parseIdentifiers(data);
        const before = JSON.stringify([this.#stageScreens, this.#stageLayouts]);
        if (url === 'stage/screens') this.#stageScreens = list;
        else this.#stageLayouts = list;
        if (
          url === 'stage/screens' &&
          JSON.stringify([this.#stageScreens, this.#stageLayouts]) !== before
        ) {
          this.#ctx.entitiesChanged();
        }
        this.#publishStageScreens();
        return true;
      }
      case 'stage/layout_map':
        this.#layoutMap = parseLayoutMap(data);
        this.#publishStageScreens();
        return true;
      case 'capture/status':
        this.#capture = parseCaptureStatus(data);
        this.#publishCapture();
        return true;
      case 'status/layers': {
        const props =
          typeof data === 'object' && data !== null
            ? (data as { props?: unknown }).props
            : undefined;
        if (typeof props === 'boolean' && props !== this.#propsLayer) {
          this.#propsLayer = props;
          void this.#loadProps();
        }
        return false; // others read this stream too
      }
    }
    return false;
  }

  command(command: LocalCommand): Promise<void> | undefined {
    const id = (uuid: string) => encodeURIComponent(uuid);
    const { entity } = command;

    const message = this.#messages.find((m) => messageKey(m.id.uuid) === entity);
    if (message && command.capability === 'message') {
      if (command.action === 'hide')
        return this.#ctx.api.send('GET', `/v1/message/${id(message.id.uuid)}/clear`);
      const values = command.params.fields ?? {};
      const known = new Set(message.tokens.filter((t) => t.kind === 'text').map((t) => t.name));
      const unknown = Object.keys(values).filter((name) => !known.has(name));
      if (unknown.length > 0) {
        throw new DriverError('invalid_params', `This message has no field ${unknown.join(', ')}`);
      }
      return this.#ctx.api.send(
        'POST',
        `/v1/message/${id(message.id.uuid)}/trigger`,
        messageTriggerBody(message, values),
      );
    }

    const prop = this.#props.find((p) => propKey(p.id.uuid) === entity);
    if (prop && command.capability === 'switch') {
      const on = command.action === 'toggle' ? !prop.active : command.params.on;
      return this.#ctx.api
        .send('GET', `/v1/prop/${id(prop.id.uuid)}/${on ? 'trigger' : 'clear'}`)
        .then(() => this.#loadProps());
    }

    if (entity === 'stage-message' && command.capability === 'text') {
      const text = command.params.value;
      return text.trim() === ''
        ? this.#ctx.api.send('DELETE', '/v1/stage/message')
        : this.#ctx.api.send('PUT', '/v1/stage/message', text);
    }

    const screen = this.#stageScreens.find((s) => stageScreenKey(s.uuid) === entity);
    if (screen && command.capability === 'source-select') {
      const layout = this.#stageLayouts.find((l) => l.uuid === command.params.option);
      if (!layout) throw new DriverError('invalid_params', 'ProPresenter has no such stage layout');
      return this.#ctx.api.send(
        'GET',
        `/v1/stage/screen/${id(screen.uuid)}/layout/${id(layout.uuid)}`,
      );
    }

    if (entity === 'capture' && command.capability === 'switch') {
      const on =
        command.action === 'toggle' ? this.#capture?.state !== 'active' : command.params.on;
      return this.#ctx.api.send('GET', `/v1/capture/${on ? 'start' : 'stop'}`);
    }
    return undefined;
  }

  reset() {
    this.#generation++;
    this.#messages = [];
    this.#props = [];
    this.#stageScreens = [];
    this.#stageLayouts = [];
    this.#layoutMap = new Map();
    this.#stageMessage = '';
    this.#capture = undefined;
    this.#propsLayer = undefined;
  }
}
