/**
 * Web: register the service worker built by `scripts/export-web.mjs` (production exports only,
 * never under `expo start`) and keep the app on the latest version.
 *
 * - At launch: if a new version is already waiting, ask it to take over right away (nothing is
 *   in progress yet) and reload once when it does. iOS rarely closes tabs or home-screen apps,
 *   so waiting for "every client closed" could keep an old version forever.
 * - Check for a new version at launch and whenever the page becomes visible again (throttled),
 *   since home-screen apps on iOS resume without reloading.
 * - A version that finishes installing while the app is in use is not forced on the person:
 *   `ready` turns true and the banner offers Reload. Ignored, it takes over at the next launch.
 * - After a switch, the page asks the controlling worker for its version and compares it with
 *   the one it last ran under; a difference shows "Updated" once.
 * The stores are persisted, so a reload returns to the same screen, project and row.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  parseReloads,
  reloadAllowed,
  SW_RELOAD_KEY,
  SW_VERSION_KEY,
  updateCheckDue,
  updateNoticeDue,
  UPDATE_NOTICE_MS,
  type AppUpdate,
} from './appUpdate';

/** The export's base path ('' at the root, '/oh-a-twill' on GitHub Pages), inlined by Expo. */
const BASE_URL = (process.env.EXPO_BASE_URL ?? '').replace(/\/+$/, '');

/** How long to wait for a waiting worker to take over before reloading to ask again. */
const SKIP_WAITING_TIMEOUT_MS = 3000;

function readKey(storage: 'localStorage' | 'sessionStorage', key: string): string | null {
  try {
    return globalThis[storage]?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function writeKey(storage: 'localStorage' | 'sessionStorage', key: string, value: string) {
  try {
    globalThis[storage]?.setItem(key, value);
  } catch {
    // Storage blocked: the notice just will not show / the loop guard is per page load.
  }
}

/** Ask the worker that controls this page for its version. */
function askVersion(container: ServiceWorkerContainer): Promise<string | null> {
  const worker = container.controller;
  if (!worker || typeof MessageChannel === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve(null), 3000);
    channel.port1.onmessage = (event) => {
      clearTimeout(timer);
      resolve(typeof event.data === 'string' ? event.data : null);
    };
    worker.postMessage('version', [channel.port2]);
  });
}

/** Reload the page to run the new version; false when the loop guard says no. */
function reloadOnce(): boolean {
  const now = Date.now();
  const recent = parseReloads(readKey('sessionStorage', SW_RELOAD_KEY));
  if (!reloadAllowed(recent, now)) return false;
  writeKey('sessionStorage', SW_RELOAD_KEY, JSON.stringify([...recent, now]));
  globalThis.location?.reload();
  return true;
}

export function useAppUpdate(): AppUpdate {
  const [updated, setUpdated] = useState(false);
  const [ready, setReady] = useState(false);
  const regRef = useRef<ServiceWorkerRegistration | null>(null);
  /** Set once we asked a waiting worker to take over: the next controller change reloads. */
  const switching = useRef(false);

  const dismiss = useCallback(() => setUpdated(false), []);
  const dismissReady = useCallback(() => setReady(false), []);

  /** Ask the waiting worker to take over; the controllerchange handler then reloads. */
  const activateWaiting = useCallback((worker: ServiceWorker | null | undefined) => {
    if (!worker) return false;
    switching.current = true;
    worker.postMessage({ type: 'skip-waiting' });
    // Chromium occasionally never delivers that message to a waiting worker (seen in about
    // one run in ten of e2e/pwa.mjs); a fresh page load does get it through. So if nothing
    // happened after a moment, reload: the launch path then asks again.
    const before = navigator.serviceWorker?.controller ?? null;
    setTimeout(() => {
      if ((navigator.serviceWorker?.controller ?? null) === before) reloadOnce();
    }, SKIP_WAITING_TIMEOUT_MS);
    return true;
  }, []);

  const reload = useCallback(() => {
    setReady(false);
    if (!activateWaiting(regRef.current?.waiting)) globalThis.location?.reload();
  }, [activateWaiting]);

  useEffect(() => {
    if (__DEV__) return;
    const container = typeof navigator === 'undefined' ? undefined : navigator.serviceWorker;
    if (!container) return;
    let live = true;
    let lastCheck: number | null = null;

    const checkVersion = async () => {
      const current = await askVersion(container);
      if (!live || !current || switching.current) return;
      if (updateNoticeDue(readKey('localStorage', SW_VERSION_KEY), current)) setUpdated(true);
      writeKey('localStorage', SW_VERSION_KEY, current);
    };

    let hadController = !!container.controller;

    const onControllerChange = () => {
      const firstInstall = !hadController;
      hadController = true;
      if (switching.current) {
        // We asked for the switch (launch or Reload): run the new version.
        if (reloadOnce()) return;
        switching.current = false;
        checkVersion();
      } else if (firstInstall) {
        // The first install claimed the page: same code, nothing to reload.
        checkVersion();
      } else if (document.visibilityState === 'hidden') {
        // Another tab switched versions while this one is in the background.
        if (!reloadOnce()) setReady(true);
      } else {
        // Another tab switched versions while this one is in use: offer Reload.
        setReady(true);
      }
    };

    /** A worker finished installing while this page runs an older version: offer Reload. */
    const watchInstalling = (reg: ServiceWorkerRegistration) => {
      const worker = reg.installing;
      if (!worker) return;
      worker.addEventListener('statechange', () => {
        if (live && worker.state === 'installed' && container.controller && reg.waiting === worker && !switching.current) {
          setReady(true);
        }
      });
    };

    const checkForUpdate = () => {
      const reg = regRef.current;
      const now = Date.now();
      if (!reg || !updateCheckDue(lastCheck, now)) return;
      lastCheck = now;
      reg.update().catch(() => {
        // Offline or the server is down: try again next time.
      });
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') checkForUpdate();
    };

    container.addEventListener('controllerchange', onControllerChange);
    document.addEventListener('visibilitychange', onVisibility);

    container
      .register(`${BASE_URL}/sw.js`, { scope: `${BASE_URL}/` })
      .then((reg) => {
        if (!live) return;
        regRef.current = reg;
        reg.addEventListener('updatefound', () => watchInstalling(reg));
        if (reg.installing) watchInstalling(reg);
        // Launch: a version that is already waiting takes over now.
        if (container.controller && activateWaiting(reg.waiting)) return;
        checkForUpdate();
      })
      .catch(() => {
        // Unsupported or blocked (private mode, file://): the app still works online.
      });
    checkVersion();

    return () => {
      live = false;
      container.removeEventListener('controllerchange', onControllerChange);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [activateWaiting]);

  useEffect(() => {
    if (!updated) return;
    const id = setTimeout(() => setUpdated(false), UPDATE_NOTICE_MS);
    return () => clearTimeout(id);
  }, [updated]);

  return { updated, dismiss, ready, reload, dismissReady };
}
