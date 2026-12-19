/**
 * When the standby and lock screens show.
 *
 * Standby opens when its `when` condition turns true (or is true on load), after `idle`, or on
 * request (rail button, `standby` action); it closes when someone goes to a page.
 *
 * The lock has two sources. A **manual** lock (rail button, `lock` action, `idle`) is kept in
 * the browser, so reloading the tablet doesn't unlock it. A **remote** lock follows `when`,
 * e.g. an entity the booth switches; the PIN overrides it until `when` turns false again.
 *
 * Nothing here stops commands at the server: a lock screen keeps people's hands off the
 * controls, it is not a security boundary.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue';
import {
  durationMs,
  evaluateBoolean,
  type ResolvedDashboard,
  type WidgetScope,
} from '@enlighten/core/dashboard';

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

  const storageKey = computed(() =>
    dashboard.value ? `enlighten.lock.${dashboard.value.id}` : undefined,
  );
  const manualAt = ref<number | null>(null);
  watch(
    storageKey,
    (key) => {
      const saved = key ? Number(localStorage.getItem(key)) : 0;
      manualAt.value = saved > 0 ? saved : null;
    },
    { immediate: true },
  );
  function saveManual(at: number | null) {
    manualAt.value = at;
    if (!storageKey.value) return;
    if (at === null) localStorage.removeItem(storageKey.value);
    else localStorage.setItem(storageKey.value, String(at));
  }

  const lockWhen = computed(() => {
    const when = dashboard.value?.lock?.when;
    return when !== undefined && evaluateBoolean(when, scope) === true;
  });
  /** When `when` turned true, as this panel saw it. */
  const remoteSince = ref<number | null>(null);
  /** The PIN was entered while `when` was true. */
  const overridden = ref(false);
  watch(
    lockWhen,
    (on) => {
      remoteSince.value = on ? Date.now() : null;
      if (!on) overridden.value = false;
    },
    { immediate: true },
  );

  const lockConfig = computed(() => dashboard.value?.lock);
  /** A PIN can unlock, so a manual lock is safe to offer. */
  const canLock = computed(() => (lockConfig.value?.pin_length ?? 0) > 0);
  const locked = computed(
    () =>
      lockConfig.value !== undefined &&
      ((manualAt.value !== null && canLock.value) || (lockWhen.value && !overridden.value)),
  );
  const lockedAt = computed(() => manualAt.value ?? remoteSince.value ?? Date.now());

  function lock() {
    if (canLock.value && manualAt.value === null) saveManual(Date.now());
  }
  /** The PIN was right. */
  function unlocked() {
    saveManual(null);
    if (lockWhen.value) overridden.value = true;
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
    canLock,
    lock,
    unlocked,
  };
}
