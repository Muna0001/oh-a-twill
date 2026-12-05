/** Shared by `pwa.web.ts`, `pwa.native.ts` and the notice: update timing rules and the hook's shape. */

/** localStorage key holding the service worker version the page last ran under. */
export const SW_VERSION_KEY = 'oh-a-twill:sw-version';

/** How long the "Updated" notice stays before it hides itself. */
export const UPDATE_NOTICE_MS = 8000;

/**
 * True when the app now runs a different build from the one it last ran. The first run
 * (nothing stored) and an unknown current version never show the notice.
 */
export function updateNoticeDue(stored: string | null, current: string | null): boolean {
  return !!stored && !!current && stored !== current;
}

/** Check for a new version at most this often when the app comes back to the foreground. */
export const UPDATE_CHECK_MS = 60_000;

/** sessionStorage key: when the page last reloaded itself to switch versions (loop guard). */
export const SW_RELOAD_KEY = 'oh-a-twill:sw-reload';

/** A self-reload within this long of the previous one is skipped, so a fault cannot loop. */
export const RELOAD_GUARD_MS = 10_000;

/** True when an update check is due: never checked, or the last one is older than `UPDATE_CHECK_MS`. */
export function updateCheckDue(last: number | null, now: number): boolean {
  return last == null || now - last >= UPDATE_CHECK_MS;
}

/** True when the page may reload itself to switch versions (no self-reload just before). */
export function reloadAllowed(lastReload: number | null, now: number): boolean {
  return lastReload == null || !(now - lastReload >= 0 && now - lastReload < RELOAD_GUARD_MS);
}

export type AppUpdate = {
  /** The app was updated since it last ran; show the "Updated" notice. */
  updated: boolean;
  dismiss: () => void;
  /** A new version finished installing while the app was in use; offer to reload. */
  ready: boolean;
  /** Switch to the new version now: it takes over and the page reloads once. */
  reload: () => void;
  /** Hide the "ready" banner; the new version then takes over at the next launch. */
  dismissReady: () => void;
};
