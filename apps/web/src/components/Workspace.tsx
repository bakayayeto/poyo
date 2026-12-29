import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
} from 'react';
import { poyoSound } from '../audio/poyoSoundEngine';
import {
  downloadDriveFileBlob,
  isDriveAutoSyncEnabled,
  isDriveConnected,
  listDriveRoomFiles,
  loadDriveNotes,
  saveDriveNotes,
  subscribeDriveAuth,
  uploadFileToDrive,
  wasDriveConnectedPreviously,
} from '../cloud/googleDrive';
import { useAppUpdate } from '../hooks/useAppUpdate';
import { usePwaInstall } from '../hooks/usePwaInstall';
import { useVoiceRecorder } from '../hooks/useVoiceRecorder';
import {
  isFileSystemSaveSupported,
  promptDiskWritable,
  saveBlobToDiskWithPicker,
} from '../p2p/fileTransfer';
import {
  friendsPresence,
  getCustomDisplayName,
  getMyIdentity,
  type FriendPresenceState,
} from '../p2p/friendsManager';
import {
  getCachedLocalIp,
  normalizeIp,
  resolveLocalPublicIp,
} from '../p2p/ipResolver';
import { PeerManager } from '../p2p/peerManager';
import type {
  ConnectedPeerInfo,
  ConnectionTransport,
  FileTransferItem,
  NoteItem,
  NoteRecord,
  NotesAppMessage,
  PeerStatus,
  RoomGovernance,
  SignalingMode,
} from '../types';
import {
  buildRoomUrl,
  detectDeviceType,
  formatBytes,
  formatIndex,
  formatSpeed,
  formatTimestamp,
  generateId,
} from '../utils/format';
import {
  decodeHeicPreviewBlob,
  extractEmbeddedMotionVideo,
  getFileStem,
  isHeicFile,
  isMotionClipName,
  isStillImageName,
} from '../utils/livePhoto';
import {
  getOsNotificationPermission,
  isOsNotificationEnabled,
  isOsNotificationSupported,
  requestOsNotificationPermission,
  sendOsNotification,
  setOsNotificationEnabled,
  updateAppUnreadBadge,
} from '../utils/notifications';
import { clearOutbox, enqueueOutbox, loadOutbox } from '../utils/outbox';
import {
  addBannedIpToGovernance,
  clearRoomGovernance,
  createRoomAsOwner,
  isIpBannedInGovernance,
  isRoomOwner,
  loadRoomGovernance,
  removeBannedIpFromGovernance,
  saveRoomGovernance,
} from '../utils/roomGovernance';
import {
  deleteArchivedFile,
  deleteSavedRoom,
  loadArchivedFiles,
  loadRoomTitle,
  notesStorageKey,
  saveFileToArchive,
  saveRoomTitle,
  upsertSavedRoom,
} from '../utils/storage';
import { AmbientToggle } from './AmbientToggle';
import { ArchitecturalField } from './ArchitecturalField';
import { DeleteNoteModal } from './DeleteNoteModal';
import { DeviceIcon } from './DeviceIcon';
import { DriveModal } from './DriveModal';
import { FriendsModal } from './FriendsModal';
import { InstallModal } from './InstallModal';
import { LiveCameraModal } from './LiveCameraModal';
import { LivePhotoPreview } from './LivePhotoPreview';
import { MediaPreviewModal, type PreviewEntry } from './MediaPreviewModal';
import { ReplyIcon } from './ReplyIcon';
import { hasChecklist, hasLinks, NoteBody, toggleChecklistInText } from './NoteBody';
import { RoomAdminModal } from './RoomAdminModal';
import { RoomQrModal } from './RoomQrModal';
import { RoomVaultDrawer } from './RoomVaultDrawer';

interface WorkspaceProps {
  roomCode: string;
  initialSharedText?: string;
  onSwitchRoom?: (roomCode: string, title?: string) => void;
  onLeave: () => void;
}

type MobileTab = 'beam' | 'notes';
type NoteFilter = 'all' | 'pinned' | 'links' | 'tasks';

function hiddenNotesStorageKey(roomCode: string): string {
  return `poyo:hidden-notes:${roomCode.trim().toUpperCase()}`;
}

function loadLocallyHiddenNoteIds(roomCode: string): Set<string> {
  try {
    const raw = localStorage.getItem(hiddenNotesStorageKey(roomCode));
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? new Set(parsed.filter((v): v is string => typeof v === 'string'))
      : new Set();
  } catch {
    return new Set();
  }
}

function saveLocallyHiddenNoteIds(roomCode: string, ids: Set<string>): void {
  try {
    localStorage.setItem(
      hiddenNotesStorageKey(roomCode),
      JSON.stringify(Array.from(ids).slice(-500))
    );
  } catch {
    // Ignore storage quota errors
  }
}

function loadCachedNotes(roomCode: string): NoteItem[] {
  try {
    const raw = localStorage.getItem(notesStorageKey(roomCode));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is NoteItem =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as NoteItem).id === 'string' &&
        typeof (item as NoteItem).text === 'string' &&
        typeof (item as NoteItem).createdAt === 'number'
    );
  } catch {
    return [];
  }
}

async function copyToClipboard(value: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // Fall through to execCommand fallback
  }

  try {
    const el = document.createElement('textarea');
    el.value = value;
    el.style.position = 'fixed';
    el.style.opacity = '0';
    document.body.appendChild(el);
    el.select();
    document.execCommand('copy');
    document.body.removeChild(el);
    return true;
  } catch {
    return false;
  }
}

function isImageMime(mime: string, name: string): boolean {
  if (mime.startsWith('image/')) return true;
  return /\.(png|jpe?g|webp|gif|avif|bmp|svg|heic|heif)$/i.test(name);
}

function isVideoMime(mime: string, name: string): boolean {
  if (mime.startsWith('video/')) return true;
  return /\.(mp4|webm|mov|m4v|ogv|mkv|3gp)$/i.test(name);
}

function isAudioMime(mime: string, name: string): boolean {
  if (mime.startsWith('audio/')) return true;
  return /\.(mp3|wav|m4a|ogg|opus|aac|flac|webm)$/i.test(name) && !isVideoMime(mime, name);
}

function formatDuration(seconds: number): string {
  const mm = String(Math.floor(seconds / 60)).padStart(2, '0');
  const ss = String(seconds % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

function makeScreenshotName(mimeType: string): string {
  const ext = mimeType.includes('jpeg')
    ? 'jpg'
    : mimeType.includes('webp')
      ? 'webp'
      : 'png';
  const d = new Date();
  const stamp = [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map((n) => String(n).padStart(2, '0'))
    .join('');
  return `screenshot-${stamp}.${ext}`;
}

export function Workspace({
  roomCode,
  initialSharedText = '',
  onSwitchRoom,
  onLeave,
}: WorkspaceProps) {
  const localDevice = useMemo(() => detectDeviceType(), []);
  const myIdentity = useMemo(() => getMyIdentity(), []);
  const { isStandalone } = usePwaInstall();

  const [governance, setGovernance] = useState<RoomGovernance | null>(() =>
    loadRoomGovernance(roomCode)
  );
  const [localIp, setLocalIp] = useState<string | null>(() => getCachedLocalIp());
  const [connectedPeers, setConnectedPeers] = useState<ConnectedPeerInfo[]>([]);
  const [adminOpen, setAdminOpen] = useState<boolean>(false);
  const [reconnectNonce, setReconnectNonce] = useState<number>(0);
  const [checkingUnban, setCheckingUnban] = useState<boolean>(false);
  const [unbanStatusNote, setUnbanStatusNote] = useState<string | null>(null);
  const [accessBlock, setAccessBlock] = useState<{
    kind: 'kicked' | 'banned' | 'deleted';
    by?: string;
    ip?: string;
  } | null>(() => {
    const initialGov = loadRoomGovernance(roomCode);
    const cachedIp = getCachedLocalIp();
    if (
      initialGov &&
      !isRoomOwner(initialGov, getMyIdentity().friendId) &&
      isIpBannedInGovernance(initialGov, cachedIp)
    ) {
      return {
        kind: 'banned',
        by: initialGov.ownerName,
        ip: cachedIp ?? undefined,
      };
    }
    return null;
  });

  const [peerStatus, setPeerStatus] = useState<PeerStatus>('waiting');
  const [peerCount, setPeerCount] = useState<number>(0);
  const [transport, setTransport] = useState<ConnectionTransport>('none');
  const [signalingMode, setSignalingMode] = useState<SignalingMode>('ws');
  const [e2eEncrypted, setE2eEncrypted] = useState<boolean>(false);
  const [mobileTab, setMobileTab] = useState<MobileTab>('beam');
  const [diskStreamMode, setDiskStreamMode] = useState<boolean>(false);
  const diskStreamRef = useRef<boolean>(false);
  diskStreamRef.current = diskStreamMode;
  const supportsDiskStream = useMemo(() => isFileSystemSaveSupported(), []);

  const [installOpen, setInstallOpen] = useState<boolean>(false);
  const [driveOpen, setDriveOpen] = useState<boolean>(false);
  const [qrOpen, setQrOpen] = useState<boolean>(false);
  const [vaultOpen, setVaultOpen] = useState<boolean>(false);
  const [friendsOpen, setFriendsOpen] = useState<boolean>(false);
  const [cameraOpen, setCameraOpen] = useState<boolean>(false);
  const [friendPresence, setFriendPresence] = useState<Record<string, FriendPresenceState>>({});
  const [isOffline, setIsOffline] = useState<boolean>(
    () => typeof navigator !== 'undefined' && !navigator.onLine
  );
  const [queuedNoteIds, setQueuedNoteIds] = useState<Set<string>>(
    () => new Set(loadOutbox(roomCode).map((e) => e.id))
  );
  const [embeddedMotionUrls, setEmbeddedMotionUrls] = useState<Record<string, string>>({});
  const [driveConnected, setDriveConnected] = useState<boolean>(() => isDriveConnected());
  const [driveHintReconnect, setDriveHintReconnect] = useState<boolean>(
    () => !isDriveConnected() && wasDriveConnectedPreviously()
  );
  const [driveSyncNonce, setDriveSyncNonce] = useState<number>(0);

  const [roomTitle, setRoomTitle] = useState<string>(() => loadRoomTitle(roomCode));
  const [editingTitle, setEditingTitle] = useState<boolean>(false);
  const [titleDraft, setTitleDraft] = useState<string>('');
  const [soundOn, setSoundOn] = useState<boolean>(() => poyoSound.getState().sfx);
  const [notifyOn, setNotifyOn] = useState<boolean>(() => isOsNotificationEnabled());
  const [notifyPerm, setNotifyPerm] = useState<NotificationPermission | 'unsupported'>(() =>
    getOsNotificationPermission()
  );
  const [activityToast, setActivityToast] = useState<{
    text: string;
    targetTab: MobileTab;
  } | null>(null);
  const [wsPulse, setWsPulse] = useState<number>(0);

  const [transfers, setTransfers] = useState<FileTransferItem[]>([]);
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [pasteBanner, setPasteBanner] = useState<string | null>(null);
  const [previewFileId, setPreviewFileId] = useState<string | null>(null);

  const hasActiveTransfer = transfers.some(
    (t) => t.status === 'transferring' || t.status === 'queued'
  );
  const { isRefreshing, updatePending, refreshApp } = useAppUpdate(hasActiveTransfer);

  const [notes, setNotes] = useState<NoteItem[]>(() => loadCachedNotes(roomCode));
  const [draft, setDraft] = useState<string>(initialSharedText);
  const [noteQuery, setNoteQuery] = useState<string>('');
  const [noteFilter, setNoteFilter] = useState<NoteFilter>('all');
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [editNoteDraft, setEditNoteDraft] = useState<string>('');
  const [replyTarget, setReplyTarget] = useState<{
    parentId: string;
    replyToAuthor: string;
  } | null>(null);
  const [replyDraft, setReplyDraft] = useState<string>('');
  const [expandedThreads, setExpandedThreads] = useState<Set<string>>(() => new Set());
  const [deleteConfirmNote, setDeleteConfirmNote] = useState<NoteItem | null>(null);
  const [copiedNoteId, setCopiedNoteId] = useState<string | null>(null);
  const [copiedRoom, setCopiedRoom] = useState<boolean>(false);
  const [clipboardError, setClipboardError] = useState<boolean>(false);

  const peerRef = useRef<PeerManager | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const transferCounterRef = useRef<number>(0);
  const dragDepthRef = useRef<number>(0);
  const notesRef = useRef<NoteItem[]>(notes);
  const roomTitleRef = useRef<string>(roomTitle);
  const prevStatusRef = useRef<PeerStatus>('waiting');
  const objectUrlsRef = useRef<string[]>([]);
  const fileBlobsRef = useRef<Map<string, Blob>>(new Map());
  const driveLoadedRef = useRef<boolean>(false);
  const unreadCountRef = useRef<number>(0);
  const toastTimerRef = useRef<number | null>(null);
  const locallyHiddenIdsRef = useRef<Set<string>>(loadLocallyHiddenNoteIds(roomCode));
  const governanceRef = useRef<RoomGovernance | null>(governance);
  const localIpRef = useRef<string | null>(localIp);
  const accessBlockRef = useRef(accessBlock);
  const checkingUnbanRef = useRef<boolean>(false);
  const checkingUnbanTimerRef = useRef<number | null>(null);

  notesRef.current = notes;
  roomTitleRef.current = roomTitle;
  governanceRef.current = governance;
  localIpRef.current = localIp;
  accessBlockRef.current = accessBlock;

  const isOwner = isRoomOwner(governance, myIdentity.friendId);

  const canWebShare =
    typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  useEffect(() => {
    return poyoSound.subscribe((s) => setSoundOn(s.sfx));
  }, []);

  // Unlock Web Audio on first tap/click/key (essential for mobile Safari & Android Chrome)
  useEffect(() => {
    const unlock = () => poyoSound.unlockAudio();
    window.addEventListener('pointerdown', unlock, { once: true });
    window.addEventListener('keydown', unlock, { once: true });
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, []);

  // Clear unread badge and restore document title when returning to the app
  useEffect(() => {
    const clearUnread = () => {
      if (document.visibilityState === 'visible') {
        unreadCountRef.current = 0;
        document.title = `poyo · ${roomCode}`;
        updateAppUnreadBadge(0);
      }
    };
    document.title = `poyo · ${roomCode}`;
    document.addEventListener('visibilitychange', clearUnread);
    window.addEventListener('focus', clearUnread);
    return () => {
      document.removeEventListener('visibilitychange', clearUnread);
      window.removeEventListener('focus', clearUnread);
      document.title = 'poyo';
      updateAppUnreadBadge(0);
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      if (checkingUnbanTimerRef.current !== null) {
        window.clearTimeout(checkingUnbanTimerRef.current);
      }
    };
  }, [roomCode]);

  // Resolve local public IP (for peer roster & owner IP kick/ban enforcement)
  useEffect(() => {
    let cancelled = false;
    void resolveLocalPublicIp().then((ip) => {
      if (cancelled) return;
      setLocalIp(ip);
      localIpRef.current = ip;
      peerRef.current?.setLocalProfile({
        friendId: myIdentity.friendId,
        name: getCustomDisplayName(),
        ip,
      });

      const gov = governanceRef.current;
      if (gov && !isRoomOwner(gov, myIdentity.friendId) && isIpBannedInGovernance(gov, ip)) {
        setAccessBlock({ kind: 'banned', by: gov.ownerName, ip });
        peerRef.current?.disconnect();
      }
    });
    return () => {
      cancelled = true;
    };
  }, [myIdentity.friendId]);

  // Keep PeerManager's active banned-IP filter synced with room governance
  useEffect(() => {
    const ips = (governance?.bannedIps ?? []).map((b) => b.ip);
    peerRef.current?.setBannedIps(ips);
  }, [governance]);

  const triggerIncomingAlert = useCallback(
    (kind: 'note' | 'file', summary: string) => {
      // 8-second anti-spam cooldown enforced inside poyoSound.playEvent & sendOsNotification
      poyoSound.playEvent(kind);

      const isHidden = document.visibilityState === 'hidden' || !document.hasFocus();
      if (isHidden) {
        unreadCountRef.current += 1;
        document.title = `(${unreadCountRef.current}) poyo · ${roomCode}`;
        updateAppUnreadBadge(unreadCountRef.current);
        void sendOsNotification({
          title: kind === 'file' ? `poyo · new file (${roomCode})` : `poyo · new note (${roomCode})`,
          body: summary,
          roomCode,
        });
      } else {
        setActivityToast({
          text: kind === 'file' ? `↓ ${summary}` : `↓ ${summary}`,
          targetTab: kind === 'file' ? 'beam' : 'notes',
        });
        if (toastTimerRef.current !== null) {
          window.clearTimeout(toastTimerRef.current);
        }
        toastTimerRef.current = window.setTimeout(() => {
          setActivityToast(null);
        }, 3200);
      }
    },
    [roomCode]
  );

  useEffect(() => {
    return friendsPresence.subscribe(setFriendPresence);
  }, []);

  useEffect(() => {
    const handleOnline = () => {
      setIsOffline(false);
      peerRef.current?.retryConnection();
    };
    const handleOffline = () => setIsOffline(true);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Flush offline outbox automatically as soon as peer connects or signal returns
  useEffect(() => {
    if (isOffline || peerStatus !== 'connected') return;
    const manager = peerRef.current;
    if (!manager) return;
    const pending = loadOutbox(roomCode);
    if (pending.length === 0) return;

    void (async () => {
      for (const entry of pending) {
        await manager.sendNotesAppMessage(entry.message);
      }
      clearOutbox(roomCode);
      setQueuedNoteIds(new Set());
    })();
  }, [isOffline, peerStatus, roomCode]);

  const inspectMotionPhoto = useCallback(
    (id: string, name: string, mimeType: string, blob: Blob) => {
      // 1. Extract embedded MP4/MOV motion clip inside JPEG or single-file HEIC Motion Photos
      void extractEmbeddedMotionVideo(blob, name).then((mp4Blob) => {
        if (!mp4Blob) return;
        const motionUrl = URL.createObjectURL(mp4Blob);
        objectUrlsRef.current.push(motionUrl);
        setEmbeddedMotionUrls((prev) => ({ ...prev, [id]: motionUrl }));
      });

      // 2. For .HEIC/.HEIF files, decode a display-only preview URL so Chrome/Edge/Firefox
      // render crisp previews while the sent/downloaded .HEIC file stays 100% untouched.
      if (isHeicFile(mimeType, name)) {
        void decodeHeicPreviewBlob(blob).then((previewBlob) => {
          if (!previewBlob) return;
          const pUrl = URL.createObjectURL(previewBlob);
          objectUrlsRef.current.push(pUrl);
          setTransfers((prev) =>
            prev.map((item) => (item.id === id ? { ...item, previewUrl: pUrl } : item))
          );
        });
      }
    },
    []
  );

  useEffect(() => {
    return subscribeDriveAuth(() => {
      const connected = isDriveConnected();
      setDriveConnected(connected);
      setDriveHintReconnect(!connected && wasDriveConnectedPreviously());
    });
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(notesStorageKey(roomCode), JSON.stringify(notes));
    } catch {
      // Ignore storage quota errors
    }
  }, [roomCode, notes]);

  // Restore archived files from IndexedDB when re-opening a saved room
  useEffect(() => {
    let cancelled = false;
    void loadArchivedFiles(roomCode).then(({ items, urls, blobs }) => {
      if (cancelled) {
        for (const u of urls) URL.revokeObjectURL(u);
        return;
      }
      if (items.length === 0) return;
      objectUrlsRef.current.push(...urls);
      for (const entry of blobs) {
        fileBlobsRef.current.set(entry.id, entry.blob);
        inspectMotionPhoto(entry.id, entry.name, entry.mimeType, entry.blob);
      }
      setTransfers((prev) => {
        const existingIds = new Set(prev.map((t) => t.id));
        const restored = items.filter((it) => !existingIds.has(it.id));
        const merged = [...restored, ...prev].map((t, i) => ({ ...t, index: i + 1 }));
        transferCounterRef.current = merged.length;
        return merged;
      });
    });

    return () => {
      cancelled = true;
    };
  }, [roomCode, inspectMotionPhoto]);

  // Keep this room saved in the local Saved Rooms index whenever notes, files, or title exist
  useEffect(() => {
    if (notes.length === 0 && transfers.length === 0 && !roomTitle) return;

    const latestNote = notes.find((n) => !n.deletedForEveryone) ?? notes[0];
    const latestFile = transfers[transfers.length - 1];
    const lastPreview = latestNote
      ? latestNote.deletedForEveryone
        ? 'deleted a message'
        : latestNote.text.replace(/\s+/g, ' ').slice(0, 72)
      : latestFile
        ? latestFile.name
        : '';

    upsertSavedRoom({
      roomCode,
      title: roomTitle || undefined,
      lastActiveAt: Date.now(),
      noteCount: notes.length,
      fileCount: transfers.length,
      lastPreview,
    });
  }, [roomCode, roomTitle, notes, transfers]);

  // Restore saved notes, title, and file listing from Google Drive when connected
  useEffect(() => {
    if (!driveConnected) {
      driveLoadedRef.current = false;
      return;
    }

    let cancelled = false;

    void Promise.all([loadDriveNotes(roomCode), listDriveRoomFiles(roomCode)])
      .then(([remotePayload, remoteFiles]) => {
        if (cancelled) return;
        driveLoadedRef.current = true;

        if (remotePayload.roomTitle && !roomTitleRef.current) {
          setRoomTitle(remotePayload.roomTitle);
          saveRoomTitle(roomCode, remotePayload.roomTitle);
        }

        if (remotePayload.notes.length > 0) {
          setNotes((prev) => {
            const byId = new Map<string, NoteItem>();
            for (const n of prev) byId.set(n.id, n);
            for (const rn of remotePayload.notes) {
              if (locallyHiddenIdsRef.current.has(rn.id)) continue;
              const existing = byId.get(rn.id);
              if (!existing) {
                byId.set(rn.id, { ...rn, sender: 'peer' });
              } else if (rn.deletedForEveryone && !existing.deletedForEveryone) {
                byId.set(rn.id, {
                  ...existing,
                  text: '',
                  pinned: false,
                  deletedForEveryone: true,
                  deletedBy: rn.deletedBy,
                  deletedAt: rn.deletedAt,
                  updatedAt: rn.updatedAt ?? rn.deletedAt ?? Date.now(),
                });
              } else if (
                !existing.deletedForEveryone &&
                (rn.updatedAt ?? 0) > (existing.updatedAt ?? 0)
              ) {
                byId.set(rn.id, {
                  ...existing,
                  text: rn.text,
                  updatedAt: rn.updatedAt,
                  pinned: rn.pinned,
                });
              }
            }
            return Array.from(byId.values()).sort((a, b) => b.createdAt - a.createdAt);
          });
        }

        if (remoteFiles.length > 0) {
          setTransfers((prev) => {
            const existingNamesAndSizes = new Set(
              prev.map((t) => `${t.name}::${t.size}`)
            );
            const existingDriveIds = new Set(
              prev.map((t) => t.driveFileId).filter(Boolean)
            );
            const additions: FileTransferItem[] = [];

            for (const rf of remoteFiles) {
              if (
                existingDriveIds.has(rf.id) ||
                existingNamesAndSizes.has(`${rf.name}::${rf.size}`)
              ) {
                continue;
              }
              additions.push({
                id: `drive-${rf.id}`,
                index: 0,
                name: rf.name,
                size: rf.size,
                mimeType: rf.mimeType,
                direction: 'in',
                status: 'complete',
                percent: 100,
                bytesTransferred: rf.size,
                speedMbps: 0,
                driveFileId: rf.id,
                driveSyncState: 'remote',
              });
            }

            if (additions.length === 0) return prev;
            const merged = [...prev, ...additions].map((t, i) => ({
              ...t,
              index: i + 1,
            }));
            transferCounterRef.current = merged.length;
            return merged;
          });
        }
      })
      .catch(() => {
        driveLoadedRef.current = true;
      });

    return () => {
      cancelled = true;
    };
  }, [driveConnected, roomCode, driveSyncNonce]);

  // Debounced auto-backup of notes.json + roomTitle to Google Drive
  useEffect(() => {
    if (!driveConnected || !isDriveAutoSyncEnabled() || !driveLoadedRef.current) return;
    if (notes.length === 0 && !roomTitle) return;

    const timer = window.setTimeout(() => {
      const records: NoteRecord[] = notes.map(
        ({
          id,
          text,
          createdAt,
          updatedAt,
          pinned,
          device,
          senderName,
          parentId,
          replyToAuthor,
          deletedForEveryone,
          deletedBy,
          deletedAt,
        }) => ({
          id,
          text,
          createdAt,
          updatedAt,
          pinned,
          device,
          senderName,
          parentId,
          replyToAuthor,
          deletedForEveryone,
          deletedBy,
          deletedAt,
        })
      );
      void saveDriveNotes(roomCode, records, roomTitle || undefined).catch(() => undefined);
    }, 900);

    return () => window.clearTimeout(timer);
  }, [driveConnected, roomCode, roomTitle, notes]);

  const backupTransferToDrive = useCallback(
    async (id: string, name: string, mimeType: string, blob: Blob) => {
      if (!isDriveConnected()) return;
      setTransfers((prev) =>
        prev.map((t) => (t.id === id ? { ...t, driveSyncState: 'saving' } : t))
      );
      try {
        const driveFileId = await uploadFileToDrive(roomCode, name, mimeType, blob);
        setTransfers((prev) =>
          prev.map((t) =>
            t.id === id ? { ...t, driveFileId, driveSyncState: 'saved' } : t
          )
        );
        // Broadcast cloud handoff so peers behind strict cellular NAT can load directly from Drive
        void peerRef.current?.sendNotesAppMessage({
          type: 'drive-file-shared',
          file: {
            id,
            driveFileId,
            name,
            size: blob.size,
            mimeType,
            device: localDevice,
            senderName: getCustomDisplayName(),
          },
        });
      } catch {
        setTransfers((prev) =>
          prev.map((t) =>
            t.id === id ? { ...t, driveSyncState: undefined } : t
          )
        );
      }
    },
    [roomCode, triggerIncomingAlert]
  );

  const handleFetchFromDrive = async (
    item: FileTransferItem,
    openPreviewKind?: 'image' | 'video'
  ) => {
    if (!item.driveFileId) return;
    setTransfers((prev) =>
      prev.map((t) => (t.id === item.id ? { ...t, driveSyncState: 'loading' } : t))
    );
    try {
      const blob = await downloadDriveFileBlob(item.driveFileId);
      const url = URL.createObjectURL(blob);
      objectUrlsRef.current.push(url);
      fileBlobsRef.current.set(item.id, blob);
      inspectMotionPhoto(item.id, item.name, item.mimeType, blob);
      void saveFileToArchive({
        id: item.id,
        roomCode,
        index: item.index,
        name: item.name,
        size: blob.size || item.size,
        mimeType: item.mimeType,
        direction: item.direction,
        device: item.device,
        blob,
      });

      const updated: FileTransferItem = {
        ...item,
        downloadUrl: url,
        driveSyncState: 'saved',
      };
      setTransfers((prev) => prev.map((t) => (t.id === item.id ? updated : t)));

      if (openPreviewKind) {
        setPreviewFileId(updated.id);
      }
    } catch {
      setTransfers((prev) =>
        prev.map((t) => (t.id === item.id ? { ...t, driveSyncState: 'remote' } : t))
      );
    }
  };

  const handleNotesAppMessage = useCallback(
    (msg: NotesAppMessage) => {
      switch (msg.type) {
        case 'note-add': {
          setNotes((prev) => {
            if (prev.some((n) => n.id === msg.note.id)) return prev;
            const snippet = msg.note.text.replace(/\s+/g, ' ').slice(0, 80);
            if (msg.note.parentId) {
              const replier = msg.note.senderName || 'peer';
              triggerIncomingAlert('note', `${replier} replied: ${snippet}`);
            } else {
              const authorPrefix = msg.note.senderName ? `${msg.note.senderName}: ` : '';
              triggerIncomingAlert('note', `${authorPrefix}${snippet}`);
            }
            return [{ ...msg.note, sender: 'peer' }, ...prev];
          });
          if (msg.note.parentId) {
            const targetParentId = msg.note.parentId;
            setExpandedThreads((prev) => {
              if (prev.has(targetParentId)) return prev;
              const next = new Set(prev);
              next.add(targetParentId);
              return next;
            });
          }
          break;
        }
        case 'note-edit': {
          setNotes((prev) =>
            prev.map((n) =>
              n.id === msg.id
                ? { ...n, text: msg.text, updatedAt: msg.updatedAt }
                : n
            )
          );
          break;
        }
        case 'note-pin': {
          setNotes((prev) =>
            prev.map((n) => (n.id === msg.id ? { ...n, pinned: msg.pinned } : n))
          );
          break;
        }
        case 'note-delete': {
          const deletedAt = msg.deletedAt ?? Date.now();
          setNotes((prev) =>
            prev.map((n) =>
              n.id === msg.id
                ? {
                    ...n,
                    text: '',
                    pinned: false,
                    deletedForEveryone: true,
                    deletedBy: msg.deletedBy,
                    deletedAt,
                    updatedAt: deletedAt,
                  }
                : n
            )
          );
          setEditingNoteId((curr) => (curr === msg.id ? null : curr));
          setReplyTarget((curr) => (curr && curr.parentId === msg.id ? null : curr));
          break;
        }
        case 'room-title': {
          const clean = msg.title.trim().slice(0, 48);
          setRoomTitle(clean);
          saveRoomTitle(roomCode, clean);
          break;
        }
        case 'drive-file-shared': {
          const rf = msg.file;
          setTransfers((prev) => {
            if (
              prev.some(
                (t) =>
                  t.id === rf.id ||
                  t.driveFileId === rf.driveFileId ||
                  (t.name === rf.name && t.size === rf.size)
              )
            ) {
              return prev;
            }
            const fileLabel = rf.senderName ? `${rf.senderName} · ${rf.name}` : rf.name;
            triggerIncomingAlert('file', fileLabel);
            transferCounterRef.current += 1;
            return [
              ...prev,
              {
                id: `drive-${rf.driveFileId}`,
                index: transferCounterRef.current,
                name: rf.name,
                size: rf.size,
                mimeType: rf.mimeType,
                direction: 'in',
                status: 'complete',
                percent: 100,
                bytesTransferred: rf.size,
                speedMbps: 0,
                device: rf.device,
                senderName: rf.senderName,
                driveFileId: rf.driveFileId,
                driveSyncState: 'remote',
              },
            ];
          });
          break;
        }
        case 'notes-sync': {
          if (msg.roomTitle && !roomTitleRef.current) {
            setRoomTitle(msg.roomTitle);
            saveRoomTitle(roomCode, msg.roomTitle);
          }
          setNotes((prev) => {
            const byId = new Map<string, NoteItem>();
            for (const item of prev) {
              byId.set(item.id, item);
            }
            for (const incoming of msg.notes) {
              if (locallyHiddenIdsRef.current.has(incoming.id)) continue;
              const existing = byId.get(incoming.id);
              if (!existing) {
                byId.set(incoming.id, { ...incoming, sender: 'peer' });
              } else if (incoming.deletedForEveryone && !existing.deletedForEveryone) {
                byId.set(incoming.id, {
                  ...existing,
                  text: '',
                  pinned: false,
                  deletedForEveryone: true,
                  deletedBy: incoming.deletedBy,
                  deletedAt: incoming.deletedAt,
                  updatedAt: incoming.updatedAt ?? incoming.deletedAt ?? Date.now(),
                });
              } else if (
                !existing.deletedForEveryone &&
                (incoming.updatedAt ?? 0) > (existing.updatedAt ?? 0)
              ) {
                byId.set(incoming.id, {
                  ...existing,
                  text: incoming.text,
                  updatedAt: incoming.updatedAt,
                  pinned: incoming.pinned,
                });
              }
            }
            return Array.from(byId.values()).sort((a, b) => b.createdAt - a.createdAt);
          });
          break;
        }
        case 'room-governance': {
          const incoming = msg.governance;
          if (!incoming || !incoming.ownerId) break;
          const current = governanceRef.current;
          const iAmCurrentOwner = isRoomOwner(current, myIdentity.friendId);
          const acceptIncoming =
            !current ||
            incoming.ownerId === current.ownerId ||
            (!iAmCurrentOwner && incoming.createdAt <= current.createdAt);

          if (!acceptIncoming) break;

          saveRoomGovernance(incoming);
          setGovernance(incoming);
          governanceRef.current = incoming;

          if (!isRoomOwner(incoming, myIdentity.friendId)) {
            const myIp = localIpRef.current;
            if (isIpBannedInGovernance(incoming, myIp)) {
              if (checkingUnbanTimerRef.current !== null) {
                window.clearTimeout(checkingUnbanTimerRef.current);
                checkingUnbanTimerRef.current = null;
              }
              setCheckingUnban(false);
              checkingUnbanRef.current = false;
              setUnbanStatusNote('still banned by room owner');
              setAccessBlock({
                kind: 'banned',
                by: incoming.ownerName,
                ip: myIp ?? undefined,
              });
              peerRef.current?.disconnect();
            } else if (accessBlockRef.current?.kind === 'banned') {
              if (checkingUnbanTimerRef.current !== null) {
                window.clearTimeout(checkingUnbanTimerRef.current);
                checkingUnbanTimerRef.current = null;
              }
              setCheckingUnban(false);
              checkingUnbanRef.current = false;
              setUnbanStatusNote(null);
              setAccessBlock(null);
            }
          }
          break;
        }
        case 'room-kick': {
          const current = governanceRef.current;
          if (current && msg.ownerId !== current.ownerId) break;
          if (isRoomOwner(current, myIdentity.friendId)) break;

          const myPeerId = peerRef.current?.getLocalPeerId();
          const myIp = localIpRef.current;
          const matchesMe =
            (myPeerId && msg.targetPeerId === myPeerId) ||
            Boolean(msg.targetIp && myIp && normalizeIp(msg.targetIp) === normalizeIp(myIp));

          if (matchesMe) {
            peerRef.current?.disconnect();
            setAccessBlock({
              kind: 'kicked',
              by: msg.kickedBy || current?.ownerName,
              ip: myIp ?? undefined,
            });
          }
          break;
        }
        case 'room-kick-ban': {
          const current = governanceRef.current;
          if (current && msg.ownerId !== current.ownerId) break;

          const normalizedTargetIp = normalizeIp(msg.targetIp);
          if (current && normalizedTargetIp) {
            const updated = addBannedIpToGovernance(current, {
              ip: normalizedTargetIp,
              bannedAt: Date.now(),
            });
            setGovernance(updated);
            governanceRef.current = updated;
          }

          if (isRoomOwner(current, myIdentity.friendId)) break;

          const myPeerId = peerRef.current?.getLocalPeerId();
          const myIp = localIpRef.current;
          const matchesMe =
            (myPeerId && msg.targetPeerId === myPeerId) ||
            Boolean(myIp && normalizedTargetIp && normalizeIp(myIp) === normalizedTargetIp);

          if (matchesMe) {
            if (checkingUnbanTimerRef.current !== null) {
              window.clearTimeout(checkingUnbanTimerRef.current);
              checkingUnbanTimerRef.current = null;
            }
            setCheckingUnban(false);
            checkingUnbanRef.current = false;
            setUnbanStatusNote('still banned by room owner');
            peerRef.current?.disconnect();
            setAccessBlock({
              kind: 'banned',
              by: msg.bannedBy || current?.ownerName,
              ip: myIp ?? normalizedTargetIp,
            });
          }
          break;
        }
        case 'room-delete-all': {
          const current = governanceRef.current;
          if (current && msg.ownerId !== current.ownerId) break;
          peerRef.current?.disconnect();
          setNotes([]);
          setTransfers([]);
          setAdminOpen(false);
          clearOutbox(roomCode);
          clearRoomGovernance(roomCode);
          void deleteSavedRoom(roomCode);
          setAccessBlock({
            kind: 'deleted',
            by: msg.deletedBy || current?.ownerName,
          });
          break;
        }
      }
    },
    [roomCode, triggerIncomingAlert, myIdentity.friendId]
  );

  useEffect(() => {
    // Do not auto-connect if deleted or kicked, or banned unless actively checking unban
    if (
      accessBlockRef.current &&
      !(accessBlockRef.current.kind === 'banned' && checkingUnbanRef.current)
    ) {
      return;
    }

    const manager = new PeerManager(roomCode, {
      onStatusChange: (status, nextTransport, count) => {
        if (prevStatusRef.current !== 'connected' && status === 'connected') {
          poyoSound.playEvent('peer');
          setWsPulse((n) => n + 1);
        }
        prevStatusRef.current = status;
        setPeerStatus(status);
        setTransport(nextTransport);
        setPeerCount(count);
      },
      onSignalingModeChange: (mode) => setSignalingMode(mode),
      onEncryptionChange: (enabled) => setE2eEncrypted(enabled),
      onNotesMessage: handleNotesAppMessage,
      onPeersChange: (peers) => setConnectedPeers(peers),
      onBannedPeerAttempt: (ip, targetPeerId) => {
        const gov = governanceRef.current;
        if (!gov || !isRoomOwner(gov, myIdentity.friendId)) return;
        void manager.sendNotesAppMessage(
          {
            type: 'room-kick-ban',
            ownerId: gov.ownerId,
            targetPeerId,
            targetIp: ip,
            bannedBy: getCustomDisplayName() || gov.ownerName,
          },
          undefined,
          true
        );
        void manager.sendNotesAppMessage({ type: 'room-governance', governance: gov }, undefined, true);
      },
      requestDiskWriter: async (meta) => {
        if (!diskStreamRef.current) return null;
        return promptDiskWritable(meta.name);
      },
      onIncomingFileStart: (meta, viaRelay) => {
        transferCounterRef.current += 1;
        const idx = transferCounterRef.current;
        setTransfers((prev) => [
          ...prev,
          {
            id: meta.id,
            index: idx,
            name: meta.name,
            size: meta.size,
            mimeType: meta.mimeType,
            direction: 'in',
            status: 'transferring',
            percent: 0,
            bytesTransferred: 0,
            speedMbps: 0,
            device: meta.device,
            senderName: meta.senderName,
            sha256: meta.sha256,
            viaRelay,
          },
        ]);
      },
      onIncomingFileProgress: (progress) => {
        setTransfers((prev) =>
          prev.map((item) =>
            item.id === progress.id
              ? {
                  ...item,
                  status: 'transferring',
                  percent: progress.percent,
                  bytesTransferred: progress.bytesTransferred,
                  speedMbps: progress.speedMbps,
                }
              : item
          )
        );
      },
      onIncomingFileComplete: (
        meta,
        downloadUrl,
        speedMbps,
        blob,
        verifiedLossless,
        streamedToDisk,
        viaRelay
      ) => {
        if (downloadUrl) {
          objectUrlsRef.current.push(downloadUrl);
        }
        if (blob) {
          fileBlobsRef.current.set(meta.id, blob);
          inspectMotionPhoto(meta.id, meta.name, meta.mimeType, blob);
          void saveFileToArchive({
            id: meta.id,
            roomCode,
            index: transferCounterRef.current,
            name: meta.name,
            size: meta.size,
            mimeType: meta.mimeType,
            direction: 'in',
            device: meta.device,
            senderName: meta.senderName,
            blob,
          });
        }
        const incomingLabel = meta.senderName ? `${meta.senderName} · ${meta.name}` : meta.name;
        triggerIncomingAlert('file', incomingLabel);
        setWsPulse((n) => n + 1);
        setTransfers((prev) =>
          prev.map((item) =>
            item.id === meta.id
              ? {
                  ...item,
                  status: 'complete',
                  percent: 100,
                  bytesTransferred: meta.size,
                  speedMbps,
                  verifiedLossless,
                  streamedToDisk,
                  viaRelay,
                  downloadUrl,
                }
              : item
          )
        );
        if (blob && isDriveConnected() && isDriveAutoSyncEnabled()) {
          void backupTransferToDrive(meta.id, meta.name, meta.mimeType, blob);
        }
      },
      onIncomingFileError: (id, message) => {
        setTransfers((prev) =>
          prev.map((item) =>
            item.id === id ? { ...item, status: 'error', error: message } : item
          )
        );
      },
      onOutgoingFileProgress: (progress) => {
        setTransfers((prev) =>
          prev.map((item) =>
            item.id === progress.id
              ? {
                  ...item,
                  status: 'transferring',
                  percent: progress.percent,
                  bytesTransferred: progress.bytesTransferred,
                  speedMbps: progress.speedMbps,
                }
              : item
          )
        );
      },
      onOutgoingFileComplete: (id, viaRelay) => {
        poyoSound.playEvent('file');
        setTransfers((prev) =>
          prev.map((item) =>
            item.id === id
              ? {
                  ...item,
                  status: 'complete',
                  percent: 100,
                  bytesTransferred: item.size,
                  viaRelay,
                }
              : item
          )
        );
      },
      onOutgoingFileError: (id, message) => {
        setTransfers((prev) =>
          prev.map((item) =>
            item.id === id ? { ...item, status: 'error', error: message } : item
          )
        );
      },
    });

    peerRef.current = manager;
    manager.setBannedIps((governanceRef.current?.bannedIps ?? []).map((b) => b.ip));
    manager.connect();
    manager.setLocalProfile({
      friendId: myIdentity.friendId,
      name: getCustomDisplayName(),
      ip: localIpRef.current ?? undefined,
    });

    const handleBeforeUnload = () => {
      manager.disconnect();
    };
    window.addEventListener('beforeunload', handleBeforeUnload);

    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      manager.disconnect();
      peerRef.current = null;
      for (const url of objectUrlsRef.current) {
        URL.revokeObjectURL(url);
      }
      objectUrlsRef.current = [];
    };
  }, [
    roomCode,
    reconnectNonce,
    myIdentity.friendId,
    handleNotesAppMessage,
    backupTransferToDrive,
    triggerIncomingAlert,
  ]);

  // Broadcast owner governance (ownerId + banned IPs) whenever peers connect
  useEffect(() => {
    if (!isOwner || !governance || peerStatus !== 'connected') return;
    const manager = peerRef.current;
    if (!manager) return;

    const timer = window.setTimeout(() => {
      void manager.sendNotesAppMessage(
        { type: 'room-governance', governance },
        undefined,
        true
      );
    }, 180);

    return () => window.clearTimeout(timer);
  }, [isOwner, governance, peerStatus, connectedPeers.length]);

  // Sync cached notes & room title once a peer connects
  useEffect(() => {
    if (peerStatus !== 'connected') return;
    const manager = peerRef.current;
    if (!manager) return;
    if (notesRef.current.length === 0 && !roomTitleRef.current) return;

    const payload: NoteRecord[] = notesRef.current.map(
      ({
        id,
        text,
        createdAt,
        updatedAt,
        pinned,
        device,
        senderName,
        parentId,
        replyToAuthor,
        deletedForEveryone,
        deletedBy,
        deletedAt,
      }) => ({
        id,
        text,
        createdAt,
        updatedAt,
        pinned,
        device,
        senderName,
        parentId,
        replyToAuthor,
        deletedForEveryone,
        deletedBy,
        deletedAt,
      })
    );

    const timer = window.setTimeout(() => {
      void manager.sendNotesAppMessage({
        type: 'notes-sync',
        notes: payload,
        roomTitle: roomTitleRef.current || undefined,
      });
    }, 250);

    return () => window.clearTimeout(timer);
  }, [peerStatus, transport]);

  const queueFiles = useCallback(
    (fileList: FileList | File[]) => {
      const files = Array.from(fileList);
      if (files.length === 0) return;

      const queuedItems: Array<{ id: string; file: File }> = [];
      const uiItems: FileTransferItem[] = [];

      for (const file of files) {
        transferCounterRef.current += 1;
        const idx = transferCounterRef.current;
        const id = generateId();
        const localUrl = URL.createObjectURL(file);
        objectUrlsRef.current.push(localUrl);
        fileBlobsRef.current.set(id, file);
        inspectMotionPhoto(id, file.name, file.type || 'application/octet-stream', file);
        void saveFileToArchive({
          id,
          roomCode,
          index: idx,
          name: file.name,
          size: file.size,
          mimeType: file.type || 'application/octet-stream',
          direction: 'out',
          device: localDevice,
          blob: file,
        });
        queuedItems.push({ id, file });
        uiItems.push({
          id,
          index: idx,
          name: file.name,
          size: file.size,
          mimeType: file.type || 'application/octet-stream',
          direction: 'out',
          status: 'queued',
          percent: 0,
          bytesTransferred: 0,
          speedMbps: 0,
          device: localDevice,
          downloadUrl: localUrl,
        });
      }

      setTransfers((prev) => [...prev, ...uiItems]);
      peerRef.current?.enqueueFiles(queuedItems);

      if (isDriveConnected() && isDriveAutoSyncEnabled()) {
        for (const q of queuedItems) {
          void backupTransferToDrive(
            q.id,
            q.file.name,
            q.file.type || 'application/octet-stream',
            q.file
          );
        }
      }
    },
    [localDevice, roomCode, backupTransferToDrive]
  );

  // Global clipboard paste-to-beam for screenshots & copied files (Ctrl+V / Cmd+V)
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const items = event.clipboardData?.items;
      if (!items) return;

      const filesToBeam: File[] = [];
      for (const item of Array.from(items)) {
        if (item.kind === 'file') {
          const rawFile = item.getAsFile();
          if (rawFile) {
            const hasMeaningfulName =
              rawFile.name && rawFile.name !== 'image.png' && rawFile.name !== 'blob';
            const namedFile = hasMeaningfulName
              ? rawFile
              : new File([rawFile], makeScreenshotName(rawFile.type), {
                  type: rawFile.type || 'image/png',
                });
            filesToBeam.push(namedFile);
          }
        }
      }

      if (filesToBeam.length > 0) {
        event.preventDefault();
        queueFiles(filesToBeam);
        setMobileTab('beam');
        setPasteBanner(
          filesToBeam.length === 1
            ? `beaming ${filesToBeam[0].name}`
            : `beaming ${filesToBeam.length} pasted files`
        );
        window.setTimeout(() => setPasteBanner(null), 2200);
      }
    };

    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [queueFiles]);

  const voice = useVoiceRecorder((audioFile) => {
    queueFiles([audioFile]);
  });

  const handleRemoveTransfer = (id: string) => {
    setTransfers((prev) => prev.filter((item) => item.id !== id));
    fileBlobsRef.current.delete(id);
    void deleteArchivedFile(id);
  };

  const handleDownloadAll = () => {
    const downloadable = transfers.filter(
      (t) => t.status === 'complete' && Boolean(t.downloadUrl)
    );
    downloadable.forEach((item, idx) => {
      if (!item.downloadUrl) return;
      window.setTimeout(() => {
        const a = document.createElement('a');
        a.href = item.downloadUrl!;
        a.download = item.name;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      }, idx * 180);
    });
  };

  const handleShareTransfer = async (item: FileTransferItem) => {
    if (!canWebShare) return;
    const blob = fileBlobsRef.current.get(item.id);
    if (!blob) return;
    const file = new File([blob], item.name, {
      type: item.mimeType || 'application/octet-stream',
    });
    try {
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: item.name });
      }
    } catch {
      // Ignore user cancel
    }
  };

  const handleDragEnter = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current += 1;
    setIsDragging(true);
  };

  const handleDragOver = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
  };

  const handleDragLeave = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragging(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      queueFiles(e.dataTransfer.files);
      setMobileTab('beam');
    }
  };

  const handleSaveRoomTitle = () => {
    const clean = titleDraft.trim().slice(0, 48);
    setRoomTitle(clean);
    saveRoomTitle(roomCode, clean);
    setEditingTitle(false);
    void peerRef.current?.sendNotesAppMessage({ type: 'room-title', title: clean });
  };

  const handleSendNote = () => {
    const text = draft.trim();
    if (!text) return;

    const record: NoteRecord = {
      id: generateId(),
      text,
      createdAt: Date.now(),
      pinned: false,
      device: localDevice,
      senderName: getCustomDisplayName(),
    };

    setNotes((prev) => [{ ...record, sender: 'you' }, ...prev]);
    setDraft('');
    poyoSound.playEvent('note');
    const msg: NotesAppMessage = { type: 'note-add', note: record };
    if (isOffline || peerStatus !== 'connected') {
      enqueueOutbox(roomCode, { id: record.id, message: msg, queuedAt: Date.now() });
      setQueuedNoteIds((prev) => new Set(prev).add(record.id));
    }
    void peerRef.current?.sendNotesAppMessage(msg);
  };

  const handleInsertTaskLine = () => {
    setDraft((prev) => {
      if (!prev) return '- [ ] ';
      return prev.endsWith('\n') ? `${prev}- [ ] ` : `${prev}\n- [ ] `;
    });
  };

  const handleComposerKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      handleSendNote();
    }
  };

  const handlePasteClipboard = async () => {
    setClipboardError(false);
    try {
      if (!navigator.clipboard || !navigator.clipboard.readText) {
        setClipboardError(true);
        return;
      }
      const clipText = await navigator.clipboard.readText();
      if (clipText) {
        setDraft((prev) => (prev ? `${prev}\n${clipText}` : clipText));
      }
    } catch {
      setClipboardError(true);
    }
  };

  const handleStartEditNote = (note: NoteItem) => {
    setEditingNoteId(note.id);
    setEditNoteDraft(note.text);
  };

  const handleCommitEditNote = (id: string) => {
    const clean = editNoteDraft.trim();
    if (!clean) return;
    const updatedAt = Date.now();
    setNotes((prev) =>
      prev.map((n) => (n.id === id ? { ...n, text: clean, updatedAt } : n))
    );
    setEditingNoteId(null);
    setEditNoteDraft('');
    void peerRef.current?.sendNotesAppMessage({
      type: 'note-edit',
      id,
      text: clean,
      updatedAt,
    });
  };

  const handleToggleChecklist = (note: NoteItem, lineIndex: number) => {
    const nextText = toggleChecklistInText(note.text, lineIndex);
    if (nextText === note.text) return;
    const updatedAt = Date.now();
    setNotes((prev) =>
      prev.map((n) => (n.id === note.id ? { ...n, text: nextText, updatedAt } : n))
    );
    void peerRef.current?.sendNotesAppMessage({
      type: 'note-edit',
      id: note.id,
      text: nextText,
      updatedAt,
    });
  };

  const handleCopyNote = async (note: NoteItem) => {
    const ok = await copyToClipboard(note.text);
    if (ok) {
      setCopiedNoteId(note.id);
      window.setTimeout(() => {
        setCopiedNoteId((curr) => (curr === note.id ? null : curr));
      }, 1500);
    }
  };

  const handleShareNote = async (note: NoteItem) => {
    if (!canWebShare) return;
    try {
      await navigator.share({ text: note.text });
    } catch {
      // Ignore cancel
    }
  };

  const handleTogglePin = (note: NoteItem) => {
    const nextPinned = !note.pinned;
    setNotes((prev) =>
      prev.map((n) => (n.id === note.id ? { ...n, pinned: nextPinned } : n))
    );
    void peerRef.current?.sendNotesAppMessage({
      type: 'note-pin',
      id: note.id,
      pinned: nextPinned,
    });
  };

  const handleStartReply = (note: NoteItem) => {
    const rootParentId = note.parentId ?? note.id;
    const replyToAuthor =
      note.sender === 'you'
        ? getCustomDisplayName() || 'you'
        : note.senderName || 'peer';

    setReplyTarget((curr) =>
      curr && curr.parentId === rootParentId && curr.replyToAuthor === replyToAuthor
        ? null
        : { parentId: rootParentId, replyToAuthor }
    );
    setReplyDraft('');
    setExpandedThreads((prev) => {
      if (prev.has(rootParentId)) return prev;
      const next = new Set(prev);
      next.add(rootParentId);
      return next;
    });
  };

  const handleSendReply = () => {
    if (!replyTarget) return;
    const text = replyDraft.trim();
    if (!text) return;

    const record: NoteRecord = {
      id: generateId(),
      text,
      createdAt: Date.now(),
      pinned: false,
      device: localDevice,
      senderName: getCustomDisplayName(),
      parentId: replyTarget.parentId,
      replyToAuthor: replyTarget.replyToAuthor,
    };

    setNotes((prev) => [{ ...record, sender: 'you' }, ...prev]);
    setReplyDraft('');
    setReplyTarget(null);
    poyoSound.playEvent('note');
    const msg: NotesAppMessage = { type: 'note-add', note: record };
    if (isOffline || peerStatus !== 'connected') {
      enqueueOutbox(roomCode, { id: record.id, message: msg, queuedAt: Date.now() });
      setQueuedNoteIds((prev) => new Set(prev).add(record.id));
    }
    void peerRef.current?.sendNotesAppMessage(msg);
  };

  const handleToggleThreadExpanded = (parentId: string) => {
    setExpandedThreads((prev) => {
      const next = new Set(prev);
      if (next.has(parentId)) {
        next.delete(parentId);
      } else {
        next.add(parentId);
      }
      return next;
    });
  };

  const handleDeleteForSelf = (note: NoteItem) => {
    locallyHiddenIdsRef.current.add(note.id);
    saveLocallyHiddenNoteIds(roomCode, locallyHiddenIdsRef.current);
    setNotes((prev) => prev.filter((n) => n.id !== note.id));
    setEditingNoteId((curr) => (curr === note.id ? null : curr));
    setReplyTarget((curr) => (curr && curr.parentId === note.id ? null : curr));
    setDeleteConfirmNote(null);
  };

  const handleDeleteForEveryone = (note: NoteItem) => {
    const deletedAt = Date.now();
    const deletedBy = getCustomDisplayName();
    setNotes((prev) =>
      prev.map((n) =>
        n.id === note.id
          ? {
              ...n,
              text: '',
              pinned: false,
              deletedForEveryone: true,
              deletedBy,
              deletedAt,
              updatedAt: deletedAt,
            }
          : n
      )
    );
    setEditingNoteId((curr) => (curr === note.id ? null : curr));
    setReplyTarget((curr) => (curr && curr.parentId === note.id ? null : curr));
    setDeleteConfirmNote(null);

    const msg: NotesAppMessage = {
      type: 'note-delete',
      id: note.id,
      deletedBy,
      deletedAt,
    };
    if (isOffline || peerStatus !== 'connected') {
      enqueueOutbox(roomCode, {
        id: `del-${note.id}`,
        message: msg,
        queuedAt: deletedAt,
      });
    }
    void peerRef.current?.sendNotesAppMessage(msg);
  };

  const handleRequestDeleteNote = (note: NoteItem) => {
    if (note.deletedForEveryone) {
      handleDeleteForSelf(note);
      return;
    }
    setDeleteConfirmNote(note);
  };

  const handleExportMarkdown = () => {
    if (notes.length === 0) return;
    const header = `# poyo · ${roomCode}${roomTitle ? ` — ${roomTitle}` : ''}\n\n`;
    const byId = new Map(notes.map((n) => [n.id, n]));
    const repliesMap = new Map<string, NoteItem[]>();
    const topLevel: NoteItem[] = [];

    for (const n of notes) {
      if (n.parentId && byId.has(n.parentId)) {
        const list = repliesMap.get(n.parentId) ?? [];
        list.push(n);
        repliesMap.set(n.parentId, list);
      } else {
        topLevel.push(n);
      }
    }

    const body = [...topLevel]
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((n) => {
        const ts = new Date(n.createdAt).toLocaleString();
        const dev = n.device ? ` (${n.device})` : '';
        const pin = n.pinned ? ' [pinned]' : '';
        const author = n.sender === 'you' ? 'you' : n.senderName || 'peer';
        const content = n.deletedForEveryone ? '*(deleted a message)*' : n.text;
        let block = `### ${ts} · ${author}${dev}${pin}\n\n${content}\n`;

        const replies = (repliesMap.get(n.id) ?? []).sort(
          (a, b) => a.createdAt - b.createdAt
        );
        if (replies.length > 0) {
          const replyLines = replies
            .map((r) => {
              const rTs = new Date(r.createdAt).toLocaleString();
              const rDev = r.device ? ` (${r.device})` : '';
              const rAuthor = r.sender === 'you' ? 'you' : r.senderName || 'peer';
              const rContent = r.deletedForEveryone ? '*(deleted a message)*' : r.text;
              const quotedText = rContent
                .split('\n')
                .map((line) => `> ${line}`)
                .join('\n');
              return `> ↳ **${rAuthor}**${rDev} · ${rTs}\n${quotedText}`;
            })
            .join('\n>\n');
          block += `\n${replyLines}\n`;
        }
        return block;
      })
      .join('\n---\n\n');

    const blob = new Blob([header + body], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `poyo-${roomCode.toLowerCase()}.md`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleClaimOwnership = () => {
    if (governance) return;
    const created = createRoomAsOwner(roomCode);
    setGovernance(created);
    governanceRef.current = created;
    void peerRef.current?.sendNotesAppMessage(
      { type: 'room-governance', governance: created },
      undefined,
      true
    );
  };

  const handleKickPeer = (peer: ConnectedPeerInfo) => {
    if (!isOwner || !governance) return;
    void peerRef.current?.sendNotesAppMessage(
      {
        type: 'room-kick',
        ownerId: governance.ownerId,
        targetPeerId: peer.peerId,
        targetIp: peer.ip,
        kickedBy: getCustomDisplayName() || governance.ownerName,
      },
      undefined,
      true
    );
    window.setTimeout(() => {
      peerRef.current?.kickPeer(peer.peerId);
    }, 140);
  };

  const handleBanPeerIp = (peer: ConnectedPeerInfo) => {
    if (!isOwner || !governance || !peer.ip) return;
    const next = addBannedIpToGovernance(governance, {
      ip: peer.ip,
      peerName: peer.name,
      device: peer.device,
      bannedAt: Date.now(),
    });
    setGovernance(next);
    governanceRef.current = next;

    void peerRef.current?.sendNotesAppMessage(
      {
        type: 'room-kick-ban',
        ownerId: next.ownerId,
        targetPeerId: peer.peerId,
        targetIp: peer.ip,
        bannedBy: getCustomDisplayName() || next.ownerName,
      },
      undefined,
      true
    );
    void peerRef.current?.sendNotesAppMessage(
      { type: 'room-governance', governance: next },
      undefined,
      true
    );

    window.setTimeout(() => {
      peerRef.current?.kickPeer(peer.peerId, peer.ip);
    }, 160);
  };

  const handleManualBanIp = (ip: string) => {
    if (!isOwner || !governance) return;
    const clean = normalizeIp(ip);
    if (!clean) return;
    const matchingPeer = connectedPeers.find(
      (p) => p.ip && normalizeIp(p.ip) === clean
    );
    const next = addBannedIpToGovernance(governance, {
      ip: clean,
      peerName: matchingPeer?.name,
      device: matchingPeer?.device,
      bannedAt: Date.now(),
    });
    setGovernance(next);
    governanceRef.current = next;

    void peerRef.current?.sendNotesAppMessage(
      {
        type: 'room-kick-ban',
        ownerId: next.ownerId,
        targetPeerId: matchingPeer?.peerId,
        targetIp: clean,
        bannedBy: getCustomDisplayName() || next.ownerName,
      },
      undefined,
      true
    );
    void peerRef.current?.sendNotesAppMessage(
      { type: 'room-governance', governance: next },
      undefined,
      true
    );

    window.setTimeout(() => {
      peerRef.current?.setBannedIps(next.bannedIps.map((b) => b.ip));
    }, 160);
  };

  const handleUnbanIp = (ip: string) => {
    if (!isOwner || !governance) return;
    const next = removeBannedIpFromGovernance(governance, ip);
    setGovernance(next);
    governanceRef.current = next;
    peerRef.current?.unbanIp(ip);
    void peerRef.current?.sendNotesAppMessage(
      { type: 'room-governance', governance: next },
      undefined,
      true
    );
  };

  const handleDeleteRoomForEveryone = () => {
    if (!isOwner || !governance) return;
    const deletedAt = Date.now();
    void peerRef.current?.sendNotesAppMessage(
      {
        type: 'room-delete-all',
        ownerId: governance.ownerId,
        deletedBy: getCustomDisplayName() || governance.ownerName,
        deletedAt,
      },
      undefined,
      true
    );

    window.setTimeout(() => {
      peerRef.current?.disconnect();
      clearOutbox(roomCode);
      clearRoomGovernance(roomCode);
      setAdminOpen(false);
      void deleteSavedRoom(roomCode).finally(() => {
        onLeave();
      });
    }, 320);
  };

  const handleRejoinAfterKick = () => {
    setAccessBlock(null);
    setUnbanStatusNote(null);
    setReconnectNonce((n) => n + 1);
  };

  const handleCheckIfUnbanned = () => {
    setUnbanStatusNote(null);
    setCheckingUnban(true);
    checkingUnbanRef.current = true;
    setReconnectNonce((n) => n + 1);
    if (checkingUnbanTimerRef.current !== null) {
      window.clearTimeout(checkingUnbanTimerRef.current);
    }
    checkingUnbanTimerRef.current = window.setTimeout(() => {
      checkingUnbanTimerRef.current = null;
      setCheckingUnban(false);
      checkingUnbanRef.current = false;
      if (accessBlockRef.current?.kind === 'banned') {
        peerRef.current?.disconnect();
        setUnbanStatusNote('no unban confirmation yet · owner may be offline or ip still banned');
      }
    }, 4000);
  };

  const handleCopyRoomLink = async () => {
    const ok = await copyToClipboard(buildRoomUrl(roomCode));
    if (ok) {
      setCopiedRoom(true);
      window.setTimeout(() => setCopiedRoom(false), 1500);
    }
  };

  const handleToggleSound = () => {
    const next = poyoSound.toggleSfx();
    setSoundOn(next);
  };

  const handleToggleNotify = async () => {
    if (!isOsNotificationSupported()) return;
    if (notifyOn) {
      setOsNotificationEnabled(false);
      setNotifyOn(false);
      return;
    }
    const granted = await requestOsNotificationPermission();
    setNotifyPerm(getOsNotificationPermission());
    setNotifyOn(granted);
    if (granted) {
      poyoSound.playEvent('note', true);
    }
  };

  const downloadableCount = useMemo(
    () => transfers.filter((t) => t.status === 'complete' && Boolean(t.downloadUrl)).length,
    [transfers]
  );

  // Always newest-first so latest beamed files & screenshots appear at the top (01 at bottom)
  const newestTransfers = useMemo(() => [...transfers].reverse(), [transfers]);

  // Detect paired iOS / Live Camera Live Photos (matching stem: photo.jpg + photo.mov/.webm)
  const livePhotoPairMap = useMemo(() => {
    const motionByStem = new Map<string, FileTransferItem>();
    for (const item of transfers) {
      if (item.downloadUrl && isMotionClipName(item.mimeType, item.name)) {
        motionByStem.set(getFileStem(item.name), item);
      }
    }
    const pairedMotionForStill = new Map<string, FileTransferItem>();
    for (const item of transfers) {
      if (item.downloadUrl && isStillImageName(item.mimeType, item.name)) {
        const companion = motionByStem.get(getFileStem(item.name));
        if (companion && companion.id !== item.id) {
          pairedMotionForStill.set(item.id, companion);
        }
      }
    }
    return pairedMotionForStill;
  }, [transfers]);

  const onlineFriendsCount = Object.values(friendPresence).filter((p) => p.online).length;

  const previewEntries = useMemo<PreviewEntry[]>(() => {
    const out: PreviewEntry[] = [];
    for (const item of newestTransfers) {
      if (!item.downloadUrl) continue;
      if (isImageMime(item.mimeType, item.name)) {
        const pairedMotion = livePhotoPairMap.get(item.id);
        const motionUrl = embeddedMotionUrls[item.id] ?? pairedMotion?.downloadUrl;
        out.push({ item, kind: 'image', motionUrl });
      } else if (isVideoMime(item.mimeType, item.name)) {
        out.push({ item, kind: 'video' });
      }
    }
    return out;
  }, [newestTransfers, livePhotoPairMap, embeddedMotionUrls]);

  const activePreviewIndex = useMemo(() => {
    if (!previewFileId) return -1;
    return previewEntries.findIndex((entry) => entry.item.id === previewFileId);
  }, [previewEntries, previewFileId]);

  const hasActiveNoteFilter = noteFilter !== 'all' || noteQuery.trim().length > 0;

  const threadedNotes = useMemo(() => {
    const q = noteQuery.trim().toLowerCase();
    const matchesNote = (note: NoteItem) => {
      if (note.deletedForEveryone) return false;
      if (noteFilter === 'pinned' && !note.pinned) return false;
      if (noteFilter === 'links' && !hasLinks(note.text)) return false;
      if (noteFilter === 'tasks' && !hasChecklist(note.text)) return false;
      if (q) {
        const textMatch = note.text.toLowerCase().includes(q);
        const authorMatch = (note.senderName ?? '').toLowerCase().includes(q);
        if (!textMatch && !authorMatch) return false;
      }
      return true;
    };

    const byId = new Map<string, NoteItem>();
    for (const n of notes) byId.set(n.id, n);

    const repliesByParent = new Map<string, NoteItem[]>();
    const topLevel: Array<{ note: NoteItem; isOrphanReply: boolean }> = [];

    for (const n of notes) {
      if (n.parentId && byId.has(n.parentId)) {
        const list = repliesByParent.get(n.parentId) ?? [];
        list.push(n);
        repliesByParent.set(n.parentId, list);
      } else {
        topLevel.push({ note: n, isOrphanReply: Boolean(n.parentId) });
      }
    }

    const result: Array<{
      note: NoteItem;
      replies: NoteItem[];
      isOrphanReply: boolean;
    }> = [];

    for (const entry of topLevel) {
      const allReplies = (repliesByParent.get(entry.note.id) ?? []).sort(
        (a, b) => a.createdAt - b.createdAt
      );
      if (!hasActiveNoteFilter) {
        result.push({
          note: entry.note,
          replies: allReplies,
          isOrphanReply: entry.isOrphanReply,
        });
        continue;
      }

      const parentMatches = matchesNote(entry.note);
      const matchingReplies = allReplies.filter(matchesNote);
      if (parentMatches || matchingReplies.length > 0) {
        result.push({
          note: entry.note,
          replies: parentMatches ? allReplies : matchingReplies,
          isOrphanReply: entry.isOrphanReply,
        });
      }
    }

    return result.sort((a, b) => {
      if (a.note.pinned !== b.note.pinned) return a.note.pinned ? -1 : 1;
      return b.note.createdAt - a.note.createdAt;
    });
  }, [notes, noteFilter, noteQuery, hasActiveNoteFilter]);

  if (accessBlock) {
    return (
      <div className="relative h-dvh flex flex-col items-center justify-center bg-[#fcfcfb] text-[#141413] p-6">
        <ArchitecturalField variant="workspace" pulseNonce={wsPulse} />
        <div className="relative z-10 w-full max-w-md border border-[#141413] bg-[#fcfcfb]">
          <div className="h-11 px-5 border-b border-[#141413] flex items-center justify-between font-mono text-xs">
            <span>poyo / {roomCode}</span>
            <span className="text-[#6b6b66]">
              {accessBlock.kind === 'deleted'
                ? 'room deleted'
                : accessBlock.kind === 'banned'
                  ? 'ip banned'
                  : 'kicked'}
            </span>
          </div>

          <div className="p-6 space-y-3">
            <h1 className="font-sans text-lg font-medium lowercase tracking-tight">
              {accessBlock.kind === 'deleted'
                ? 'conversation deleted for everyone'
                : accessBlock.kind === 'banned'
                  ? 'your ip is banned from this room'
                  : 'you were kicked from this room'}
            </h1>
            <p className="font-mono text-xs text-[#6b6b66] leading-relaxed">
              {accessBlock.kind === 'deleted'
                ? `${accessBlock.by || 'the room owner'} permanently deleted room ${roomCode} and cleared its notes and files for all peers.`
                : accessBlock.kind === 'banned'
                  ? `${accessBlock.by || 'the room owner'} banned your ip${accessBlock.ip ? ` (${accessBlock.ip})` : ''} from joining room ${roomCode}.`
                  : `${accessBlock.by || 'the room owner'} removed you from room ${roomCode}.`}
            </p>
            {unbanStatusNote && (
              <p className="font-mono text-[11px] text-[#141413] pt-1">
                {unbanStatusNote}
              </p>
            )}
          </div>

          <div className="px-6 py-4 border-t border-[rgba(20,20,19,0.2)] flex flex-wrap items-center justify-end gap-3 font-mono text-xs">
            {accessBlock.kind === 'kicked' && (
              <button
                type="button"
                onClick={handleRejoinAfterKick}
                className="h-9 px-4 border border-[#141413] text-[#141413] hover:bg-[#141413]/5 cursor-pointer"
              >
                rejoin room
              </button>
            )}
            {accessBlock.kind === 'banned' && (
              <button
                type="button"
                onClick={handleCheckIfUnbanned}
                disabled={checkingUnban}
                className="h-9 px-4 border border-[#141413] text-[#141413] hover:bg-[#141413]/5 cursor-pointer disabled:opacity-50"
              >
                {checkingUnban ? 'checking…' : 'check if unbanned'}
              </button>
            )}
            <button
              type="button"
              onClick={onLeave}
              className="h-9 px-4 bg-[#141413] text-[#fcfcfb] hover:bg-[#141413]/90 cursor-pointer"
            >
              back to poyo
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className="relative h-dvh flex flex-col bg-[#fcfcfb] text-[#141413] overflow-hidden"
    >
      <ArchitecturalField variant="workspace" pulseNonce={wsPulse} />

      {/* Top Strip: Fixed 48px height, bottom 1px hairline */}
      <header className="relative z-10 h-12 shrink-0 border-b border-[#141413] bg-[#fcfcfb]/90 px-4 md:px-6 grid grid-cols-3 items-center">
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-sans font-medium text-base lowercase tracking-[-0.03em] select-none shrink-0">
            poyo
          </span>
          <span className="text-[rgba(20,20,19,0.25)] select-none">/</span>
          <button
            type="button"
            onClick={() => void handleCopyRoomLink()}
            title="Copy room share link"
            className="font-mono text-xs tabular tracking-wider text-[#141413] hover:underline underline-offset-4 cursor-pointer truncate"
          >
            {copiedRoom ? 'copied' : roomCode}
          </button>
          <button
            type="button"
            onClick={() => setQrOpen(true)}
            title="Show QR code to pair another device"
            className="font-mono text-[11px] text-[#6b6b66] hover:text-[#141413] underline underline-offset-4 cursor-pointer shrink-0"
          >
            qr
          </button>
          <button
            type="button"
            onClick={() => setVaultOpen(true)}
            title="View room media, files, links, and pinned notes"
            className="font-mono text-[11px] text-[#6b6b66] hover:text-[#141413] underline underline-offset-4 cursor-pointer shrink-0"
          >
            media
          </button>
          <button
            type="button"
            onClick={() => setAdminOpen(true)}
            title={
              isOwner
                ? 'Room owner controls · manage peers, kick/ban IPs, or delete room'
                : 'View room owner & connected peers'
            }
            className={`font-mono text-[11px] underline underline-offset-4 cursor-pointer shrink-0 ${
              isOwner
                ? 'text-[#141413] hover:opacity-70'
                : 'text-[#6b6b66] hover:text-[#141413]'
            }`}
          >
            {isOwner ? 'owner' : 'room'}
          </button>
        </div>

        <div className="flex items-center justify-center">
          {peerStatus === 'connected' ? (
            <button
              type="button"
              onClick={() => setAdminOpen(true)}
              className="font-mono text-xs tabular flex items-center gap-1.5 cursor-pointer hover:underline underline-offset-4"
              title={
                transport === 'p2p'
                  ? e2eEncrypted
                    ? 'Direct P2P · AES-GCM 256-bit E2E · click for peers & room controls'
                    : 'Direct P2P · WebRTC DTLS · click for peers & room controls'
                  : 'Encrypted relay active · click for peers & room controls'
              }
            >
              <span className="text-[#d9381e] leading-none">■</span>
              <span className="text-[#141413]">
                {peerCount <= 1 ? '1 peer' : `${peerCount} peers`}
              </span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => peerRef.current?.retryConnection()}
              className="font-mono text-xs tabular text-[#6b6b66] hover:text-[#141413] flex items-center gap-1.5 cursor-pointer"
              title={
                signalingMode === 'relay'
                  ? 'Zero-server WSS relay active · click to re-ping room'
                  : signalingMode === 'local'
                    ? 'Local BroadcastChannel active · click to retry'
                    : 'Signaling server connected · click to re-ping'
              }
            >
              <span className="leading-none">□</span>
              <span>{peerStatus === 'connecting' ? 'connecting' : 'waiting'}</span>
            </button>
          )}
        </div>

        <div className="flex items-center justify-end gap-2.5 md:gap-4">
          <div className="hidden md:flex items-center">
            <AmbientToggle compact />
          </div>
          <button
            type="button"
            onClick={() => setFriendsOpen(true)}
            className="hidden sm:inline-flex items-center gap-1 font-mono text-xs text-[#6b6b66] hover:text-[#141413] underline underline-offset-4 cursor-pointer"
            title="Friends & live mobile/desktop online status"
          >
            {onlineFriendsCount > 0 && (
              <span className="text-[#d9381e] leading-none" aria-hidden="true">■</span>
            )}
            <span>
              {onlineFriendsCount > 0 ? `friends (${onlineFriendsCount})` : 'friends'}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setDriveOpen(true)}
            className="font-mono text-xs text-[#6b6b66] hover:text-[#141413] underline underline-offset-4 cursor-pointer"
            title="Google Drive cloud backup"
          >
            {driveConnected
              ? 'drive ✓'
              : driveHintReconnect
                ? 'drive!'
                : 'drive'}
          </button>
          <button
            type="button"
            onClick={refreshApp}
            disabled={isRefreshing}
            title={
              updatePending
                ? 'New version ready — click to update'
                : 'Check for updates and refresh'
            }
            aria-label="Refresh app"
            className="font-mono text-xs text-[#6b6b66] hover:text-[#141413] underline underline-offset-4 cursor-pointer disabled:opacity-40"
          >
            {isRefreshing ? (
              '…'
            ) : updatePending ? (
              'update ↻'
            ) : (
              <>
                <span className="hidden lg:inline">refresh </span>
                <span aria-hidden="true">↻</span>
              </>
            )}
          </button>
          {!isStandalone && (
            <button
              type="button"
              onClick={() => setInstallOpen(true)}
              className="hidden sm:inline font-mono text-xs text-[#6b6b66] hover:text-[#141413] underline underline-offset-4 cursor-pointer"
              title="Install poyo on mobile or desktop"
            >
              install
            </button>
          )}
          <button
            type="button"
            onClick={onLeave}
            className="font-mono text-xs text-[#141413] hover:underline underline-offset-4 cursor-pointer"
          >
            leave
          </button>
        </div>
      </header>

      {/* Offline Outbox Banner */}
      {isOffline && (
        <div className="relative z-10 shrink-0 border-b border-[#141413] bg-[#fcfcfb] px-4 md:px-6 py-1.5 flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-[#141413]">
          <span>
            □ offline · notes &amp; files queue locally and auto-send on signal
          </span>
          <button
            type="button"
            onClick={() => setQrOpen(true)}
            className="underline underline-offset-4 cursor-pointer"
          >
            offline hotspot qr →
          </button>
        </div>
      )}

      {/* Mobile Tab Bar */}
      <nav
        aria-label="Workspace panels"
        className="relative z-10 md:hidden h-10 shrink-0 grid grid-cols-2 border-b border-[#141413] bg-[#fcfcfb]/95"
      >
        <button
          type="button"
          onClick={() => setMobileTab('beam')}
          className={`font-mono text-xs flex items-center justify-center gap-2 border-r border-[#141413] cursor-pointer ${
            mobileTab === 'beam'
              ? 'bg-[#141413] text-[#fcfcfb]'
              : 'bg-[#fcfcfb] text-[#6b6b66]'
          }`}
        >
          <span className="tabular">01</span>
          <span>beam</span>
          {transfers.length > 0 && (
            <span className="tabular opacity-70">({transfers.length})</span>
          )}
        </button>
        <button
          type="button"
          onClick={() => setMobileTab('notes')}
          className={`font-mono text-xs flex items-center justify-center gap-2 cursor-pointer ${
            mobileTab === 'notes'
              ? 'bg-[#141413] text-[#fcfcfb]'
              : 'bg-[#fcfcfb] text-[#6b6b66]'
          }`}
        >
          <span className="tabular">02</span>
          <span>notes</span>
          {notes.length > 0 && (
            <span className="tabular opacity-70">({notes.length})</span>
          )}
        </button>
      </nav>

      {/* Two-Column Architectural Grid */}
      <main className="relative z-10 flex-1 min-h-0 grid grid-cols-1 md:grid-cols-2">
        {/* Column 01: beam */}
        <section
          className={`${
            mobileTab === 'beam' ? 'flex' : 'hidden'
          } md:flex flex-col min-h-0 md:border-r md:border-[#141413] transition-colors ${
            isDragging ? 'bg-[#141413]/[0.06]' : 'bg-[#fcfcfb]/82'
          }`}
        >
          {/* Beam Header Strip */}
          <div className="flex h-10 shrink-0 items-center justify-between px-4 md:px-6 border-b border-[#141413]">
            <div className="flex items-baseline gap-2.5">
              <span className="font-mono text-xs tabular text-[#6b6b66]">01</span>
              <h2 className="font-sans text-sm font-medium lowercase tracking-tight">
                beam
              </h2>
              <span className="hidden sm:inline font-mono text-[11px] tabular text-[#6b6b66]">
                {transfers.length > 0 ? `· ${formatIndex(transfers.length)} lossless` : '· lossless'}
              </span>
            </div>

            <div className="flex items-center gap-3.5 font-mono text-[11px]">
              {supportsDiskStream && (
                <button
                  type="button"
                  onClick={() => setDiskStreamMode((v) => !v)}
                  title="Stream large incoming files straight to disk via File System Access API (zero RAM spikes)"
                  className={`hidden sm:inline cursor-pointer ${
                    diskStreamMode
                      ? 'text-[#141413] underline underline-offset-4'
                      : 'text-[#6b6b66] hover:text-[#141413]'
                  }`}
                >
                  {diskStreamMode ? 'disk stream: on' : 'disk stream'}
                </button>
              )}
              <button
                type="button"
                onClick={() => setCameraOpen(true)}
                title="Capture a photo or 2.5s Live Photo directly"
                className="text-[#6b6b66] hover:text-[#141413] underline underline-offset-4 cursor-pointer"
              >
                live cam
              </button>
              {voice.isSupported &&
                (voice.isRecording ? (
                  <div className="flex items-center gap-2.5">
                    <span className="tabular flex items-center gap-1.5 text-[#141413]">
                      <span className="text-[#d9381e]">■</span>
                      <span>{formatDuration(voice.elapsedSec)}</span>
                    </span>
                    <button
                      type="button"
                      onClick={voice.stopRecording}
                      className="text-[#141413] underline underline-offset-4 cursor-pointer"
                    >
                      send voice
                    </button>
                    <button
                      type="button"
                      onClick={voice.cancelRecording}
                      className="text-[#6b6b66] hover:text-[#141413] cursor-pointer"
                    >
                      ×
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => void voice.startRecording()}
                    title="Record a lossless voice memo and beam it"
                    className="text-[#6b6b66] hover:text-[#141413] underline underline-offset-4 cursor-pointer"
                  >
                    rec voice
                  </button>
                ))}

              {downloadableCount >= 2 && (
                <button
                  type="button"
                  onClick={handleDownloadAll}
                  className="text-[#141413] underline underline-offset-4 hover:opacity-70 cursor-pointer"
                >
                  download all
                </button>
              )}
            </div>
          </div>

          {voice.error && (
            <div className="shrink-0 px-4 md:px-6 py-1.5 border-b border-[rgba(20,20,19,0.2)] font-mono text-[11px] text-[#6b6b66]">
              {voice.error}
            </div>
          )}

          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files) {
                queueFiles(e.target.files);
                e.target.value = '';
              }
            }}
          />

          {/* Open edge-to-edge drop zone */}
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className={`w-full shrink-0 border-b border-[#141413] px-6 text-center cursor-pointer hover:bg-[#141413]/[0.03] focus:outline-none ${
              transfers.length === 0
                ? 'flex-1 flex flex-col items-center justify-center'
                : 'py-8'
            }`}
          >
            <span className="font-mono text-xs text-[#141413] tracking-tight">
              {pasteBanner
                ? pasteBanner
                : isDragging
                  ? 'release anywhere to beam'
                  : 'drop files, click to select, or paste screenshot (ctrl+v)'}
            </span>
            <span className="mt-2 block font-mono text-[11px] text-[#6b6b66]">
              {transport === 'p2p'
                ? 'bit-for-bit original quality · sha-256 verified'
                : peerStatus === 'connected'
                  ? 'linking direct p2p channel for lossless files…'
                  : 'waiting for peer · files queue & save locally'}
            </span>
          </button>

          {/* Newest-first transfer list (latest on top, 01 on bottom) */}
          {newestTransfers.length > 0 && (
            <div className="flex-1 min-h-0 overflow-y-auto">
              <ul>
                {newestTransfers.map((item) => {
                  const isActive = item.status === 'transferring' || item.status === 'queued';
                  const hasMediaUrl = Boolean(item.downloadUrl);
                  const isImage = hasMediaUrl && isImageMime(item.mimeType, item.name);
                  const isVideo = hasMediaUrl && isVideoMime(item.mimeType, item.name);
                  const isAudio = hasMediaUrl && isAudioMime(item.mimeType, item.name);
                  const mediaKind: 'image' | 'video' | null = isImage
                    ? 'image'
                    : isVideo
                      ? 'video'
                      : null;

                  return (
                    <li
                      key={item.id}
                      className="px-4 md:px-6 py-3.5 border-b border-[rgba(20,20,19,0.2)]"
                    >
                      <div className="flex items-center justify-between gap-4">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className="font-mono text-xs tabular text-[#6b6b66] shrink-0">
                            {formatIndex(item.index)}
                          </span>
                          <DeviceIcon device={item.device} />
                          <span
                            className="text-sm text-[#141413] truncate"
                            title={item.name}
                          >
                            {item.name}
                          </span>
                        </div>
                        <div className="flex items-baseline gap-3 shrink-0 font-mono text-xs tabular">
                          <span className="text-[#6b6b66]">{formatBytes(item.size)}</span>
                          <span className="text-[#141413]">
                            {item.direction === 'out' ? '↑ out' : '↓ in'}
                          </span>
                        </div>
                      </div>

                      {/* Razor-thin 2px vermilion progress bar during active transfers */}
                      {isActive && (
                        <div className="mt-2.5 flex items-center gap-3">
                          <div className="flex-1 h-[2px] bg-[rgba(20,20,19,0.15)] overflow-hidden">
                            <div
                              className="h-full bg-[#d9381e]"
                              style={{ width: `${Math.max(item.percent, 0)}%` }}
                            />
                          </div>
                          <span className="font-mono text-[11px] tabular text-[#6b6b66] shrink-0">
                            {item.status === 'queued'
                              ? 'queued'
                              : `${Math.round(item.percent)}% · ${formatSpeed(item.speedMbps)}`}
                          </span>
                        </div>
                      )}

                      {/* Original-resolution lossless image / HEIC / Live Photo / video / audio inline preview */}
                      {isImage && item.downloadUrl && (() => {
                        const pairedMotion = livePhotoPairMap.get(item.id);
                        const motionUrl =
                          embeddedMotionUrls[item.id] ?? pairedMotion?.downloadUrl;
                        const displayStillUrl = item.previewUrl ?? item.downloadUrl;
                        const decodingHeic =
                          isHeicFile(item.mimeType, item.name) && !item.previewUrl;

                        if (motionUrl) {
                          return (
                            <LivePhotoPreview
                              stillUrl={displayStillUrl}
                              motionUrl={motionUrl}
                              alt={item.name}
                              onOpenFullPreview={() => setPreviewFileId(item.id)}
                            />
                          );
                        }
                        return (
                          <div className="mt-3">
                            <button
                              type="button"
                              onClick={() => setPreviewFileId(item.id)}
                              title="Click to inspect full-resolution preview"
                              className="relative block cursor-zoom-in border border-[rgba(20,20,19,0.2)] hover:border-[#141413] bg-[#fcfcfb] focus:outline-none"
                            >
                              <img
                                src={displayStillUrl}
                                alt={item.name}
                                className="max-h-56 w-auto max-w-full object-contain block"
                              />
                              {decodingHeic && (
                                <span className="absolute bottom-2 left-2 px-1.5 py-0.5 bg-[#fcfcfb]/95 border border-[#141413] font-mono text-[10px] text-[#6b6b66]">
                                  decoding heic preview…
                                </span>
                              )}
                            </button>
                          </div>
                        );
                      })()}

                      {isVideo && item.downloadUrl && (
                        <div className="mt-3">
                          <video
                            src={item.downloadUrl}
                            controls
                            playsInline
                            preload="metadata"
                            className="max-h-56 w-full border border-[rgba(20,20,19,0.2)] bg-[#141413]"
                          />
                        </div>
                      )}

                      {isAudio && item.downloadUrl && (
                        <div className="mt-3">
                          <audio
                            src={item.downloadUrl}
                            controls
                            preload="metadata"
                            className="w-full h-9"
                          />
                        </div>
                      )}

                      {item.status === 'complete' && (
                        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] tabular text-[#6b6b66]">
                          <span>
                            {item.direction === 'in' && item.senderName
                              ? `from ${item.senderName} · `
                              : ''}
                            {item.streamedToDisk
                              ? 'saved straight to disk · lossless'
                              : item.driveSyncState === 'remote'
                                ? 'stored in google drive · original quality'
                                : item.driveSyncState === 'loading'
                                  ? 'loading from google drive…'
                                  : item.driveSyncState === 'saving'
                                    ? `${item.direction === 'out' ? 'sent' : 'received'} · backing up to drive…`
                                    : item.driveSyncState === 'saved'
                                      ? `${item.direction === 'out' ? 'sent' : 'received'} · saved to drive`
                                      : `${item.direction === 'out' ? 'sent' : 'received'}${item.viaRelay ? ' via relay' : ''} · ${item.verifiedLossless ? 'verified lossless' : 'original quality'}`}
                            {item.speedMbps > 0 && item.driveSyncState !== 'remote'
                              ? ` · ${formatSpeed(item.speedMbps)}`
                              : ''}
                          </span>
                          <div className="flex items-center gap-3.5 shrink-0">
                            {item.driveSyncState === 'remote' && (
                              <button
                                type="button"
                                onClick={() => {
                                  const kind = isImageMime(item.mimeType, item.name)
                                    ? 'image'
                                    : isVideoMime(item.mimeType, item.name)
                                      ? 'video'
                                      : undefined;
                                  void handleFetchFromDrive(item, kind);
                                }}
                                className="text-[#141413] underline underline-offset-4 hover:opacity-70 cursor-pointer"
                              >
                                load from drive
                              </button>
                            )}
                            {driveConnected &&
                              !item.driveFileId &&
                              item.driveSyncState !== 'saving' &&
                              fileBlobsRef.current.has(item.id) && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    const blob = fileBlobsRef.current.get(item.id);
                                    if (blob) {
                                      void backupTransferToDrive(
                                        item.id,
                                        item.name,
                                        item.mimeType,
                                        blob
                                      );
                                    }
                                  }}
                                  className="text-[#6b6b66] hover:text-[#141413] underline underline-offset-4 cursor-pointer"
                                >
                                  save to drive
                                </button>
                              )}
                            {mediaKind && (
                              <button
                                type="button"
                                onClick={() => setPreviewFileId(item.id)}
                                className="text-[#141413] underline underline-offset-4 hover:opacity-70 cursor-pointer"
                              >
                                preview
                              </button>
                            )}
                            {canWebShare && fileBlobsRef.current.has(item.id) && (
                              <button
                                type="button"
                                onClick={() => void handleShareTransfer(item)}
                                className="sm:hidden text-[#141413] underline underline-offset-4 hover:opacity-70 cursor-pointer"
                              >
                                share
                              </button>
                            )}
                            {supportsDiskStream && fileBlobsRef.current.has(item.id) && (
                              <button
                                type="button"
                                onClick={() => {
                                  const blob = fileBlobsRef.current.get(item.id);
                                  if (blob) void saveBlobToDiskWithPicker(blob, item.name);
                                }}
                                className="hidden lg:inline text-[#6b6b66] hover:text-[#141413] underline underline-offset-4 cursor-pointer"
                              >
                                save as
                              </button>
                            )}
                            {item.downloadUrl && (
                              <a
                                href={item.downloadUrl}
                                download={item.name}
                                className="text-[#141413] underline underline-offset-4 hover:opacity-70"
                              >
                                download
                              </a>
                            )}
                            <button
                              type="button"
                              onClick={() => handleRemoveTransfer(item.id)}
                              aria-label="Remove file from room archive"
                              className="text-[#6b6b66] hover:text-[#141413] cursor-pointer px-0.5"
                            >
                              ×
                            </button>
                          </div>
                        </div>
                      )}

                      {item.status === 'error' && (
                        <p className="mt-2 font-mono text-[11px] text-[#6b6b66]">
                          error: {item.error || 'transfer interrupted'}
                        </p>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </section>

        {/* Column 02: notes */}
        <section
          className={`${
            mobileTab === 'notes' ? 'flex' : 'hidden'
          } md:flex flex-col min-h-0 bg-[#fcfcfb]/88`}
        >
          {/* Notes Header Strip with Editable Room Name, Export & Sound Toggle */}
          <div className="flex h-10 shrink-0 items-center justify-between gap-3 px-4 md:px-6 border-b border-[#141413]">
            <div className="flex items-baseline gap-2.5 min-w-0">
              <span className="font-mono text-xs tabular text-[#6b6b66] shrink-0">02</span>
              <h2 className="font-sans text-sm font-medium lowercase tracking-tight shrink-0">
                notes
              </h2>
              {editingTitle ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleSaveRoomTitle();
                  }}
                  className="flex items-center gap-1.5 min-w-0"
                >
                  <input
                    type="text"
                    value={titleDraft}
                    onChange={(e) => setTitleDraft(e.target.value)}
                    onBlur={handleSaveRoomTitle}
                    placeholder="room label…"
                    autoFocus
                    maxLength={48}
                    className="w-32 sm:w-44 bg-transparent border-b border-[#141413] font-mono text-[11px] text-[#141413] focus:outline-none"
                  />
                </form>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setTitleDraft(roomTitle);
                    setEditingTitle(true);
                  }}
                  title="Name this saved room"
                  className="font-mono text-[11px] text-[#6b6b66] hover:text-[#141413] truncate cursor-pointer"
                >
                  {roomTitle ? `· ${roomTitle}` : '· name room'}
                </button>
              )}
            </div>

            <div className="flex items-center gap-3 font-mono text-[11px] shrink-0">
              {notes.length > 0 && (
                <button
                  type="button"
                  onClick={handleExportMarkdown}
                  title="Export room notes as Markdown (.md)"
                  className="text-[#6b6b66] hover:text-[#141413] underline underline-offset-4 cursor-pointer"
                >
                  export .md
                </button>
              )}
              {notifyPerm !== 'unsupported' && (
                <button
                  type="button"
                  onClick={() => void handleToggleNotify()}
                  title={
                    notifyPerm === 'denied'
                      ? 'Notifications blocked in browser settings'
                      : notifyOn
                        ? 'Desktop & mobile notifications active (8s anti-spam)'
                        : 'Enable desktop & mobile notifications (8s anti-spam)'
                  }
                  className={`cursor-pointer ${
                    notifyOn
                      ? 'text-[#141413] underline underline-offset-4'
                      : 'text-[#6b6b66] hover:text-[#141413]'
                  }`}
                >
                  {notifyOn ? 'notify ✓' : notifyPerm === 'denied' ? 'notify ×' : 'notify'}
                </button>
              )}
              <button
                type="button"
                onClick={handleToggleSound}
                title="Toggle notification sounds (8s anti-spam cooldown)"
                className="text-[#6b6b66] hover:text-[#141413] cursor-pointer"
              >
                {soundOn ? 'sfx' : 'muted'}
              </button>
            </div>
          </div>

          {/* Top Composer */}
          <div className="shrink-0 border-b border-[#141413] px-4 md:px-6 pt-4 pb-3">
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={handleComposerKeyDown}
              rows={3}
              placeholder="paste text, link, checklist (- [ ] task), or ```code```…"
              className="w-full bg-transparent resize-none text-sm leading-relaxed text-[#141413] placeholder:text-[#6b6b66] focus:outline-none"
            />
            <div className="mt-2 flex items-center justify-between gap-4">
              <div className="flex items-center gap-3.5">
                <button
                  type="button"
                  onClick={() => void handlePasteClipboard()}
                  className="font-mono text-xs text-[#141413] underline underline-offset-4 hover:opacity-70 cursor-pointer"
                >
                  paste clipboard
                </button>
                <button
                  type="button"
                  onClick={handleInsertTaskLine}
                  className="font-mono text-xs text-[#6b6b66] hover:text-[#141413] underline underline-offset-4 cursor-pointer"
                >
                  + task
                </button>
                {clipboardError && (
                  <span className="font-mono text-[11px] text-[#6b6b66]">
                    press ctrl+v
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={handleSendNote}
                disabled={!draft.trim()}
                className="h-8 px-4 bg-[#141413] text-[#fcfcfb] font-mono text-xs tracking-tight cursor-pointer hover:bg-[#141413]/90 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                send
              </button>
            </div>
          </div>

          {/* Search & Filter Strip */}
          {notes.length > 0 && (
            <div className="shrink-0 px-4 md:px-6 py-2 border-b border-[rgba(20,20,19,0.2)] flex flex-wrap items-center justify-between gap-2">
              <input
                type="text"
                value={noteQuery}
                onChange={(e) => setNoteQuery(e.target.value)}
                placeholder="filter notes…"
                className="flex-1 min-w-[120px] bg-transparent font-mono text-xs text-[#141413] placeholder:text-[#6b6b66] focus:outline-none"
              />
              <div className="flex items-center gap-3 font-mono text-[11px]">
                {(['all', 'pinned', 'links', 'tasks'] as NoteFilter[]).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setNoteFilter(tab)}
                    className={`cursor-pointer ${
                      noteFilter === tab
                        ? 'text-[#141413] underline underline-offset-4'
                        : 'text-[#6b6b66] hover:text-[#141413]'
                    }`}
                  >
                    {tab}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Live Synced Listing */}
          <div className="flex-1 min-h-0 overflow-y-auto">
            {notes.length === 0 ? (
              <div className="h-full flex items-center justify-center px-6">
                <p className="font-mono text-xs text-[#6b6b66]">
                  no notes yet · ctrl+enter to send
                </p>
              </div>
            ) : threadedNotes.length === 0 ? (
              <div className="h-full flex items-center justify-center px-6">
                <p className="font-mono text-xs text-[#6b6b66]">
                  no matching notes
                </p>
              </div>
            ) : (
              <ul>
                {threadedNotes.map(({ note, replies, isOrphanReply }) => {
                  const isEditing = editingNoteId === note.id;
                  const isReplyingHere = replyTarget?.parentId === note.id;
                  const isExpanded =
                    expandedThreads.has(note.id) || hasActiveNoteFilter || isReplyingHere;
                  const collapsedCount =
                    !isExpanded && replies.length > 3 ? replies.length - 2 : 0;
                  const visibleReplies =
                    collapsedCount > 0 ? replies.slice(replies.length - 2) : replies;
                  const parentAuthor =
                    note.sender === 'you' ? 'you' : note.senderName || 'peer';

                  return (
                    <li
                      key={note.id}
                      className="px-4 md:px-6 py-4 border-b border-[rgba(20,20,19,0.2)]"
                    >
                      <div className="flex items-center justify-between gap-4 mb-2 font-mono text-[11px] tabular">
                        <div className="flex items-center flex-wrap gap-x-2 gap-y-0.5 text-[#6b6b66]">
                          {isOrphanReply && (
                            <span
                              className="inline-flex items-center gap-1 text-[#141413]"
                              title="Reply to a deleted message"
                            >
                              <ReplyIcon className="w-3 h-3" title="Reply to a deleted message" />
                              <span>reply</span>
                              <span className="text-[#6b6b66]">·</span>
                            </span>
                          )}
                          <span>{formatTimestamp(note.createdAt)}</span>
                          <span>·</span>
                          <DeviceIcon device={note.device} />
                          <span className="text-[#141413]">{parentAuthor}</span>
                          {replies.length > 0 && (
                            <button
                              type="button"
                              onClick={() => handleToggleThreadExpanded(note.id)}
                              title={
                                replies.length === 1
                                  ? '1 reply to this message'
                                  : `${replies.length} replies to this message`
                              }
                              className="inline-flex items-center gap-1 text-[#6b6b66] hover:text-[#141413] cursor-pointer"
                            >
                              <span>·</span>
                              <ReplyIcon
                                className="w-2.5 h-2.5"
                                title="Replies to this message"
                              />
                              <span>
                                {replies.length}{' '}
                                {replies.length === 1 ? 'reply' : 'replies'}
                              </span>
                            </button>
                          )}
                          {queuedNoteIds.has(note.id) && (
                            <span title="Saved in offline outbox — will auto-send when peer/signal returns">
                              · queued
                            </span>
                          )}
                          {!note.deletedForEveryone && note.updatedAt && <span>· edited</span>}
                          {!note.deletedForEveryone && note.pinned && (
                            <>
                              <span>·</span>
                              <span className="text-[#141413]">pinned</span>
                            </>
                          )}
                        </div>

                        <div className="flex items-center gap-3 text-[#141413] shrink-0">
                          {!note.deletedForEveryone && (
                            <>
                              <button
                                type="button"
                                onClick={() => handleStartReply(note)}
                                title="Reply with a submessage"
                                className={`inline-flex items-center gap-1 hover:underline underline-offset-4 cursor-pointer ${
                                  isReplyingHere
                                    ? 'text-[#141413] underline'
                                    : 'text-[#6b6b66] hover:text-[#141413]'
                                }`}
                              >
                                <ReplyIcon
                                  className="w-2.5 h-2.5"
                                  title="Reply to this message"
                                />
                                <span>reply</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleCopyNote(note)}
                                className="underline underline-offset-4 hover:opacity-70 cursor-pointer"
                              >
                                {copiedNoteId === note.id ? 'copied' : 'copy'}
                              </button>
                              {canWebShare && (
                                <button
                                  type="button"
                                  onClick={() => void handleShareNote(note)}
                                  className="sm:hidden text-[#6b6b66] hover:text-[#141413] cursor-pointer"
                                >
                                  share
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() =>
                                  isEditing
                                    ? setEditingNoteId(null)
                                    : handleStartEditNote(note)
                                }
                                className="hover:underline underline-offset-4 text-[#6b6b66] hover:text-[#141413] cursor-pointer"
                              >
                                {isEditing ? 'cancel' : 'edit'}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleTogglePin(note)}
                                className="hover:underline underline-offset-4 text-[#6b6b66] hover:text-[#141413] cursor-pointer"
                              >
                                {note.pinned ? 'unpin' : 'pin'}
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => handleRequestDeleteNote(note)}
                            title={
                              note.deletedForEveryone
                                ? 'Remove deleted placeholder from your view'
                                : 'Delete message'
                            }
                            aria-label="Delete note"
                            className="text-[#6b6b66] hover:text-[#141413] cursor-pointer px-0.5"
                          >
                            ×
                          </button>
                        </div>
                      </div>

                      {note.deletedForEveryone ? (
                        <p className="font-mono text-xs italic text-[#6b6b66]">
                          deleted a message
                          {note.deletedBy && note.deletedBy !== parentAuthor
                            ? ` · by ${note.deletedBy}`
                            : ''}
                        </p>
                      ) : isEditing ? (
                        <div className="space-y-2">
                          <textarea
                            value={editNoteDraft}
                            onChange={(e) => setEditNoteDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                                e.preventDefault();
                                handleCommitEditNote(note.id);
                              } else if (e.key === 'Escape') {
                                setEditingNoteId(null);
                              }
                            }}
                            rows={Math.min(8, Math.max(2, editNoteDraft.split('\n').length))}
                            autoFocus
                            className="w-full bg-transparent border border-[#141413] p-2.5 text-sm leading-relaxed text-[#141413] focus:outline-none resize-y"
                          />
                          <div className="flex items-center justify-end gap-3 font-mono text-xs">
                            <button
                              type="button"
                              onClick={() => setEditingNoteId(null)}
                              className="text-[#6b6b66] hover:text-[#141413] cursor-pointer"
                            >
                              cancel
                            </button>
                            <button
                              type="button"
                              onClick={() => handleCommitEditNote(note.id)}
                              className="h-7 px-3.5 bg-[#141413] text-[#fcfcfb] cursor-pointer hover:bg-[#141413]/90"
                            >
                              save
                            </button>
                          </div>
                        </div>
                      ) : (
                        <NoteBody
                          text={note.text}
                          onToggleChecklistLine={(lineIndex) =>
                            handleToggleChecklist(note, lineIndex)
                          }
                        />
                      )}

                      {/* Threaded Submessages (Replies) & Inline Reply Composer */}
                      {(replies.length > 0 || isReplyingHere) && (
                        <div className="mt-3 ml-1.5 sm:ml-2.5 pl-3 sm:pl-4 border-l border-[rgba(20,20,19,0.28)]">
                          {collapsedCount > 0 && (
                            <button
                              type="button"
                              onClick={() => handleToggleThreadExpanded(note.id)}
                              className="mb-2 inline-flex items-center gap-1.5 font-mono text-[11px] text-[#6b6b66] hover:text-[#141413] underline underline-offset-4 cursor-pointer"
                            >
                              <ReplyIcon className="w-2.5 h-2.5" title="Show earlier replies" />
                              <span>
                                view {collapsedCount} earlier{' '}
                                {collapsedCount === 1 ? 'reply' : 'replies'}
                              </span>
                            </button>
                          )}

                          {!hasActiveNoteFilter && isExpanded && replies.length > 3 && (
                            <button
                              type="button"
                              onClick={() => handleToggleThreadExpanded(note.id)}
                              className="mb-2 inline-flex items-center gap-1.5 font-mono text-[11px] text-[#6b6b66] hover:text-[#141413] underline underline-offset-4 cursor-pointer"
                            >
                              <span>hide earlier replies</span>
                            </button>
                          )}

                          {visibleReplies.length > 0 && (
                            <ul className="divide-y divide-[rgba(20,20,19,0.12)]">
                              {visibleReplies.map((reply) => {
                                const isEditingReply = editingNoteId === reply.id;
                                const replyAuthor =
                                  reply.sender === 'you'
                                    ? 'you'
                                    : reply.senderName || 'peer';
                                const showReplyTo =
                                  Boolean(reply.replyToAuthor) &&
                                  reply.replyToAuthor !== parentAuthor &&
                                  reply.replyToAuthor !== replyAuthor;

                                return (
                                  <li
                                    key={reply.id}
                                    className="py-2.5 first:pt-0.5 last:pb-0.5"
                                  >
                                    <div className="flex items-center justify-between gap-3 mb-1.5 font-mono text-[10px] tabular">
                                      <div className="flex items-center flex-wrap gap-x-1.5 gap-y-0.5 text-[#6b6b66]">
                                        <ReplyIcon
                                          className="w-3 h-3 text-[#141413]"
                                          title={`Reply to ${reply.replyToAuthor || parentAuthor}`}
                                        />
                                        <span>{formatTimestamp(reply.createdAt)}</span>
                                        <span>·</span>
                                        <DeviceIcon
                                          device={reply.device}
                                          className="w-2.5 h-2.5"
                                        />
                                        <span className="text-[#141413]">{replyAuthor}</span>
                                        {showReplyTo && (
                                          <span className="text-[#6b6b66]">
                                            → {reply.replyToAuthor}
                                          </span>
                                        )}
                                        {queuedNoteIds.has(reply.id) && (
                                          <span title="Saved in offline outbox — will auto-send when peer/signal returns">
                                            · queued
                                          </span>
                                        )}
                                        {!reply.deletedForEveryone && reply.updatedAt && (
                                          <span>· edited</span>
                                        )}
                                        {!reply.deletedForEveryone && reply.pinned && (
                                          <>
                                            <span>·</span>
                                            <span className="text-[#141413]">pinned</span>
                                          </>
                                        )}
                                      </div>

                                      <div className="flex items-center gap-2.5 text-[#141413] shrink-0">
                                        {!reply.deletedForEveryone && (
                                          <>
                                            <button
                                              type="button"
                                              onClick={() => handleStartReply(reply)}
                                              className="text-[#6b6b66] hover:text-[#141413] hover:underline underline-offset-4 cursor-pointer"
                                            >
                                              reply
                                            </button>
                                            <button
                                              type="button"
                                              onClick={() => void handleCopyNote(reply)}
                                              className="underline underline-offset-4 hover:opacity-70 cursor-pointer"
                                            >
                                              {copiedNoteId === reply.id ? 'copied' : 'copy'}
                                            </button>
                                            <button
                                              type="button"
                                              onClick={() =>
                                                isEditingReply
                                                  ? setEditingNoteId(null)
                                                  : handleStartEditNote(reply)
                                              }
                                              className="hover:underline underline-offset-4 text-[#6b6b66] hover:text-[#141413] cursor-pointer"
                                            >
                                              {isEditingReply ? 'cancel' : 'edit'}
                                            </button>
                                            <button
                                              type="button"
                                              onClick={() => handleTogglePin(reply)}
                                              className="hover:underline underline-offset-4 text-[#6b6b66] hover:text-[#141413] cursor-pointer"
                                            >
                                              {reply.pinned ? 'unpin' : 'pin'}
                                            </button>
                                          </>
                                        )}
                                        <button
                                          type="button"
                                          onClick={() => handleRequestDeleteNote(reply)}
                                          title={
                                            reply.deletedForEveryone
                                              ? 'Remove deleted placeholder from your view'
                                              : 'Delete reply'
                                          }
                                          aria-label="Delete reply"
                                          className="text-[#6b6b66] hover:text-[#141413] cursor-pointer px-0.5"
                                        >
                                          ×
                                        </button>
                                      </div>
                                    </div>

                                    {reply.deletedForEveryone ? (
                                      <p className="font-mono text-xs italic text-[#6b6b66]">
                                        deleted a message
                                        {reply.deletedBy && reply.deletedBy !== replyAuthor
                                          ? ` · by ${reply.deletedBy}`
                                          : ''}
                                      </p>
                                    ) : isEditingReply ? (
                                      <div className="space-y-2">
                                        <textarea
                                          value={editNoteDraft}
                                          onChange={(e) => setEditNoteDraft(e.target.value)}
                                          onKeyDown={(e) => {
                                            if (
                                              (e.ctrlKey || e.metaKey) &&
                                              e.key === 'Enter'
                                            ) {
                                              e.preventDefault();
                                              handleCommitEditNote(reply.id);
                                            } else if (e.key === 'Escape') {
                                              setEditingNoteId(null);
                                            }
                                          }}
                                          rows={Math.min(
                                            6,
                                            Math.max(2, editNoteDraft.split('\n').length)
                                          )}
                                          autoFocus
                                          className="w-full bg-transparent border border-[#141413] p-2 text-sm leading-relaxed text-[#141413] focus:outline-none resize-y"
                                        />
                                        <div className="flex items-center justify-end gap-3 font-mono text-[11px]">
                                          <button
                                            type="button"
                                            onClick={() => setEditingNoteId(null)}
                                            className="text-[#6b6b66] hover:text-[#141413] cursor-pointer"
                                          >
                                            cancel
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => handleCommitEditNote(reply.id)}
                                            className="h-7 px-3 bg-[#141413] text-[#fcfcfb] cursor-pointer hover:bg-[#141413]/90"
                                          >
                                            save
                                          </button>
                                        </div>
                                      </div>
                                    ) : (
                                      <NoteBody
                                        text={reply.text}
                                        onToggleChecklistLine={(lineIndex) =>
                                          handleToggleChecklist(reply, lineIndex)
                                        }
                                      />
                                    )}
                                  </li>
                                );
                              })}
                            </ul>
                          )}

                          {isReplyingHere && replyTarget && (
                            <div className="mt-2.5 border border-[#141413] bg-[#fcfcfb] p-2.5">
                              <div className="flex items-center justify-between gap-2 mb-1.5 font-mono text-[10px] text-[#6b6b66]">
                                <span className="inline-flex items-center gap-1.5">
                                  <ReplyIcon
                                    className="w-2.5 h-2.5 text-[#141413]"
                                    title="Replying to message"
                                  />
                                  <span>
                                    replying to{' '}
                                    <span className="text-[#141413]">
                                      {replyTarget.replyToAuthor}
                                    </span>
                                  </span>
                                </span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setReplyTarget(null);
                                    setReplyDraft('');
                                  }}
                                  className="text-[#6b6b66] hover:text-[#141413] cursor-pointer"
                                >
                                  cancel
                                </button>
                              </div>
                              <textarea
                                value={replyDraft}
                                onChange={(e) => setReplyDraft(e.target.value)}
                                onKeyDown={(e) => {
                                  if (
                                    (e.key === 'Enter' && !e.shiftKey) ||
                                    ((e.ctrlKey || e.metaKey) && e.key === 'Enter')
                                  ) {
                                    e.preventDefault();
                                    handleSendReply();
                                  } else if (e.key === 'Escape') {
                                    setReplyTarget(null);
                                    setReplyDraft('');
                                  }
                                }}
                                rows={2}
                                autoFocus
                                placeholder="write a submessage reply… (enter to send)"
                                className="w-full bg-transparent resize-none text-sm leading-relaxed text-[#141413] placeholder:text-[#6b6b66] focus:outline-none"
                              />
                              <div className="mt-1.5 flex items-center justify-between gap-2">
                                <span className="font-mono text-[10px] text-[#6b6b66]">
                                  shift+enter for newline · esc to cancel
                                </span>
                                <button
                                  type="button"
                                  onClick={handleSendReply}
                                  disabled={!replyDraft.trim()}
                                  className="h-7 px-3.5 bg-[#141413] text-[#fcfcfb] font-mono text-[11px] cursor-pointer hover:bg-[#141413]/90 disabled:opacity-40 disabled:cursor-not-allowed"
                                >
                                  reply
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </section>
      </main>

      {/* Subtle Swiss In-App Notification Toast */}
      {activityToast && (
        <button
          type="button"
          onClick={() => {
            setMobileTab(activityToast.targetTab);
            setActivityToast(null);
          }}
          className="fixed bottom-4 right-4 z-40 max-w-xs border border-[#141413] bg-[#fcfcfb] px-3.5 py-2 font-mono text-xs text-[#141413] flex items-center gap-2 cursor-pointer hover:bg-[#141413] hover:text-[#fcfcfb]"
        >
          <span className="text-[#d9381e] shrink-0" aria-hidden="true">■</span>
          <span className="truncate">{activityToast.text}</span>
        </button>
      )}

      <InstallModal open={installOpen} onClose={() => setInstallOpen(false)} />
      <DriveModal
        open={driveOpen}
        activeRoomCode={roomCode}
        onClose={() => setDriveOpen(false)}
        onSyncNow={() => setDriveSyncNonce((n) => n + 1)}
      />
      <RoomQrModal
        open={qrOpen}
        roomCode={roomCode}
        roomTitle={roomTitle || undefined}
        onClose={() => setQrOpen(false)}
        onCreateOfflineOffer={() =>
          peerRef.current
            ? peerRef.current.createOfflineOffer()
            : Promise.reject(new Error('Peer manager not ready'))
        }
        onAcceptOfflineOffer={(code) =>
          peerRef.current
            ? peerRef.current.acceptOfflineOffer(code)
            : Promise.reject(new Error('Peer manager not ready'))
        }
        onAcceptOfflineAnswer={(code) =>
          peerRef.current
            ? peerRef.current.acceptOfflineAnswer(code)
            : Promise.reject(new Error('Peer manager not ready'))
        }
      />
      <FriendsModal
        open={friendsOpen}
        onClose={() => {
          setFriendsOpen(false);
          peerRef.current?.setLocalProfile({
            friendId: myIdentity.friendId,
            name: getCustomDisplayName(),
            ip: localIpRef.current ?? undefined,
          });
        }}
        onOpenFriendRoom={(code, name) => {
          if (onSwitchRoom) onSwitchRoom(code, name);
        }}
      />
      <LiveCameraModal
        open={cameraOpen}
        onClose={() => setCameraOpen(false)}
        onCaptureFiles={(files) => queueFiles(files)}
      />
      <RoomVaultDrawer
        open={vaultOpen}
        roomCode={roomCode}
        transfers={transfers}
        notes={notes}
        onClose={() => setVaultOpen(false)}
        onPreviewMedia={(item) => {
          setVaultOpen(false);
          setPreviewFileId(item.id);
        }}
        onLoadFromDrive={(item, kind) => {
          void handleFetchFromDrive(item, kind);
        }}
        onUnpinNote={(note) => handleTogglePin(note)}
      />
      <MediaPreviewModal
        entries={previewEntries}
        activeIndex={activePreviewIndex}
        onChangeIndex={(nextIdx) => {
          const target = previewEntries[nextIdx];
          if (target) setPreviewFileId(target.item.id);
        }}
        onClose={() => setPreviewFileId(null)}
      />
      <DeleteNoteModal
        note={deleteConfirmNote}
        onClose={() => setDeleteConfirmNote(null)}
        onDeleteForEveryone={handleDeleteForEveryone}
        onDeleteForSelf={handleDeleteForSelf}
      />
      <RoomAdminModal
        open={adminOpen}
        roomCode={roomCode}
        governance={governance}
        isOwner={isOwner}
        localIp={localIp}
        localName={getCustomDisplayName()}
        localDevice={localDevice}
        connectedPeers={connectedPeers}
        onClose={() => setAdminOpen(false)}
        onClaimOwnership={handleClaimOwnership}
        onKickPeer={handleKickPeer}
        onBanPeerIp={handleBanPeerIp}
        onManualBanIp={handleManualBanIp}
        onUnbanIp={handleUnbanIp}
        onDeleteRoomForEveryone={handleDeleteRoomForEveryone}
      />
    </div>
  );
}
