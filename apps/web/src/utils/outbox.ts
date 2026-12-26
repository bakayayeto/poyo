import type { NotesAppMessage } from '../types';

function outboxKey(roomCode: string): string {
  return `poyo:outbox:${roomCode.trim().toUpperCase()}`;
}

export interface OutboxEntry {
  id: string;
  message: NotesAppMessage;
  queuedAt: number;
}

export function loadOutbox(roomCode: string): OutboxEntry[] {
  try {
    const raw = localStorage.getItem(outboxKey(roomCode));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as OutboxEntry[]) : [];
  } catch {
    return [];
  }
}

export function enqueueOutbox(roomCode: string, entry: OutboxEntry): OutboxEntry[] {
  const existing = loadOutbox(roomCode).filter((e) => e.id !== entry.id);
  const next = [...existing, entry].slice(-100);
  try {
    localStorage.setItem(outboxKey(roomCode), JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
  return next;
}

export function clearOutbox(roomCode: string): void {
  try {
    localStorage.removeItem(outboxKey(roomCode));
  } catch {
    // Ignore storage errors
  }
}
