/**
 * The ATEM's audio mixer. Older and larger models have the "classic" mixer, newer ones Fairlight;
 * a switcher has one or the other, and both become the same entities:
 *
 * - `audio-<n>`: level and mute of the audio source with ATEM id n (`audio-<n>-1`, `audio-<n>-2`
 *   when Fairlight splits an input into two mono sources)
 * - `audio-master`: level only, as an ATEM's master has no mute
 *
 * An ATEM source isn't muted as such: it is off, on, or "audio follow video" (heard only while its
 * input is on program). Off is reported as muted; unmuting goes back to whichever of the other two
 * it had, or to on if that isn't known.
 */
import type { AtemState } from 'atem-connection';
import type { LocalCommand } from '@enlighten/core';
import { unsupported, type Control } from './controls.ts';
import type { AtemLike } from './index.ts';

// `atem-connection` is loaded only when connecting, so its enums are repeated here.
const CLASSIC = { off: 0, on: 1 };
const FAIRLIGHT = { off: 1, on: 2 };
const FROM_VIDEO = 0;
const FROM_MEDIA_PLAYER = 1;
const PORTS: Record<number, string> = {
  32: 'XLR',
  64: 'AES/EBU',
  128: 'RCA',
  512: 'TS jack',
  1024: 'MADI',
  2048: 'TRS jack',
  4096: 'RJ45',
};

const FLOOR_DB = -60;
const CLASSIC_MAX_DB = 6;
const FAIRLIGHT_MAX_DB = 10;
/** Fairlight's faders are in hundredths of a dB, down to -100 dB for silence. */
const FAIRLIGHT_SILENT = -10_000;

/** Fader position for a gain: even steps in dB from -60 to the top, with the bottom silent. */
export function dbToPosition(db: number, maxDb: number): number {
  return Math.min(1, Math.max(0, (db - FLOOR_DB) / (maxDb - FLOOR_DB)));
}

export function positionToDb(position: number, maxDb: number): number {
  return position <= 0 ? -Infinity : FLOOR_DB + position * (maxDb - FLOOR_DB);
}

const levelState = (db: number, maxDb: number) => ({
  value: dbToPosition(db, maxDb),
  ...(Number.isFinite(db) ? { db } : {}),
});

/** Each source's mix option before it was switched off, by entity key. */
export type OpenOptions = Map<string, number>;

interface Source {
  key: string;
  name: string;
  db: number;
  maxDb: number;
  /** Absent for the master. */
  mix?: { option: number; off: number; on: number; set: (option: number) => Promise<void> };
  setDb: (db: number) => Promise<void>;
}

function control(source: Source, open: OpenOptions): Control {
  const { key, name, db, maxDb, mix, setDb } = source;
  const muted = mix?.option === mix?.off;
  if (mix && !muted) open.set(key, mix.option);
  return {
    definition: {
      key,
      name,
      capabilities: { level: { hasDb: true }, ...(mix ? { mute: {} } : {}) },
    },
    state: { level: levelState(db, maxDb), ...(mix ? { mute: { muted } } : {}) },
    async handle(command: LocalCommand) {
      if (command.capability === 'level') {
        await setDb(positionToDb(command.params.value, maxDb));
      } else if (command.capability === 'mute' && mix) {
        const mute = command.action === 'toggle' ? !muted : command.params.muted;
        // Already unmuted: leave it, so "audio follow video" isn't changed to on.
        if (!mute && !muted) return;
        await mix.set(mute ? mix.off : (open.get(key) ?? mix.on));
      } else {
        throw unsupported(command);
      }
    },
  };
}

/** Audio ids have their own numbering: 2001 is media player 1 here, but colour 1 as a video input. */
function sourceName(state: AtemState, id: number, type: number, port: number): string {
  if (type === FROM_VIDEO) {
    const input = state.inputs[id];
    return `${input?.longName || input?.shortName || `Input ${id}`} audio`;
  }
  if (type === FROM_MEDIA_PLAYER) return `Media player ${id - 2000} audio`;
  return PORTS[port] ? `${PORTS[port]} audio` : `Audio ${id}`;
}

/** Number the names that occur more than once, such as two microphone jacks. */
function numberRepeats(sources: Source[]): void {
  const byName = Map.groupBy(sources, (source) => source.name);
  for (const [name, same] of byName) {
    if (same.length > 1) same.forEach((source, i) => (source.name = `${name} ${i + 1}`));
  }
}

const byId = <T>(record: Record<number, T | undefined>): [number, T][] =>
  Object.entries(record)
    .filter((entry): entry is [string, T] => entry[1] !== undefined)
    .map(([id, value]): [number, T] => [Number(id), value])
    .sort(([a], [b]) => a - b);

function classicSources(atem: AtemLike, state: AtemState): Source[] {
  const { channels = {}, master } = state.audio ?? {};
  const sources = byId(channels).map(([id, channel]): Source => ({
    key: `audio-${id}`,
    name: sourceName(state, id, channel.sourceType, channel.portType),
    db: channel.gain,
    maxDb: CLASSIC_MAX_DB,
    setDb: (gain) => atem.setClassicAudioMixerInputProps(id, { gain }),
    mix: {
      ...CLASSIC,
      option: channel.mixOption,
      set: (mixOption) => atem.setClassicAudioMixerInputProps(id, { mixOption }),
    },
  }));
  numberRepeats(sources);
  if (master) {
    sources.push({
      key: 'audio-master',
      name: 'Audio master',
      db: master.gain,
      maxDb: CLASSIC_MAX_DB,
      setDb: (gain) => atem.setClassicAudioMixerMasterProps({ gain }),
    });
  }
  return sources;
}

const fromFairlight = (gain: number) => (gain <= FAIRLIGHT_SILENT ? -Infinity : gain / 100);
const toFairlight = (db: number) => (Number.isFinite(db) ? Math.round(db * 100) : FAIRLIGHT_SILENT);

function fairlightSources(atem: AtemLike, state: AtemState): Source[] {
  const { inputs = {}, master } = state.fairlight ?? {};
  const sources: Source[] = [];
  for (const [id, input] of byId(inputs)) {
    // Source ids are 64-bit numbers as text: -65280 for stereo, -256 and -255 for two monos.
    const parts = Object.entries(input.sources)
      .flatMap(([source, value]) =>
        value?.properties ? [{ source, properties: value.properties }] : [],
      )
      .sort((a, b) => Number(a.source) - Number(b.source));
    const name = sourceName(
      state,
      id,
      input.properties?.inputType ?? FROM_VIDEO,
      input.properties?.externalPortType ?? 0,
    );
    parts.forEach(({ source, properties }, i) => {
      const split = parts.length > 1;
      const supported = properties.supportedMixOptions as number[];
      sources.push({
        key: split ? `audio-${id}-${i + 1}` : `audio-${id}`,
        name: split ? `${name} ch ${i + 1}` : name,
        db: fromFairlight(properties.faderGain),
        maxDb: FAIRLIGHT_MAX_DB,
        setDb: (db) =>
          atem.setFairlightAudioMixerSourceProps(id, source, { faderGain: toFairlight(db) }),
        mix: {
          off: FAIRLIGHT.off,
          on: supported.includes(FAIRLIGHT.on)
            ? FAIRLIGHT.on
            : (supported.find((option) => option !== FAIRLIGHT.off) ?? FAIRLIGHT.on),
          option: properties.mixOption,
          set: (mixOption) => atem.setFairlightAudioMixerSourceProps(id, source, { mixOption }),
        },
      });
    });
  }
  numberRepeats(sources);
  if (master?.properties) {
    sources.push({
      key: 'audio-master',
      name: 'Audio master',
      db: fromFairlight(master.properties.faderGain),
      maxDb: FAIRLIGHT_MAX_DB,
      setDb: (db) => atem.setFairlightAudioMixerMasterProps({ faderGain: toFairlight(db) }),
    });
  }
  return sources;
}

export function audioControls(atem: AtemLike, state: AtemState, open: OpenOptions): Control[] {
  const sources = state.fairlight ? fairlightSources(atem, state) : classicSources(atem, state);
  return sources.map((source) => control(source, open));
}
