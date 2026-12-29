/** Logic shared by several widgets. */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import type { CapabilityType, ClockState, PowerStateValue } from '@enlighten/core';
import { serverNow } from '../../lib/live.ts';
import type { SlotHandle } from '../runtime.ts';

/** The on/off state of a mute, power or switch capability, with a command to change it. */
export function useToggle(
  slot: SlotHandle,
  preferred: CapabilityType[] = ['mute', 'power', 'switch'],
) {
  const capability = computed(() => preferred.find((c) => slot.has(c)));

  const confirmedOn = computed(() => {
    switch (capability.value) {
      case 'mute':
        return slot.state<{ muted: boolean }>('mute')?.muted ?? false;
      case 'switch':
        return slot.state<{ on: boolean }>('switch')?.on ?? false;
      case 'power': {
        const state = slot.state<{ state: PowerStateValue }>('power')?.state;
        return state === 'on' || state === 'turning-on';
      }
      default:
        return false;
    }
  });

  const pending = computed(() =>
    capability.value === undefined ? undefined : slot.pending(capability.value),
  );
  /** Shows the requested state while waiting for the device. */
  const on = computed(() =>
    typeof pending.value === 'boolean' ? pending.value : confirmedOn.value,
  );
  /** Power passing through turning-on / turning-off. */
  const transitioning = computed(() => {
    const state = slot.state<{ state: PowerStateValue }>('power')?.state;
    return capability.value === 'power' && (state === 'turning-on' || state === 'turning-off');
  });

  function set(next: boolean) {
    // Explicit values rather than "toggle", so a double tap can't undo itself.
    switch (capability.value) {
      case 'mute':
        slot.send(
          'mute',
          'set',
          { muted: next },
          {
            target: next,
            confirmedBy: (s) => (s as { muted: boolean }).muted === next,
          },
        );
        return;
      case 'switch':
        slot.send(
          'switch',
          'set',
          { on: next },
          {
            target: next,
            confirmedBy: (s) => (s as { on: boolean }).on === next,
          },
        );
        return;
      case 'power':
        slot.send(
          'power',
          'set',
          { state: next ? 'on' : 'off' },
          {
            target: next,
            // Any movement toward the target confirms; the transition is shown as it happens.
            confirmedBy: (s) => {
              const state = (s as { state: PowerStateValue }).state;
              return next
                ? state === 'on' || state === 'turning-on'
                : state === 'off' || state === 'standby' || state === 'turning-off';
            },
          },
        );
        return;
    }
  }

  return { capability, on, pending, transitioning, toggle: () => set(!on.value), set };
}

/** dLive fader law: position = lv / 127, 0 dB at lv 107, +10 dB at the top. */
export function dliveDbToPosition(db: number): number {
  if (db === -Infinity) return 0;
  const lv = db >= -45 ? db * 2 + 107 : ((db + 54) * 127) / 64;
  return Math.max(0, Math.min(1, lv / 127));
}

export function dlivePositionToDb(position: number): number {
  const lv = Math.round(position * 127);
  if (lv <= 0) return -Infinity;
  return lv >= 17 ? (lv - 107) / 2 : (lv * 64) / 127 - 54;
}

/**
 * A level's dB, if it has one. A driver leaves `db` out when the fader is fully down (−∞ can't be
 * sent), so on a dLive scale it then comes from the position; otherwise it would read as 0 dB.
 */
export function levelDb(
  state: { value: number; db?: number } | undefined,
  dliveScale: boolean,
): number | undefined {
  if (!state) return undefined;
  return state.db ?? (dliveScale ? dlivePositionToDb(state.value) : undefined);
}

export const DLIVE_TICKS = [10, 5, 0, -5, -10, -20, -30, -40];

/** Server time, updated every animation frame while the component is mounted. */
export function useNow() {
  const now = ref(serverNow());
  let frame = 0;
  const tick = () => {
    now.value = serverNow();
    frame = requestAnimationFrame(tick);
  };
  onMounted(() => (frame = requestAnimationFrame(tick)));
  onBeforeUnmount(() => cancelAnimationFrame(frame));
  return now;
}

/**
 * For a clock whose value is now `value`: how far through it is (0–1, when its length is known)
 * and how long is left (when it ends).
 */
export function clockSpan(
  state: Pick<ClockState, 'kind' | 'durationMs'>,
  value: number,
): { progress?: number; leftMs?: number } {
  const { kind, durationMs } = state;
  if (kind === 'time-of-day' || kind === 'timecode') return {};
  const length = durationMs !== undefined && durationMs > 0 ? durationMs : undefined;
  const leftMs = kind === 'countdown' ? value : length === undefined ? undefined : length - value;
  if (leftMs === undefined) return {};
  if (length === undefined) return { leftMs };
  return { leftMs, progress: Math.max(0, Math.min(1, 1 - leftMs / length)) };
}

/** `m:ss` or `h:mm:ss`. Countdowns round up, as a stage timer does. */
export function formatClock(
  ms: number,
  roundUp = false,
  format: 'auto' | 'mm:ss' | 'h:mm:ss' = 'auto',
) {
  const abs = Math.abs(ms);
  const total = roundUp ? Math.ceil(abs / 1000) : Math.floor(abs / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (format === 'h:mm:ss' || (format === 'auto' && h > 0)) return `${h}:${pad(m)}:${pad(s)}`;
  return `${h * 60 + m}:${pad(s)}`;
}
