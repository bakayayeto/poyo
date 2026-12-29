import type { DeviceType, FileTransferItem, TransferDirection } from '../types';

const ROOMS_KEY = 'poyo:rooms:v1';
const DB_NAME = 'poyo-archive-v1';
const DB_VERSION = 1;
const FILES_STORE = 'files';
const MAX_ARCHIVE_FILE_BYTES = 50 * 1024 * 1024; // 50 MB per archived file

export interface SavedRoomSummary {
  roomCode: string;
  title?: string;
  lastActiveAt: number;
  noteCount: number;
  fileCount: number;
  lastPreview: string;
}

interface ArchivedFileRecord {
  id: string;
  roomCode: string;
  index: number;
  name: string;
  size: number;
  mimeType: string;
  direction: TransferDirection;
  device?: DeviceType;
  senderName?: string;
  createdAt: number;
  blob: Blob;
}

export function notesStorageKey(roomCode: string): string {
  return `poyo:notes:${roomCode.trim().toUpperCase()}`;
}

export function roomTitleStorageKey(roomCode: string): string {
  return `poyo:title:${roomCode.trim().toUpperCase()}`;
}

export function loadRoomTitle(roomCode: string): string {
  try {
    return localStorage.getItem(roomTitleStorageKey(roomCode))?.trim() || '';
  } catch {
    return '';
  }
}

export function saveRoomTitle(roomCode: string, title: string): void {
  const normalized = roomCode.trim().toUpperCase();
  const clean = title.trim().slice(0, 48);
  try {
    if (clean) {
      localStorage.setItem(roomTitleStorageKey(normalized), clean);
    } else {
      localStorage.removeItem(roomTitleStorageKey(normalized));
    }
    const existing = loadSavedRooms();
    const updated = existing.map((r) =>
      r.roomCode === normalized ? { ...r, title: clean || undefined } : r
    );
    localStorage.setItem(ROOMS_KEY, JSON.stringify(updated));
  } catch {
    // Ignore storage errors
  }
}

export function loadSavedRooms(): SavedRoomSummary[] {
  try {
    const raw = localStorage.getItem(ROOMS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (r): r is SavedRoomSummary =>
          Boolean(r) &&
          typeof r === 'object' &&
          typeof (r as SavedRoomSummary).roomCode === 'string' &&
          typeof (r as SavedRoomSummary).lastActiveAt === 'number'
      )
      .sort((a, b) => b.lastActiveAt - a.lastActiveAt);
  } catch {
    return [];
  }
}

export function upsertSavedRoom(summary: SavedRoomSummary): void {
  const code = summary.roomCode.trim().toUpperCase();
  if (!code) return;

  try {
    const existing = loadSavedRooms().filter((r) => r.roomCode !== code);
    const next = [{ ...summary, roomCode: code }, ...existing].slice(0, 30);
    localStorage.setItem(ROOMS_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
}

function openArchiveDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }

  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(FILES_STORE)) {
          const store = db.createObjectStore(FILES_STORE, { keyPath: 'id' });
          store.createIndex('roomCode', 'roomCode', { unique: false });
        }
      };

      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveFileToArchive(params: {
  id: string;
  roomCode: string;
  index: number;
  name: string;
  size: number;
  mimeType: string;
  direction: TransferDirection;
  device?: DeviceType;
  senderName?: string;
  blob: Blob;
}): Promise<void> {
  if (params.blob.size > MAX_ARCHIVE_FILE_BYTES) return;

  const db = await openArchiveDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(FILES_STORE, 'readwrite');
      const store = tx.objectStore(FILES_STORE);
      const record: ArchivedFileRecord = {
        id: params.id,
        roomCode: params.roomCode.trim().toUpperCase(),
        index: params.index,
        name: params.name,
        size: params.size,
        mimeType: params.mimeType,
        direction: params.direction,
        device: params.device,
        senderName: params.senderName,
        createdAt: Date.now(),
        blob: params.blob,
      };
      store.put(record);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

export async function loadArchivedFiles(
  roomCode: string
): Promise<{ items: FileTransferItem[]; urls: string[]; blobs: Array<{ id: string; name: string; mimeType: string; blob: Blob }> }> {
  const db = await openArchiveDb();
  if (!db) return { items: [], urls: [], blobs: [] };

  const normalized = roomCode.trim().toUpperCase();

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(FILES_STORE, 'readonly');
      const index = tx.objectStore(FILES_STORE).index('roomCode');
      const req = index.getAll(normalized);

      req.onsuccess = () => {
        const records = (req.result as ArchivedFileRecord[]) ?? [];
        records.sort((a, b) => a.createdAt - b.createdAt);

        const urls: string[] = [];
        const blobs: Array<{ id: string; name: string; mimeType: string; blob: Blob }> = [];
        const items: FileTransferItem[] = records.map((rec, i) => {
          const url = URL.createObjectURL(rec.blob);
          urls.push(url);
          blobs.push({ id: rec.id, name: rec.name, mimeType: rec.mimeType, blob: rec.blob });
          return {
            id: rec.id,
            index: i + 1,
            name: rec.name,
            size: rec.size,
            mimeType: rec.mimeType,
            direction: rec.direction,
            status: 'complete',
            percent: 100,
            bytesTransferred: rec.size,
            speedMbps: 0,
            device: rec.device,
            senderName: rec.senderName,
            downloadUrl: url,
          };
        });

        db.close();
        resolve({ items, urls, blobs });
      };

      req.onerror = () => {
        db.close();
        resolve({ items: [], urls: [], blobs: [] });
      };
    } catch {
      db.close();
      resolve({ items: [], urls: [], blobs: [] });
    }
  });
}

export async function deleteArchivedFile(id: string): Promise<void> {
  const db = await openArchiveDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(FILES_STORE, 'readwrite');
      tx.objectStore(FILES_STORE).delete(id);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

export async function deleteSavedRoom(roomCode: string): Promise<void> {
  const normalized = roomCode.trim().toUpperCase();

  try {
    const remaining = loadSavedRooms().filter((r) => r.roomCode !== normalized);
    localStorage.setItem(ROOMS_KEY, JSON.stringify(remaining));
    localStorage.removeItem(notesStorageKey(normalized));
    localStorage.removeItem(roomTitleStorageKey(normalized));
    localStorage.removeItem(`poyo:gov:${normalized}`);
    localStorage.removeItem(`poyo:hidden-notes:${normalized}`);
  } catch {
    // Ignore storage errors
  }

  const db = await openArchiveDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(FILES_STORE, 'readwrite');
      const store = tx.objectStore(FILES_STORE);
      const idx = store.index('roomCode');
      const cursorReq = idx.openKeyCursor(normalized);

      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor) {
          store.delete(cursor.primaryKey);
          cursor.continue();
        }
      };

      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}
