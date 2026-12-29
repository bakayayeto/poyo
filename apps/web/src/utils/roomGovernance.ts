import { getCustomDisplayName, getMyIdentity } from '../p2p/friendsManager';
import { normalizeIp } from '../p2p/ipResolver';
import type { BannedIpEntry, RoomGovernance } from '../types';

export function roomGovernanceStorageKey(roomCode: string): string {
  return `poyo:gov:${roomCode.trim().toUpperCase()}`;
}

export function loadRoomGovernance(roomCode: string): RoomGovernance | null {
  try {
    const raw = localStorage.getItem(roomGovernanceStorageKey(roomCode));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<RoomGovernance>;
    if (!parsed || typeof parsed.ownerId !== 'string' || !parsed.ownerId) {
      return null;
    }
    return {
      roomCode: roomCode.trim().toUpperCase(),
      ownerId: parsed.ownerId,
      ownerName: typeof parsed.ownerName === 'string' ? parsed.ownerName : undefined,
      createdAt: typeof parsed.createdAt === 'number' ? parsed.createdAt : Date.now(),
      bannedIps: Array.isArray(parsed.bannedIps)
        ? parsed.bannedIps.filter(
            (b): b is BannedIpEntry =>
              Boolean(b) && typeof b === 'object' && typeof b.ip === 'string' && b.ip.length > 0
          )
        : [],
    };
  } catch {
    return null;
  }
}

export function saveRoomGovernance(gov: RoomGovernance): void {
  const normalized: RoomGovernance = {
    ...gov,
    roomCode: gov.roomCode.trim().toUpperCase(),
    bannedIps: gov.bannedIps.map((b) => ({
      ...b,
      ip: normalizeIp(b.ip),
    })),
  };
  try {
    localStorage.setItem(
      roomGovernanceStorageKey(normalized.roomCode),
      JSON.stringify(normalized)
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function clearRoomGovernance(roomCode: string): void {
  try {
    localStorage.removeItem(roomGovernanceStorageKey(roomCode));
  } catch {
    // Ignore storage errors
  }
}

/**
 * Marks the current device as the creator/owner of a newly generated room.
 * Does not overwrite an existing owner if one is already recorded locally.
 */
export function createRoomAsOwner(roomCode: string): RoomGovernance {
  const normalizedCode = roomCode.trim().toUpperCase();
  const existing = loadRoomGovernance(normalizedCode);
  if (existing) {
    return existing;
  }
  const identity = getMyIdentity();
  const fresh: RoomGovernance = {
    roomCode: normalizedCode,
    ownerId: identity.friendId,
    ownerName: getCustomDisplayName() || identity.friendId,
    createdAt: Date.now(),
    bannedIps: [],
  };
  saveRoomGovernance(fresh);
  return fresh;
}

export function isRoomOwner(gov: RoomGovernance | null, myFriendId?: string): boolean {
  if (!gov) return false;
  const id = myFriendId ?? getMyIdentity().friendId;
  return gov.ownerId === id;
}

export function isIpBannedInGovernance(
  gov: RoomGovernance | null,
  ip: string | null | undefined
): boolean {
  if (!gov || !ip) return false;
  const target = normalizeIp(ip);
  if (!target) return false;
  return gov.bannedIps.some((entry) => normalizeIp(entry.ip) === target);
}

export function addBannedIpToGovernance(
  gov: RoomGovernance,
  entry: BannedIpEntry
): RoomGovernance {
  const target = normalizeIp(entry.ip);
  if (!target) return gov;
  const filtered = gov.bannedIps.filter((b) => normalizeIp(b.ip) !== target);
  const next: RoomGovernance = {
    ...gov,
    bannedIps: [{ ...entry, ip: target }, ...filtered],
  };
  saveRoomGovernance(next);
  return next;
}

export function removeBannedIpFromGovernance(
  gov: RoomGovernance,
  ip: string
): RoomGovernance {
  const target = normalizeIp(ip);
  const next: RoomGovernance = {
    ...gov,
    bannedIps: gov.bannedIps.filter((b) => normalizeIp(b.ip) !== target),
  };
  saveRoomGovernance(next);
  return next;
}
