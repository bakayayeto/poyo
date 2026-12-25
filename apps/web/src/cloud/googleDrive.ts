import type { NoteRecord } from '../types';

const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const GIS_SCRIPT_SRC = 'https://accounts.google.com/gsi/client';
const CLIENT_ID_STORAGE_KEY = 'poyo:drive:clientId';
const AUTO_SYNC_STORAGE_KEY = 'poyo:drive:autoSync';
const WAS_CONNECTED_STORAGE_KEY = 'poyo:drive:wasConnected';
const EMAIL_STORAGE_KEY = 'poyo:drive:email';
const TOKEN_STORAGE_KEY = 'poyo:drive:token';
const ROOT_FOLDER_NAME = 'poyo';
const NOTES_FILENAME = 'notes.json';

interface GoogleTokenResponse {
  access_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

interface GoogleTokenClient {
  requestAccessToken: (overrideConfig?: { prompt?: string }) => void;
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        oauth2?: {
          initTokenClient: (config: {
            client_id: string;
            scope: string;
            hint?: string;
            callback: (response: GoogleTokenResponse) => void;
            error_callback?: (error: { type?: string; message?: string }) => void;
          }) => GoogleTokenClient;
          revoke: (token: string, done?: () => void) => void;
        };
      };
    };
  }
}

export interface DriveAccountInfo {
  email: string;
  displayName?: string;
  usageBytes: number;
  limitBytes: number;
}

export interface DriveRoomFolder {
  id: string;
  roomCode: string;
  modifiedTime: number;
}

export interface DriveRemoteFile {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  modifiedTime: number;
}

interface StoredToken {
  accessToken: string;
  expiresAt: number;
}

let activeToken: StoredToken | null = loadStoredToken();
let accountCache: DriveAccountInfo | null = null;
let rootFolderIdCache: string | null = null;
let refreshTimer: number | null = null;
const roomFolderCache = new Map<string, string>();
const authListeners = new Set<() => void>();

function getSavedDriveEmail(): string | undefined {
  try {
    return localStorage.getItem(EMAIL_STORAGE_KEY)?.trim() || undefined;
  } catch {
    return undefined;
  }
}

function scheduleSilentRefresh(): void {
  if (typeof window === 'undefined') return;
  if (refreshTimer !== null) {
    window.clearInterval(refreshTimer);
    refreshTimer = null;
  }
  if (!activeToken) return;

  refreshTimer = window.setInterval(() => {
    if (!activeToken) {
      if (refreshTimer !== null) {
        window.clearInterval(refreshTimer);
        refreshTimer = null;
      }
      return;
    }
    const remainingMs = activeToken.expiresAt - Date.now();
    // Silently renew when under 5 minutes left
    if (remainingMs < 5 * 60 * 1000 && remainingMs > 0) {
      void silentRefreshGoogleDrive();
    }
  }, 60_000);
}

if (activeToken) {
  scheduleSilentRefresh();
}

function notifyAuthChange(): void {
  authListeners.forEach((fn) => fn());
}

function loadStoredToken(): StoredToken | null {
  try {
    const raw = sessionStorage.getItem(TOKEN_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredToken;
    if (!parsed.accessToken || Date.now() >= parsed.expiresAt - 60_000) {
      sessionStorage.removeItem(TOKEN_STORAGE_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function saveStoredToken(token: StoredToken | null): void {
  activeToken = token;
  try {
    if (token) {
      sessionStorage.setItem(TOKEN_STORAGE_KEY, JSON.stringify(token));
    } else {
      sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // Ignore sessionStorage errors
  }
  notifyAuthChange();
}

export function subscribeDriveAuth(listener: () => void): () => void {
  authListeners.add(listener);
  return () => authListeners.delete(listener);
}

const DEFAULT_GOOGLE_CLIENT_ID =
  '1048422938458-6pivt184tb1jae08fl16qk8dufpdg434.apps.googleusercontent.com';

export function getBakedGoogleClientId(): string {
  return import.meta.env.VITE_GOOGLE_CLIENT_ID?.trim() || DEFAULT_GOOGLE_CLIENT_ID;
}

export function getGoogleClientId(): string {
  const baked = getBakedGoogleClientId();
  if (baked) return baked;
  try {
    return localStorage.getItem(CLIENT_ID_STORAGE_KEY)?.trim() || '';
  } catch {
    return '';
  }
}

export function setCustomGoogleClientId(clientId: string): void {
  try {
    const clean = clientId.trim();
    if (clean) {
      localStorage.setItem(CLIENT_ID_STORAGE_KEY, clean);
    } else {
      localStorage.removeItem(CLIENT_ID_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

export function isDriveAutoSyncEnabled(): boolean {
  try {
    const val = localStorage.getItem(AUTO_SYNC_STORAGE_KEY);
    return val === null ? true : val === 'true';
  } catch {
    return true;
  }
}

export function setDriveAutoSyncEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(AUTO_SYNC_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage errors
  }
  notifyAuthChange();
}

export function isDriveConnected(): boolean {
  return Boolean(activeToken && Date.now() < activeToken.expiresAt - 30_000);
}

export function wasDriveConnectedPreviously(): boolean {
  try {
    return localStorage.getItem(WAS_CONNECTED_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function getCachedDriveAccount(): DriveAccountInfo | null {
  return accountCache;
}

function getAccessToken(): string | null {
  if (!activeToken) return null;
  if (Date.now() >= activeToken.expiresAt - 30_000) {
    saveStoredToken(null);
    return null;
  }
  return activeToken.accessToken;
}

function loadGisScript(): Promise<void> {
  if (window.google?.accounts?.oauth2) {
    return Promise.resolve();
  }

  return new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${GIS_SCRIPT_SRC}"]`
    );
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => reject(new Error('Failed to load Google Sign-In')), {
        once: true,
      });
      return;
    }

    const script = document.createElement('script');
    script.src = GIS_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('Failed to load Google Sign-In script'));
    document.head.appendChild(script);
  });
}

async function driveFetch(url: string, init?: RequestInit): Promise<Response> {
  const token = getAccessToken();
  if (!token) {
    throw new Error('Google Drive is not connected');
  }

  const headers = new Headers(init?.headers);
  headers.set('Authorization', `Bearer ${token}`);

  const response = await fetch(url, { ...init, headers });
  if (response.status === 401) {
    saveStoredToken(null);
    accountCache = null;
    throw new Error('Google Drive session expired — please reconnect');
  }
  return response;
}

export async function connectGoogleDrive(clientIdInput?: string): Promise<DriveAccountInfo> {
  const clientId = (clientIdInput ?? getGoogleClientId()).trim();
  if (!clientId) {
    throw new Error('Enter a Google OAuth Client ID first');
  }

  if (clientIdInput && !getBakedGoogleClientId()) {
    setCustomGoogleClientId(clientId);
  }

  await loadGisScript();

  const oauth2 = window.google?.accounts?.oauth2;
  if (!oauth2) {
    throw new Error('Google Identity Services unavailable');
  }

  const tokenResp = await new Promise<GoogleTokenResponse>((resolve, reject) => {
    const client = oauth2.initTokenClient({
      client_id: clientId,
      scope: DRIVE_SCOPE,
      hint: getSavedDriveEmail(),
      callback: (resp) => {
        if (resp.error) {
          reject(new Error(resp.error_description || resp.error));
          return;
        }
        resolve(resp);
      },
      error_callback: (err) => {
        reject(new Error(err.message || err.type || 'Google sign-in popup closed'));
      },
    });
    client.requestAccessToken({ prompt: '' });
  });

  if (!tokenResp.access_token) {
    throw new Error('No access token returned by Google');
  }

  const expiresInMs = (tokenResp.expires_in ?? 3500) * 1000;
  saveStoredToken({
    accessToken: tokenResp.access_token,
    expiresAt: Date.now() + expiresInMs,
  });
  scheduleSilentRefresh();
  try {
    localStorage.setItem(WAS_CONNECTED_STORAGE_KEY, 'true');
  } catch {
    // Ignore storage errors
  }

  rootFolderIdCache = null;
  roomFolderCache.clear();

  const info = await fetchDriveAccountInfo();
  accountCache = info;
  try {
    if (info.email) localStorage.setItem(EMAIL_STORAGE_KEY, info.email);
  } catch {
    // Ignore storage errors
  }
  notifyAuthChange();
  return info;
}

export async function silentRefreshGoogleDrive(): Promise<boolean> {
  const clientId = getGoogleClientId().trim();
  const hint = getSavedDriveEmail();
  if (!clientId || !hint) return false;

  try {
    await loadGisScript();
    const oauth2 = window.google?.accounts?.oauth2;
    if (!oauth2) return false;

    const tokenResp = await new Promise<GoogleTokenResponse>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('timeout')), 6000);
      const client = oauth2.initTokenClient({
        client_id: clientId,
        scope: DRIVE_SCOPE,
        hint,
        callback: (resp) => {
          window.clearTimeout(timer);
          if (resp.error || !resp.access_token) {
            reject(new Error(resp.error || 'silent refresh failed'));
            return;
          }
          resolve(resp);
        },
        error_callback: () => {
          window.clearTimeout(timer);
          reject(new Error('silent refresh blocked'));
        },
      });
      client.requestAccessToken({ prompt: 'none' });
    });

    if (tokenResp.access_token) {
      const expiresInMs = (tokenResp.expires_in ?? 3500) * 1000;
      saveStoredToken({
        accessToken: tokenResp.access_token,
        expiresAt: Date.now() + expiresInMs,
      });
      scheduleSilentRefresh();
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function disconnectGoogleDrive(): void {
  const token = activeToken?.accessToken;
  accountCache = null;
  rootFolderIdCache = null;
  roomFolderCache.clear();
  if (refreshTimer !== null) {
    window.clearInterval(refreshTimer);
    refreshTimer = null;
  }
  try {
    localStorage.removeItem(WAS_CONNECTED_STORAGE_KEY);
    localStorage.removeItem(EMAIL_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
  saveStoredToken(null);

  if (token && window.google?.accounts?.oauth2?.revoke) {
    try {
      window.google.accounts.oauth2.revoke(token);
    } catch {
      // Ignore revoke errors
    }
  }
}

export async function fetchDriveAccountInfo(): Promise<DriveAccountInfo> {
  const res = await driveFetch(
    'https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,displayName),storageQuota(limit,usage)'
  );
  if (!res.ok) {
    throw new Error('Failed to load Google Drive account info');
  }

  const data = (await res.json()) as {
    user?: { emailAddress?: string; displayName?: string };
    storageQuota?: { limit?: string; usage?: string };
  };

  const info: DriveAccountInfo = {
    email: data.user?.emailAddress || 'Connected Google Account',
    displayName: data.user?.displayName,
    usageBytes: Number(data.storageQuota?.usage || 0),
    limitBytes: Number(data.storageQuota?.limit || 0),
  };
  accountCache = info;
  notifyAuthChange();
  return info;
}

function escapeQueryValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

async function findFolder(name: string, parentId?: string): Promise<string | null> {
  const clauses = [
    `name='${escapeQueryValue(name)}'`,
    `mimeType='application/vnd.google-apps.folder'`,
    'trashed=false',
  ];
  if (parentId) {
    clauses.push(`'${parentId}' in parents`);
  }

  const q = encodeURIComponent(clauses.join(' and '));
  const res = await driveFetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)&pageSize=1`
  );
  if (!res.ok) return null;

  const data = (await res.json()) as { files?: Array<{ id: string }> };
  return data.files?.[0]?.id ?? null;
}

async function createFolder(name: string, parentId?: string): Promise<string> {
  const metadata: Record<string, unknown> = {
    name,
    mimeType: 'application/vnd.google-apps.folder',
  };
  if (parentId) {
    metadata.parents = [parentId];
  }

  const res = await driveFetch('https://www.googleapis.com/drive/v3/files?fields=id', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(metadata),
  });
  if (!res.ok) {
    throw new Error(`Failed to create Drive folder "${name}"`);
  }
  const data = (await res.json()) as { id: string };
  return data.id;
}

async function ensureRootFolder(): Promise<string> {
  if (rootFolderIdCache) return rootFolderIdCache;
  const existing = await findFolder(ROOT_FOLDER_NAME);
  if (existing) {
    rootFolderIdCache = existing;
    return existing;
  }
  const created = await createFolder(ROOT_FOLDER_NAME);
  rootFolderIdCache = created;
  return created;
}

async function ensureRoomFolder(roomCode: string): Promise<string> {
  const normalized = roomCode.trim().toUpperCase();
  const cached = roomFolderCache.get(normalized);
  if (cached) return cached;

  const rootId = await ensureRootFolder();
  const existing = await findFolder(normalized, rootId);
  if (existing) {
    roomFolderCache.set(normalized, existing);
    return existing;
  }

  const created = await createFolder(normalized, rootId);
  roomFolderCache.set(normalized, created);
  return created;
}

export async function listDriveRooms(): Promise<DriveRoomFolder[]> {
  if (!isDriveConnected()) return [];

  const rootId = await findFolder(ROOT_FOLDER_NAME);
  if (!rootId) return [];
  rootFolderIdCache = rootId;

  const q = encodeURIComponent(
    `'${rootId}' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false`
  );
  const res = await driveFetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,modifiedTime)&orderBy=modifiedTime desc&pageSize=30`
  );
  if (!res.ok) return [];

  const data = (await res.json()) as {
    files?: Array<{ id: string; name: string; modifiedTime?: string }>;
  };

  const folders = (data.files ?? []).map((f) => {
    roomFolderCache.set(f.name.toUpperCase(), f.id);
    return {
      id: f.id,
      roomCode: f.name.toUpperCase(),
      modifiedTime: f.modifiedTime ? Date.parse(f.modifiedTime) : Date.now(),
    };
  });

  return folders;
}

export interface DriveNotesPayload {
  notes: NoteRecord[];
  roomTitle?: string;
}

export async function loadDriveNotes(roomCode: string): Promise<DriveNotesPayload> {
  if (!isDriveConnected()) return { notes: [] };

  const rootId = await findFolder(ROOT_FOLDER_NAME);
  if (!rootId) return { notes: [] };
  const roomId = await findFolder(roomCode.trim().toUpperCase(), rootId);
  if (!roomId) return { notes: [] };
  roomFolderCache.set(roomCode.trim().toUpperCase(), roomId);

  const q = encodeURIComponent(
    `name='${NOTES_FILENAME}' and '${roomId}' in parents and trashed=false`
  );
  const listRes = await driveFetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id)&pageSize=1`
  );
  if (!listRes.ok) return { notes: [] };
  const listData = (await listRes.json()) as { files?: Array<{ id: string }> };
  const fileId = listData.files?.[0]?.id;
  if (!fileId) return { notes: [] };

  const fileRes = await driveFetch(
    `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`
  );
  if (!fileRes.ok) return { notes: [] };

  try {
    const parsed = (await fileRes.json()) as unknown;
    const rawList = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as { notes?: unknown }).notes)
        ? (parsed as { notes: unknown[] }).notes
        : [];
    const roomTitle =
      !Array.isArray(parsed) &&
      parsed &&
      typeof parsed === 'object' &&
      typeof (parsed as { roomTitle?: unknown }).roomTitle === 'string'
        ? (parsed as { roomTitle: string }).roomTitle.trim()
        : undefined;

    const notes = rawList.filter(
      (n): n is NoteRecord =>
        Boolean(n) &&
        typeof n === 'object' &&
        typeof (n as NoteRecord).id === 'string' &&
        typeof (n as NoteRecord).text === 'string'
    );
    return { notes, roomTitle };
  } catch {
    return { notes: [] };
  }
}

export async function saveDriveNotes(
  roomCode: string,
  notes: NoteRecord[],
  roomTitle?: string
): Promise<void> {
  if (!isDriveConnected()) return;

  const roomId = await ensureRoomFolder(roomCode);
  const q = encodeURIComponent(
    `name='${NOTES_FILENAME}' and '${roomId}' in parents and trashed=false`
  );
  const listRes = await driveFetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id)&pageSize=1`
  );
  const listData = listRes.ok
    ? ((await listRes.json()) as { files?: Array<{ id: string }> })
    : {};
  const existingId = listData.files?.[0]?.id;

  const payload = JSON.stringify(
    {
      roomTitle: roomTitle?.trim() || undefined,
      notes,
    },
    null,
    2
  );

  if (existingId) {
    await driveFetch(
      `https://www.googleapis.com/upload/drive/v3/files/${existingId}?uploadType=media`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json; charset=UTF-8' },
        body: payload,
      }
    );
    return;
  }

  const boundary = `poyo_${Date.now().toString(36)}`;
  const metadata = JSON.stringify({
    name: NOTES_FILENAME,
    parents: [roomId],
    mimeType: 'application/json',
  });

  const body =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${metadata}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${payload}\r\n` +
    `--${boundary}--`;

  await driveFetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart',
    {
      method: 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body,
    }
  );
}

export async function uploadFileToDrive(
  roomCode: string,
  name: string,
  mimeType: string,
  blob: Blob
): Promise<string> {
  const roomId = await ensureRoomFolder(roomCode);
  const safeMime = mimeType || 'application/octet-stream';

  // Resumable upload handles multi-GB original-quality photos & videos cleanly
  const initRes = await driveFetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': safeMime,
        'X-Upload-Content-Length': String(blob.size),
      },
      body: JSON.stringify({
        name,
        parents: [roomId],
      }),
    }
  );

  if (!initRes.ok) {
    throw new Error('Failed to start Google Drive upload');
  }

  const uploadUrl = initRes.headers.get('Location');
  if (!uploadUrl) {
    throw new Error('Google Drive did not return upload session URL');
  }

  const putRes = await fetch(uploadUrl, {
    method: 'PUT',
    headers: {
      'Content-Type': safeMime,
    },
    body: blob,
  });

  if (!putRes.ok) {
    throw new Error('Google Drive file upload failed');
  }

  const uploaded = (await putRes.json()) as { id: string };
  return uploaded.id;
}

export async function listDriveRoomFiles(roomCode: string): Promise<DriveRemoteFile[]> {
  if (!isDriveConnected()) return [];

  const rootId = await findFolder(ROOT_FOLDER_NAME);
  if (!rootId) return [];
  const roomId = await findFolder(roomCode.trim().toUpperCase(), rootId);
  if (!roomId) return [];

  const q = encodeURIComponent(
    `'${roomId}' in parents and name!='${NOTES_FILENAME}' and mimeType!='application/vnd.google-apps.folder' and trashed=false`
  );
  const res = await driveFetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,size,mimeType,modifiedTime)&orderBy=createdTime asc&pageSize=100`
  );
  if (!res.ok) return [];

  const data = (await res.json()) as {
    files?: Array<{
      id: string;
      name: string;
      size?: string;
      mimeType?: string;
      modifiedTime?: string;
    }>;
  };

  return (data.files ?? []).map((f) => ({
    id: f.id,
    name: f.name,
    size: Number(f.size || 0),
    mimeType: f.mimeType || 'application/octet-stream',
    modifiedTime: f.modifiedTime ? Date.parse(f.modifiedTime) : Date.now(),
  }));
}

export async function downloadDriveFileBlob(fileId: string): Promise<Blob> {
  const res = await driveFetch(
    `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`
  );
  if (!res.ok) {
    throw new Error('Failed to load file from Google Drive');
  }
  return res.blob();
}

export async function deleteDriveFile(fileId: string): Promise<void> {
  const res = await driveFetch(`https://www.googleapis.com/drive/v3/files/${fileId}`, {
    method: 'DELETE',
  });
  if (!res.ok && res.status !== 404) {
    throw new Error('Failed to delete file from Google Drive');
  }
}

export async function renameDriveFile(fileId: string, newName: string): Promise<void> {
  const clean = newName.trim();
  if (!clean) return;
  const res = await driveFetch(`https://www.googleapis.com/drive/v3/files/${fileId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json; charset=UTF-8' },
    body: JSON.stringify({ name: clean }),
  });
  if (!res.ok) {
    throw new Error('Failed to rename file in Google Drive');
  }
}

export async function deleteDriveRoomFolder(roomCode: string): Promise<void> {
  if (!isDriveConnected()) return;
  const normalized = roomCode.trim().toUpperCase();
  const rootId = await findFolder(ROOT_FOLDER_NAME);
  if (!rootId) return;
  const folderId = await findFolder(normalized, rootId);
  if (!folderId) return;
  await deleteDriveFile(folderId);
  roomFolderCache.delete(normalized);
}

export function getDriveFileWebUrl(fileId: string): string {
  return `https://drive.google.com/file/d/${fileId}/view`;
}
