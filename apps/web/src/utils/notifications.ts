const NOTIFY_ENABLED_KEY = 'poyo:notify:enabled';
const NOTIFY_COOLDOWN_MS = 8000;

let lastOsNotificationMs = 0;

export function isOsNotificationSupported(): boolean {
  return typeof window !== 'undefined' && 'Notification' in window;
}

export function getOsNotificationPermission(): NotificationPermission | 'unsupported' {
  if (!isOsNotificationSupported()) return 'unsupported';
  return Notification.permission;
}

export function isOsNotificationEnabled(): boolean {
  if (!isOsNotificationSupported()) return false;
  if (Notification.permission !== 'granted') return false;
  try {
    const stored = localStorage.getItem(NOTIFY_ENABLED_KEY);
    return stored === null ? true : stored === 'true';
  } catch {
    return true;
  }
}

export function setOsNotificationEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(NOTIFY_ENABLED_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage errors
  }
}

export async function requestOsNotificationPermission(): Promise<boolean> {
  if (!isOsNotificationSupported()) return false;
  if (Notification.permission === 'granted') {
    setOsNotificationEnabled(true);
    return true;
  }
  if (Notification.permission === 'denied') {
    return false;
  }
  try {
    const result = await Notification.requestPermission();
    const ok = result === 'granted';
    setOsNotificationEnabled(ok);
    return ok;
  } catch {
    return false;
  }
}

/**
 * Fires a native desktop/mobile OS notification (via Service Worker on Android/PWA,
 * or Notification API on desktop) with an 8-second anti-spam cooldown.
 */
export async function sendOsNotification(params: {
  title: string;
  body: string;
  roomCode: string;
  force?: boolean;
}): Promise<void> {
  if (!isOsNotificationEnabled()) return;

  const now = performance.now();
  if (!params.force && now - lastOsNotificationMs < NOTIFY_COOLDOWN_MS) {
    return;
  }
  lastOsNotificationMs = now;

  const options: NotificationOptions = {
    body: params.body.slice(0, 120),
    icon: './icon-192.png',
    badge: './icon-192.png',
    tag: `poyo-${params.roomCode.toUpperCase()}`,
    silent: false,
  };

  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration('./');
      if (reg && typeof reg.showNotification === 'function') {
        await reg.showNotification(params.title, options);
        return;
      }
    }
  } catch {
    // Fall back to direct Notification constructor
  }

  try {
    const n = new Notification(params.title, options);
    n.onclick = () => {
      window.focus();
      n.close();
    };
  } catch {
    // Ignore unsupported desktop/mobile edge cases
  }
}

export function updateAppUnreadBadge(count: number): void {
  const nav = navigator as Navigator & {
    setAppBadge?: (count?: number) => Promise<void>;
    clearAppBadge?: () => Promise<void>;
  };
  try {
    if (count > 0) {
      void nav.setAppBadge?.(count).catch(() => undefined);
    } else {
      void nav.clearAppBadge?.().catch(() => undefined);
    }
  } catch {
    // Ignore unsupported badge API
  }
}
