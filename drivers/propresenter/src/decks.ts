/**
 * Live lists as `sequence` entities:
 *
 * - `slides`: the slides of the presentation on screen, in the order of the arrangement in
 *   effect, with group names and colours, text and thumbnails.
 * - `announcement`: the same for the announcement layer.
 * - `playlist`: the items of the active presentation playlist (the focused one when nothing
 *   has been triggered from a playlist), with headers.
 *
 * See content.ts for how arrangements decide the order and the index spaces.
 */
import { DriverError, type LocalCommand, type LocalEntityDefinition } from '@enlighten/core';
import type { Part, PartContext } from './api.ts';
import {
  arrangementInEffect,
  contentVersion,
  orderedSlides,
  parseActivePlaylists,
  parseAnnouncementIndex,
  parsePlaylist,
  parsePlaylistPointer,
  parsePresentation,
  parsePresentationIndex,
  slideLabel,
  type ActiveEntry,
  type ActivePlaylists,
  type OrderedSlide,
  type Playlist,
  type Presentation,
} from './content.ts';
import type { ItemId } from './protocol.ts';

type Layer = 'presentation' | 'announcements';

/** The live presentation on one layer and where it is. */
class Deck {
  readonly key: string;
  readonly #layer: Layer;
  readonly #ctx: PartContext;
  #presentation: Presentation | undefined;
  #active: ActiveEntry = {};
  #slides: OrderedSlide[] = [];
  /** The slide ProPresenter reports as live, counted in the arrangement in effect. */
  #index: number | undefined;
  /** The presentation ProPresenter reports as live; may be ahead of `#presentation`. */
  #liveUuid: string | undefined;
  #liveName = '';
  #loading: Promise<void> | undefined;
  #reloadAgain = false;
  #generation = 0;

  constructor(key: string, layer: Layer, ctx: PartContext) {
    this.key = key;
    this.#layer = layer;
    this.#ctx = ctx;
  }

  get presentation() {
    return this.#presentation;
  }

  /** Slides in the arrangement in effect, for the `presentation` status entity. */
  get count(): number | undefined {
    return this.#presentation ? this.#slides.length : undefined;
  }

  /** ProPresenter reported the live slide (`presentation/slide_index` or the announcement's). */
  setIndex(live: { index: number; presentation: ItemId } | undefined) {
    this.#index = live?.index;
    this.#liveName = live?.presentation.name ?? '';
    const uuid = live?.presentation.uuid;
    if (uuid !== this.#liveUuid) {
      this.#liveUuid = uuid;
      void this.reload();
      return;
    }
    // An index past the end means our arrangement is out of date (changed while live).
    if (this.#index !== undefined && this.#index >= this.#slides.length && this.#presentation) {
      void this.reload();
    }
    this.publish();
  }

  /** The playlist on this layer changed; the arrangement may have too. */
  setActive(active: ActiveEntry) {
    const before = JSON.stringify(this.#active);
    this.#active = active;
    if (JSON.stringify(active) === before) return;
    this.#recompute();
    this.publish();
  }

  /**
   * Read the live presentation's slides again. ProPresenter can report a new presentation
   * before its playlist, so the active playlist is read again too.
   */
  reload(): Promise<void> {
    if (this.#loading) {
      this.#reloadAgain = true;
      return this.#loading;
    }
    const generation = this.#generation;
    this.#loading = (async () => {
      do {
        this.#reloadAgain = false;
        const uuid = this.#liveUuid;
        if (!uuid) {
          this.#presentation = undefined;
          continue;
        }
        const [detail, active] = await Promise.all([
          this.#ctx.api.tryGet(`/v1/presentation/${encodeURIComponent(uuid)}`),
          this.#ctx.api.tryGet('/v1/playlist/active'),
        ]);
        if (generation !== this.#generation) return;
        if (active !== undefined) this.#active = parseActivePlaylists(active)[this.#layer];
        this.#presentation = parsePresentation(detail);
      } while (this.#reloadAgain && generation === this.#generation);
      this.#recompute();
      this.publish();
    })().finally(() => (this.#loading = undefined));
    return this.#loading;
  }

  /** The playlist item this presentation was triggered from, if it still governs. */
  #governingItem(): { playlist: ItemId; item: ItemId } | undefined {
    const { playlist, item, playlistItem } = this.#active;
    if (!playlist || !item || !this.#presentation) return undefined;
    // Without playlist_item (some versions, PCO items) assume the item is this presentation.
    if (playlistItem && playlistItem.presentationUuid !== this.#presentation.id.uuid) {
      return undefined;
    }
    return { playlist, item };
  }

  #recompute() {
    const presentation = this.#presentation;
    this.#slides = presentation
      ? orderedSlides(presentation, arrangementInEffect(presentation, this.#active))
      : [];
  }

  /** Thumbnail paths count in the same space as the trigger used for them. */
  #image(index: number): string | undefined {
    const presentation = this.#presentation;
    if (!presentation) return undefined;
    const governing = this.#governingItem();
    const version = contentVersion([presentation.version, this.#active.playlistItem]);
    return governing
      ? `playlist/${governing.playlist.uuid}/${governing.item.index}/${index}/${version}`
      : `presentation/${presentation.id.uuid}/${index}/${version}`;
  }

  #itemId(index: number): string {
    return `${this.#presentation?.id.uuid ?? 'none'}:${index}`;
  }

  publish() {
    const presentation = this.#presentation;
    // Until the live presentation's slides are read, show none rather than the old ones.
    const current = presentation && presentation.id.uuid === this.#liveUuid;
    const index =
      current && this.#index !== undefined && this.#index < this.#slides.length
        ? this.#index
        : null;
    if (this.key === 'slides') {
      // "Amazing Grace · slide 3 of 12". ProPresenter's own total_cues can't be trusted.
      const of = current ? ` of ${this.#slides.length}` : '';
      this.#ctx.updateState('presentation', 'status', {
        value:
          this.#liveUuid && this.#index !== undefined
            ? `${this.#liveName} · slide ${this.#index + 1}${of}`
            : '',
        severity: 'ok',
      });
    }
    this.#ctx.updateState(this.key, 'sequence', {
      index,
      count: current ? this.#slides.length : 0,
      ...(current ? { title: presentation.id.name } : {}),
      items: current
        ? this.#slides.map((slide, i) => {
            const image = this.#image(i);
            return {
              id: this.#itemId(i),
              label: slideLabel(slide, i),
              ...(slide.group.name ? { group: slide.group.name } : {}),
              ...(slide.group.color ? { color: slide.group.color } : {}),
              ...(slide.text ? { text: slide.text.slice(0, 4000) } : {}),
              ...(image ? { image } : {}),
              ...(slide.enabled ? {} : { enabled: false }),
            };
          })
        : [],
    });
  }

  async go(index: number, id: string | undefined) {
    const presentation = this.#presentation;
    if (!presentation || presentation.id.uuid !== this.#liveUuid) {
      throw new DriverError('invalid_params', 'Nothing is on screen to go to');
    }
    if (index >= this.#slides.length || (id !== undefined && id !== this.#itemId(index))) {
      throw new DriverError('invalid_params', 'The slides changed; try again');
    }
    const governing = this.#governingItem();
    if (governing) {
      // Keeps the playlist (and its arrangement) in effect.
      return this.#ctx.api.send(
        'GET',
        `/v1/playlist/${encodeURIComponent(governing.playlist.uuid)}/${governing.item.index}/${index}/trigger`,
      );
    }
    return this.#ctx.api.send(
      'GET',
      this.#layer === 'presentation'
        ? `/v1/presentation/${encodeURIComponent(presentation.id.uuid)}/${index}/trigger`
        : `/v1/announcement/active/${index}/trigger`,
    );
  }

  step(direction: 'next' | 'previous') {
    // ProPresenter's own next/previous (its arrow keys) follow the playlist and arrangement;
    // presentation/active/next leaves the playlist (seen on ProPresenter 22).
    return this.#ctx.api.send(
      'GET',
      this.#layer === 'presentation'
        ? `/v1/trigger/${direction}`
        : `/v1/announcement/active/${direction}/trigger`,
    );
  }

  reset() {
    this.#generation++;
    this.#presentation = undefined;
    this.#active = {};
    this.#slides = [];
    this.#index = undefined;
    this.#liveUuid = undefined;
    this.#liveName = '';
    this.#loading = undefined;
    this.#reloadAgain = false;
  }
}

export interface DecksTimings {
  /** How often to ask for the announcement's slide while an announcement is showing. */
  announcementPollMs: number;
}

/** Slides, announcement and playlist sequences. */
export class Decks implements Part {
  readonly streams = ['presentation/slide_index', 'playlist/active', 'status/layers'] as const;
  readonly #ctx: PartContext;
  readonly #timings: DecksTimings;
  readonly slides: Deck;
  readonly #announcement: Deck;
  #active: ActivePlaylists = { presentation: {}, announcements: {} };
  #playlist: Playlist | undefined;
  /** The playlist the `playlist` entity shows: the active one, else the focused one. */
  #playlistPointer: ActiveEntry = {};
  #playlistLoading: Promise<void> | undefined;
  #announcementShowing = false;
  #poll: NodeJS.Timeout | undefined;
  #generation = 0;

  constructor(ctx: PartContext, timings: DecksTimings) {
    this.#ctx = ctx;
    this.#timings = timings;
    this.slides = new Deck('slides', 'presentation', ctx);
    this.#announcement = new Deck('announcement', 'announcements', ctx);
  }

  entities(): LocalEntityDefinition[] {
    const sequence = { sequence: { goTo: true } };
    return [
      { key: 'slides', name: 'Slides', capabilities: sequence },
      { key: 'playlist', name: 'Playlist', capabilities: sequence },
      { key: 'announcement', name: 'Announcement', capabilities: sequence },
    ];
  }

  async load() {
    const [active, index] = await Promise.all([
      this.#ctx.api.tryGet('/v1/playlist/active'),
      this.#ctx.api.tryGet('/v1/presentation/slide_index'),
    ]);
    this.#active = parseActivePlaylists(active);
    this.slides.setActive(this.#active.presentation);
    this.slides.setIndex(parsePresentationIndex(index));
    await Promise.all([this.slides.reload(), this.#loadPlaylist(), this.#pollAnnouncement()]);
  }

  async refresh() {
    // Playlists can be edited without any stream saying so.
    await this.#loadPlaylist();
  }

  publish() {
    this.slides.publish();
    this.#announcement.publish();
    this.#publishPlaylist();
  }

  apply(url: string, data: unknown): boolean {
    switch (url) {
      case 'presentation/slide_index':
        this.slides.setIndex(parsePresentationIndex(data));
        return false; // index.ts also shows it on the `presentation` status entity
      case 'playlist/active': {
        this.#active = parseActivePlaylists(data);
        this.slides.setActive(this.#active.presentation);
        this.#announcement.setActive(this.#active.announcements);
        void this.#loadPlaylist();
        return true;
      }
      case 'status/layers': {
        // Announcements have no slide-index stream: poll while one is showing.
        const showing =
          typeof data === 'object' &&
          data !== null &&
          (data as { announcements?: unknown }).announcements === true;
        if (showing !== this.#announcementShowing) {
          this.#announcementShowing = showing;
          void this.#pollAnnouncement();
        }
        return false; // index.ts reads the slide layer from it too
      }
    }
    return false;
  }

  async #pollAnnouncement() {
    clearTimeout(this.#poll);
    const generation = this.#generation;
    const index = await this.#ctx.api.tryGet('/v1/announcement/slide_index');
    if (generation !== this.#generation) return;
    this.#announcement.setIndex(parseAnnouncementIndex(index));
    if (this.#announcementShowing) {
      this.#poll = setTimeout(
        () => void this.#pollAnnouncement(),
        this.#timings.announcementPollMs,
      );
      this.#poll.unref();
    }
  }

  #loadPlaylist(): Promise<void> {
    this.#playlistLoading ??= (async () => {
      const generation = this.#generation;
      let pointer: ActiveEntry = this.#active.presentation;
      if (!pointer.playlist) {
        pointer = parsePlaylistPointer(await this.#ctx.api.tryGet('/v1/playlist/focused'));
        // The focused playlist isn't live: nothing in it is on screen.
        pointer = pointer.playlist ? { playlist: pointer.playlist } : {};
      }
      const detail = pointer.playlist
        ? await this.#ctx.api.tryGet(`/v1/playlist/${encodeURIComponent(pointer.playlist.uuid)}`)
        : undefined;
      if (generation !== this.#generation) return;
      this.#playlistPointer = pointer;
      this.#playlist = parsePlaylist(detail);
      this.#publishPlaylist();
    })().finally(() => (this.#playlistLoading = undefined));
    return this.#playlistLoading;
  }

  #publishPlaylist() {
    const playlist = this.#playlist;
    const live = this.#playlistPointer.item;
    let group: { name: string; color?: string } | undefined;
    const items = (playlist?.items ?? []).map((item) => {
      if (item.type === 'header') {
        group = { name: item.id.name, ...(item.color ? { color: item.color } : {}) };
        return {
          id: item.id.uuid,
          label: item.id.name,
          header: true,
          ...(item.color ? { color: item.color } : {}),
        };
      }
      return {
        id: item.id.uuid,
        label: item.id.name,
        ...(group ? { group: group.name } : {}),
        ...(group?.color ? { color: group.color } : {}),
        ...(item.arrangementName ? { text: item.arrangementName } : {}),
        ...(item.hidden || item.type === 'placeholder' ? { enabled: false } : {}),
      };
    });
    const index = live ? items.findIndex((item) => item.id === live.uuid) : -1;
    this.#ctx.updateState('playlist', 'sequence', {
      index: index >= 0 ? index : null,
      count: items.length,
      ...(playlist ? { title: playlist.id.name } : {}),
      items,
    });
  }

  command(command: LocalCommand): Promise<void> | undefined {
    if (command.capability !== 'sequence') return undefined;
    if (command.entity === 'slides' || command.entity === 'announcement') {
      const deck = command.entity === 'slides' ? this.slides : this.#announcement;
      if (command.action === 'go') return deck.go(command.params.index, command.params.id);
      return deck.step(command.action);
    }
    if (command.entity === 'playlist') return this.#playlistCommand(command);
    return undefined;
  }

  async #playlistCommand(command: Extract<LocalCommand, { capability: 'sequence' }>) {
    const playlist = this.#playlist;
    if (!playlist) throw new DriverError('invalid_params', 'No playlist is open in ProPresenter');
    const id = encodeURIComponent(playlist.id.uuid);
    if (command.action === 'go') {
      const { index, id: itemId } = command.params;
      const item = playlist.items[index];
      if (!item || (itemId !== undefined && item.id.uuid !== itemId)) {
        throw new DriverError('invalid_params', 'The playlist changed; try again');
      }
      if (item.type === 'header') throw new DriverError('invalid_params', 'That is a header');
      return this.#ctx.api.send('GET', `/v1/playlist/${id}/${index}/trigger`);
    }
    return this.#ctx.api.send('GET', `/v1/playlist/${id}/${command.action}/trigger`);
  }

  reset() {
    this.#generation++;
    clearTimeout(this.#poll);
    this.slides.reset();
    this.#announcement.reset();
    this.#active = { presentation: {}, announcements: {} };
    this.#playlist = undefined;
    this.#playlistPointer = {};
    this.#playlistLoading = undefined;
    this.#announcementShowing = false;
  }
}
