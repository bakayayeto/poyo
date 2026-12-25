import { useCallback, useEffect, useRef, useState } from 'react';

const CHECK_INTERVAL_MS = 5 * 60 * 1000;
const RELOADED_VERSION_KEY = 'poyo:reloaded-version';

async function clearAppCaches(): Promise<void> {
  if (typeof caches === 'undefined') return;
  try {
    const keys = await caches.keys();
    await Promise.all(keys.map((key) => caches.delete(key)));
  } catch {
    // Ignore cache storage errors
  }
}

async function pingServiceWorkerUpdate(): Promise<void> {
  if (!('serviceWorker' in navigator)) return;
  try {
    const registration = await navigator.serviceWorker.getRegistration('./');
    if (!registration) return;
    await registration.update();
    if (registration.waiting) {
      registration.waiting.postMessage({ type: 'SKIP_WAITING' });
    }
  } catch {
    // Ignore offline SW update checks
  }
}

async function fetchRemoteVersion(): Promise<string | null> {
  try {
    const res = await fetch(`./version.json?t=${Date.now()}`, {
      cache: 'no-store',
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { version?: unknown };
    return typeof data.version === 'string' && data.version.length > 0
      ? data.version
      : null;
  } catch {
    return null;
  }
}

export function useAppUpdate(deferAutoReload = false) {
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [pendingVersion, setPendingVersion] = useState<string | null>(null);
  const deferRef = useRef<boolean>(deferAutoReload);
  const reloadingRef = useRef<boolean>(false);

  deferRef.current = deferAutoReload;

  const applyReload = useCallback(async (targetVersion?: string) => {
    if (reloadingRef.current) return;
    reloadingRef.current = true;
    setIsRefreshing(true);

    if (targetVersion) {
      try {
        sessionStorage.setItem(RELOADED_VERSION_KEY, targetVersion);
      } catch {
        // Ignore sessionStorage restrictions
      }
    }

    await pingServiceWorkerUpdate();
    await clearAppCaches();
    window.location.reload();
  }, []);

  const checkForUpdate = useCallback(async () => {
    if (import.meta.env.DEV || !navigator.onLine) return;

    await pingServiceWorkerUpdate();
    const remoteVersion = await fetchRemoteVersion();
    if (!remoteVersion || remoteVersion === __APP_VERSION__) return;

    try {
      if (sessionStorage.getItem(RELOADED_VERSION_KEY) === remoteVersion) {
        return;
      }
    } catch {
      // Ignore sessionStorage restrictions
    }

    if (deferRef.current) {
      setPendingVersion(remoteVersion);
    } else {
      await applyReload(remoteVersion);
    }
  }, [applyReload]);

  // Apply deferred update as soon as active file transfers finish
  useEffect(() => {
    if (!deferAutoReload && pendingVersion) {
      void applyReload(pendingVersion);
    }
  }, [deferAutoReload, pendingVersion, applyReload]);

  useEffect(() => {
    if (import.meta.env.DEV) return;

    let hadController = Boolean(navigator.serviceWorker?.controller);

    const onControllerChange = () => {
      if (!hadController) {
        hadController = true;
        return;
      }
      if (deferRef.current) {
        setPendingVersion(`sw-${Date.now()}`);
      } else {
        void applyReload();
      }
    };

    navigator.serviceWorker?.addEventListener('controllerchange', onControllerChange);

    const startupTimer = window.setTimeout(() => {
      void checkForUpdate();
    }, 1500);

    const intervalId = window.setInterval(() => {
      void checkForUpdate();
    }, CHECK_INTERVAL_MS);

    const onWake = () => {
      if (document.visibilityState === 'visible') {
        void checkForUpdate();
      }
    };

    const onOnline = () => {
      void checkForUpdate();
    };

    document.addEventListener('visibilitychange', onWake);
    window.addEventListener('online', onOnline);

    return () => {
      window.clearTimeout(startupTimer);
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onWake);
      window.removeEventListener('online', onOnline);
      navigator.serviceWorker?.removeEventListener('controllerchange', onControllerChange);
    };
  }, [applyReload, checkForUpdate]);

  const refreshApp = useCallback(() => {
    void applyReload();
  }, [applyReload]);

  return {
    isRefreshing,
    updatePending: pendingVersion !== null,
    refreshApp,
  };
}
