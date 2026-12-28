/**
 * When the standby and lock screens show.
 *
 * Standby opens when its `when` condition turns true (or is true on load), after `idle`, or on
 * request (rail button, `standby` action); it closes when someone goes to a page.
 *
 * The lock has two sources. The **panel's lock** is the server's (Admin › Panels): while the
 * panel is locked the server refuses its commands, except the emergency button's, and the PIN
 * opens it for a while. A **manual** lock (rail button, `lock` action, `idle`) is kept in the
 * browser, so reloading the tablet doesn't open it; it only covers the screen, and needs a
 * panel with a PIN.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue';
import {
  durationMs,
  evaluateBoolean,
  type ResolvedDashboard,
  type ResolvedLock,
  type WidgetScope,
} from '@enlighten/core/dashboard';
import { api } from '../lib/api.ts';
import { live, serverNow } from '../lib/live.ts';

/** The lock screen on a dashboard that doesn't configure one. */
const PLAIN_LOCK_SCREEN: ResolvedLock = {
  title: 'Controls are locked',
  message: 'The production team locked this panel at {time}. Ask someone in the booth for help.',
};

const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'wheel'] as const;
const IDLE_CHECK_MS = 5_000;

export function useScreens(dashboard: Ref<ResolvedDashboard | undefined>, scope: WidgetScope) {
  // ---------- Standby ----------

  const standbyOpen = ref(false);
  const standbyWhen = computed(() => {
    const when = dashboard.value?.standby?.when;
    return when === undefined ? undefined : (evaluateBoolean(when, scope) ?? false);
  });
  watch(
    standbyWhen,
    (now, before) => {
      if (now && !before) standbyOpen.value = true;
    },
    { immediate: true },
  );

  function openStandby() {
    if (dashboard.value?.standby) standbyOpen.value = true;
  }

  // ---------- Lock ----------

  // The panel's, so opening another dashboard on it doesn't get round it.
  const MANUAL_KEY = 'enlighten.locked-at';
  const manualAt = ref<number | null>(Number(localStorage.getItem(MANUAL_KEY)) || null);
  function saveManual(at: number | null) {
    manualAt.value = at;
    if (at === null) localStorage.removeItem(MANUAL_KEY);
    else localStorage.setItem(MANUAL_KEY, String(at));
  }

  const lockConfig = computed(() => dashboard.value?.lock);
  /** Only a PIN opens a manual lock, so without one there is none. */
  const canLock = computed(() => live.panelLock.pinLength !== undefined);
  const locked = computed(
    () => live.panelLock.locked || (manualAt.value !== null && canLock.value),
  );
  /** What the lock screen shows: the dashboard's own, or a plain one. */
  const lockScreen = computed(() => lockConfig.value ?? PLAIN_LOCK_SCREEN);
  const lockedAt = computed(() => {
    const { locked: now, since } = live.panelLock;
    // The server's time, moved onto this browser's clock.
    if (now && since !== undefined) return since - (serverNow() - Date.now());
    return manualAt.value ?? Date.now();
  });

  function lock() {
    if (!canLock.value || locked.value) return;
    // Opened with the PIN: what locks it still does, so the server can take over again.
    if (live.panelLock.openUntil !== undefined)
      void api.lockPanel().catch(() => saveManual(Date.now()));
    else saveManual(Date.now());
  }
  /** The PIN was right. */
  function unlocked() {
    saveManual(null);
    lastActivity = Date.now();
  }

  // ---------- Idle ----------

  let lastActivity = Date.now();
  const touched = () => (lastActivity = Date.now());
  let timer = 0;
  function checkIdle() {
    const idleFor = Date.now() - lastActivity;
    const standby = dashboard.value?.standby;
    const standbyIdle = durationMs(standby?.idle);
    if (
      standbyIdle !== undefined &&
      idleFor >= standbyIdle &&
      !standbyOpen.value &&
      standbyWhen.value !== false
    ) {
      standbyOpen.value = true;
    }
    const lockIdle = durationMs(lockConfig.value?.idle);
    if (lockIdle !== undefined && idleFor >= lockIdle && !locked.value) lock();
  }
  onMounted(() => {
    for (const event of ACTIVITY_EVENTS) {
      window.addEventListener(event, touched, { capture: true, passive: true });
    }
    timer = window.setInterval(checkIdle, IDLE_CHECK_MS);
  });
  onBeforeUnmount(() => {
    for (const event of ACTIVITY_EVENTS) window.removeEventListener(event, touched, true);
    window.clearInterval(timer);
  });

  return {
    standbyOpen,
    openStandby,
    closeStandby: () => (standbyOpen.value = false),
    locked,
    lockedAt,
    lockScreen,
    canLock,
    lock,
    unlocked,
  };
}
