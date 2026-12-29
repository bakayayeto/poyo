import { getMyIdentity } from './friendsManager';

const IP_SESSION_KEY = 'poyo:resolved-ip:v1';

let cachedIp: string | null = null;
let inFlightPromise: Promise<string> | null = null;

export function normalizeIp(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, '');
}

function isPlausibleIp(value: string): boolean {
  const clean = normalizeIp(value);
  if (!clean) return false;
  // IPv4
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(clean)) return true;
  // IPv6
  if (clean.includes(':') && /^[0-9a-f:]+$/i.test(clean) && clean.length >= 3) return true;
  // Offline fallback device token
  if (clean.startsWith('local-')) return true;
  return false;
}

async function fetchJsonIp(url: string, timeoutMs: number): Promise<string | null> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      cache: 'no-store',
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { ip?: unknown };
    if (typeof data.ip === 'string' && isPlausibleIp(data.ip)) {
      return normalizeIp(data.ip);
    }
    return null;
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

async function resolveViaStun(timeoutMs: number): Promise<string | null> {
  if (typeof RTCPeerConnection === 'undefined') return null;
  return new Promise<string | null>((resolve) => {
    let settled = false;
    let pc: RTCPeerConnection | null = null;

    const finish = (ip: string | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      if (pc) {
        try {
          pc.close();
        } catch {
          // Ignore close errors
        }
        pc = null;
      }
      resolve(ip);
    };

    const timer = window.setTimeout(() => finish(null), timeoutMs);

    try {
      pc = new RTCPeerConnection({
        iceServers: [
          { urls: 'stun:stun.l.google.com:19302' },
          { urls: 'stun:stun.cloudflare.com:3478' },
        ],
      });
      pc.createDataChannel('ip-probe');
      pc.onicecandidate = (event) => {
        const line = event.candidate?.candidate;
        if (!line) return;
        // Prefer server-reflexive public IP (typ srflx)
        const srflxMatch = line.match(
          /candidate:\S+\s+\d+\s+\S+\s+\d+\s+([0-9a-f.:]+)\s+\d+\s+typ\s+srflx/i
        );
        if (srflxMatch?.[1] && isPlausibleIp(srflxMatch[1])) {
          finish(normalizeIp(srflxMatch[1]));
        }
      };
      void pc
        .createOffer()
        .then((offer) => pc?.setLocalDescription(offer))
        .catch(() => finish(null));
    } catch {
      finish(null);
    }
  });
}

export function getCachedLocalIp(): string | null {
  if (cachedIp) return cachedIp;
  try {
    const saved = sessionStorage.getItem(IP_SESSION_KEY);
    if (saved && isPlausibleIp(saved)) {
      cachedIp = normalizeIp(saved);
      return cachedIp;
    }
  } catch {
    // Ignore storage errors
  }
  return null;
}

/**
 * Resolves the current device's public IP address using CORS-safe IP endpoints,
 * falling back to WebRTC STUN srflx discovery and finally a deterministic local token if offline.
 */
export async function resolveLocalPublicIp(): Promise<string> {
  const existing = getCachedLocalIp();
  if (existing && !existing.startsWith('local-')) {
    return existing;
  }

  if (inFlightPromise) return inFlightPromise;

  inFlightPromise = (async () => {
    const ip =
      (await fetchJsonIp('https://api.ipify.org?format=json', 2500)) ??
      (await fetchJsonIp('https://api.seeip.org/jsonip', 2500)) ??
      (await resolveViaStun(2500)) ??
      `local-${getMyIdentity().friendId.toLowerCase()}`;

    cachedIp = normalizeIp(ip);
    try {
      sessionStorage.setItem(IP_SESSION_KEY, cachedIp);
    } catch {
      // Ignore storage errors
    }
    inFlightPromise = null;
    return cachedIp;
  })();

  return inFlightPromise;
}
