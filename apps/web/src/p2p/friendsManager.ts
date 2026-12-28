import type { DeviceType } from '../types';
import { detectDeviceType } from '../utils/format';
import { MqttRelay } from './mqttRelay';

const IDENTITY_KEY = 'poyo:identity:v1';
const FRIENDS_KEY = 'poyo:friends:v1';
const PRESENCE_INTERVAL_MS = 10_000;
const ONLINE_TTL_MS = 28_000;

export interface UserIdentity {
  friendId: string;
  displayName: string;
}

export interface FriendRecord {
  friendId: string;
  name: string;
  roomCode: string;
  addedAt: number;
}

export interface FriendPresenceState {
  friendId: string;
  online: boolean;
  devices: DeviceType[];
  lastSeen: number | null;
  remoteName?: string;
}

const ADJECTIVES = ['KAI', 'SORA', 'MINT', 'MONO', 'GRID', 'ARC', 'NOVA', 'POYO', 'KUMO', 'LUMEN'];
const DIGITS = '23456789';

function generateFriendId(): string {
  const prefix = ADJECTIVES[Math.floor(Math.random() * ADJECTIVES.length)];
  const d1 = DIGITS[Math.floor(Math.random() * DIGITS.length)];
  const d2 = DIGITS[Math.floor(Math.random() * DIGITS.length)];
  const d3 = DIGITS[Math.floor(Math.random() * DIGITS.length)];
  return `${prefix}-${d1}${d2}${d3}`;
}

export function normalizeFriendId(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '')
    .slice(0, 20);
}

export function getMyIdentity(): UserIdentity {
  try {
    const raw = localStorage.getItem(IDENTITY_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<UserIdentity>;
      if (parsed.friendId && parsed.friendId.length >= 3) {
        return {
          friendId: normalizeFriendId(parsed.friendId),
          displayName: parsed.displayName?.trim() || parsed.friendId,
        };
      }
    }
  } catch {
    // Fall through to generate new identity
  }

  const fresh: UserIdentity = {
    friendId: generateFriendId(),
    displayName: 'me',
  };
  saveMyIdentity(fresh);
  return fresh;
}

/** Returns the user's custom display name if set (omits default placeholder 'me') */
export function getCustomDisplayName(): string | undefined {
  const { displayName, friendId } = getMyIdentity();
  const clean = displayName.trim();
  if (!clean || clean.toLowerCase() === 'me' || clean === friendId) {
    return undefined;
  }
  return clean;
}

export function saveMyIdentity(identity: UserIdentity): UserIdentity {
  const clean: UserIdentity = {
    friendId: normalizeFriendId(identity.friendId) || generateFriendId(),
    displayName: identity.displayName.trim().slice(0, 28) || 'me',
  };
  try {
    localStorage.setItem(IDENTITY_KEY, JSON.stringify(clean));
  } catch {
    // Ignore storage errors
  }
  return clean;
}

/** Deterministic private DM room code for any two Friend IDs */
export function computeFriendRoomCode(idA: string, idB: string): string {
  const pair = [normalizeFriendId(idA), normalizeFriendId(idB)].sort().join('::');
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < pair.length; i++) {
    const ch = pair.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + i * 31;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const code = (((h1 ^ h2) >>> 0).toString(36).toUpperCase() + 'XXXXXX').slice(0, 6);
  return `DM-${code}`;
}

function presenceTopicForPair(idA: string, idB: string): string {
  const room = computeFriendRoomCode(idA, idB);
  return `poyo/presence/v1/${room}`;
}

export function loadFriends(): FriendRecord[] {
  try {
    const raw = localStorage.getItem(FRIENDS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (f): f is FriendRecord =>
        Boolean(f) &&
        typeof f === 'object' &&
        typeof (f as FriendRecord).friendId === 'string' &&
        typeof (f as FriendRecord).roomCode === 'string'
    );
  } catch {
    return [];
  }
}

export function addFriend(friendIdInput: string, nameInput?: string): FriendRecord | null {
  const friendId = normalizeFriendId(friendIdInput);
  const me = getMyIdentity();
  if (friendId.length < 3 || friendId === me.friendId) return null;

  const friends = loadFriends();
  const existing = friends.find((f) => f.friendId === friendId);
  const record: FriendRecord = {
    friendId,
    name: nameInput?.trim().slice(0, 28) || existing?.name || friendId,
    roomCode: computeFriendRoomCode(me.friendId, friendId),
    addedAt: existing?.addedAt ?? Date.now(),
  };

  const next = [record, ...friends.filter((f) => f.friendId !== friendId)];
  try {
    localStorage.setItem(FRIENDS_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors
  }
  return record;
}

export function removeFriend(friendId: string): FriendRecord[] {
  const normalized = normalizeFriendId(friendId);
  const next = loadFriends().filter((f) => f.friendId !== normalized);
  try {
    localStorage.setItem(FRIENDS_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors
  }
  return next;
}

export function buildAddFriendUrl(identity: UserIdentity): string {
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('add_friend', identity.friendId);
  if (identity.displayName && identity.displayName !== 'me') {
    url.searchParams.set('friend_name', identity.displayName);
  }
  return url.toString();
}

interface PresencePacket {
  type: 'presence';
  from: string;
  name?: string;
  device: DeviceType;
  status: 'online' | 'offline';
  ts: number;
}

type PresenceListener = (map: Record<string, FriendPresenceState>) => void;

class FriendsPresenceManager {
  private relays = new Map<string, MqttRelay>();
  private deviceLastSeen = new Map<string, { mobile?: number; desktop?: number; name?: string }>();
  private listeners = new Set<PresenceListener>();
  private heartbeatTimer: number | null = null;
  private started = false;

  start(): void {
    if (this.started) {
      this.syncSubscriptions();
      return;
    }
    this.started = true;
    this.syncSubscriptions();

    this.heartbeatTimer = window.setInterval(() => {
      this.broadcastAll('online');
      this.emit();
    }, PRESENCE_INTERVAL_MS);

    window.addEventListener('beforeunload', this.handleUnload);
    document.addEventListener('visibilitychange', this.handleVisibility);
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;
    this.broadcastAll('offline');

    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    window.removeEventListener('beforeunload', this.handleUnload);
    document.removeEventListener('visibilitychange', this.handleVisibility);

    for (const relay of this.relays.values()) {
      relay.disconnect();
    }
    this.relays.clear();
  }

  subscribe(listener: PresenceListener): () => void {
    this.listeners.add(listener);
    if (!this.started) {
      this.start();
    }
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  refreshFriends(): void {
    this.syncSubscriptions();
    this.broadcastAll('online');
    this.emit();
  }

  getSnapshot(): Record<string, FriendPresenceState> {
    const now = Date.now();
    const friends = loadFriends();
    const snapshot: Record<string, FriendPresenceState> = {};

    for (const f of friends) {
      const seen = this.deviceLastSeen.get(f.friendId);
      const devices: DeviceType[] = [];
      let latest: number | null = null;

      if (seen?.desktop) {
        latest = Math.max(latest ?? 0, seen.desktop);
        if (now - seen.desktop < ONLINE_TTL_MS) {
          devices.push('desktop');
        }
      }
      if (seen?.mobile) {
        latest = Math.max(latest ?? 0, seen.mobile);
        if (now - seen.mobile < ONLINE_TTL_MS) {
          devices.push('mobile');
        }
      }

      snapshot[f.friendId] = {
        friendId: f.friendId,
        online: devices.length > 0,
        devices,
        lastSeen: latest,
        remoteName: seen?.name,
      };
    }

    return snapshot;
  }

  private handleUnload = (): void => {
    this.broadcastAll('offline');
  };

  private handleVisibility = (): void => {
    if (document.visibilityState === 'visible') {
      for (const relay of this.relays.values()) {
        relay.ensureConnected();
      }
      this.broadcastAll('online');
    }
  };

  private syncSubscriptions(): void {
    const me = getMyIdentity();
    const friends = loadFriends();
    const desiredIds = new Set(friends.map((f) => f.friendId));

    // Disconnect removed friends
    for (const [id, relay] of this.relays.entries()) {
      if (!desiredIds.has(id)) {
        relay.disconnect();
        this.relays.delete(id);
      }
    }

    // Connect new friends
    for (const f of friends) {
      if (this.relays.has(f.friendId)) continue;
      const topic = presenceTopicForPair(me.friendId, f.friendId);
      const relay = new MqttRelay(topic, {
        onReady: () => {
          this.sendPresenceOnRelay(relay, 'online');
        },
        onMessage: (raw) => {
          try {
            const pkt = JSON.parse(raw) as PresencePacket;
            if (!pkt || pkt.type !== 'presence' || pkt.from === me.friendId) return;
            if (normalizeFriendId(pkt.from) !== f.friendId) return;

            const current = this.deviceLastSeen.get(f.friendId) ?? {};
            if (pkt.name) current.name = pkt.name;

            if (pkt.status === 'offline') {
              if (pkt.device === 'mobile') delete current.mobile;
              if (pkt.device === 'desktop') delete current.desktop;
            } else {
              if (pkt.device === 'mobile') current.mobile = Date.now();
              if (pkt.device === 'desktop') current.desktop = Date.now();
              // Reply immediately so the friend also sees us online right away
              if (Date.now() - (pkt.ts || 0) < 8000) {
                this.sendPresenceOnRelay(relay, 'online');
              }
            }

            this.deviceLastSeen.set(f.friendId, current);
            this.emit();
          } catch {
            // Ignore malformed packets
          }
        },
        onDisconnect: () => undefined,
      });

      this.relays.set(f.friendId, relay);
      relay.connect();
    }
  }

  private sendPresenceOnRelay(relay: MqttRelay, status: 'online' | 'offline'): void {
    if (!relay.isReady) return;
    const me = getMyIdentity();
    const pkt: PresencePacket = {
      type: 'presence',
      from: me.friendId,
      name: me.displayName,
      device: detectDeviceType(),
      status,
      ts: Date.now(),
    };
    relay.publish(JSON.stringify(pkt));
  }

  private broadcastAll(status: 'online' | 'offline'): void {
    for (const relay of this.relays.values()) {
      this.sendPresenceOnRelay(relay, status);
    }
  }

  private emit(): void {
    const snap = this.getSnapshot();
    this.listeners.forEach((fn) => fn(snap));
  }
}

export const friendsPresence = new FriendsPresenceManager();
