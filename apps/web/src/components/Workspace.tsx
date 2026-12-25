import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import {
  downloadDriveFileBlob,
  isDriveAutoSyncEnabled,
  isDriveConnected,
  listDriveRoomFiles,
  loadDriveNotes,
  saveDriveNotes,
  subscribeDriveAuth,
  uploadFileToDrive,
} from '../cloud/googleDrive';
import { useAppUpdate } from '../hooks/useAppUpdate';
import { usePwaInstall } from '../hooks/usePwaInstall';
import { PeerManager } from '../p2p/peerManager';
import type {
  ConnectionTransport,
  FileTransferItem,
  NoteItem,
  NoteRecord,
  NotesAppMessage,
  PeerStatus,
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
  deleteArchivedFile,
  loadArchivedFiles,
  notesStorageKey,
  saveFileToArchive,
  upsertSavedRoom,
} from '../utils/storage';
import { DeviceIcon } from './DeviceIcon';
import { DriveModal } from './DriveModal';
import { InstallModal } from './InstallModal';
import { MediaPreviewModal } from './MediaPreviewModal';

interface WorkspaceProps {
  roomCode: string;
  onLeave: () => void;
}

type MobileTab = 'beam' | 'notes';

const URL_REGEX = /(https?:\/\/[^\s<>"']+)/g;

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

function renderLinkedText(text: string): ReactNode[] {
  const parts = text.split(URL_REGEX);
  return parts.map((part, i) => {
    if (part.startsWith('http://') || part.startsWith('https://')) {
      return (
        <a
          key={i}
          href={part}
          target="_blank"
          rel="noopener noreferrer"
          className="underline underline-offset-4 break-all hover:opacity-70"
        >
          {part}
        </a>
      );
    }
    return <span key={i}>{part}</span>;
  });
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

export function Workspace({ roomCode, onLeave }: WorkspaceProps) {
  const localDevice = useMemo(() => detectDeviceType(), []);
  const { isStandalone } = usePwaInstall();

  const [peerStatus, setPeerStatus] = useState<PeerStatus>('waiting');
  const [transport, setTransport] = useState<ConnectionTransport>('none');
  const [signalingMode, setSignalingMode] = useState<SignalingMode>('ws');
  const [e2eEncrypted, setE2eEncrypted] = useState<boolean>(false);
  const [mobileTab, setMobileTab] = useState<MobileTab>('beam');
  const [installOpen, setInstallOpen] = useState<boolean>(false);
  const [driveOpen, setDriveOpen] = useState<boolean>(false);
  const [driveConnected, setDriveConnected] = useState<boolean>(() => isDriveConnected());

  const [transfers, setTransfers] = useState<FileTransferItem[]>([]);
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [previewTarget, setPreviewTarget] = useState<{
    item: FileTransferItem;
    kind: 'image' | 'video';
  } | null>(null);

  const hasActiveTransfer = transfers.some(
    (t) => t.status === 'transferring' || t.status === 'queued'
  );
  const { isRefreshing, updatePending, refreshApp } = useAppUpdate(hasActiveTransfer);

  const [notes, setNotes] = useState<NoteItem[]>(() => loadCachedNotes(roomCode));
  const [draft, setDraft] = useState<string>('');
  const [copiedNoteId, setCopiedNoteId] = useState<string | null>(null);
  const [copiedRoom, setCopiedRoom] = useState<boolean>(false);
  const [clipboardError, setClipboardError] = useState<boolean>(false);

  const peerRef = useRef<PeerManager | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const transferCounterRef = useRef<number>(0);
  const dragDepthRef = useRef<number>(0);
  const notesRef = useRef<NoteItem[]>(notes);
  const objectUrlsRef = useRef<string[]>([]);
  const fileBlobsRef = useRef<Map<string, Blob>>(new Map());
  const driveLoadedRef = useRef<boolean>(false);

  notesRef.current = notes;

  useEffect(() => {
    return subscribeDriveAuth(() => {
      setDriveConnected(isDriveConnected());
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
    void loadArchivedFiles(roomCode).then(({ items, urls }) => {
      if (cancelled) {
        for (const u of urls) URL.revokeObjectURL(u);
        return;
      }
      if (items.length === 0) return;
      objectUrlsRef.current.push(...urls);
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
  }, [roomCode]);

  // Keep this room saved in the local Saved Rooms index whenever notes or files exist
  useEffect(() => {
    if (notes.length === 0 && transfers.length === 0) return;

    const latestNote = notes[0];
    const latestFile = transfers[transfers.length - 1];
    const lastPreview = latestNote
      ? latestNote.text.replace(/\s+/g, ' ').slice(0, 72)
      : latestFile
        ? latestFile.name
        : '';

    upsertSavedRoom({
      roomCode,
      lastActiveAt: Date.now(),
      noteCount: notes.length,
      fileCount: transfers.length,
      lastPreview,
    });
  }, [roomCode, notes, transfers]);

  // Restore saved notes and file listing from Google Drive when connected
  useEffect(() => {
    if (!driveConnected) {
      driveLoadedRef.current = false;
      return;
    }

    let cancelled = false;

    void Promise.all([loadDriveNotes(roomCode), listDriveRoomFiles(roomCode)])
      .then(([remoteNotes, remoteFiles]) => {
        if (cancelled) return;
        driveLoadedRef.current = true;

        if (remoteNotes.length > 0) {
          setNotes((prev) => {
            const byId = new Map<string, NoteItem>();
            for (const n of prev) byId.set(n.id, n);
            for (const rn of remoteNotes) {
              if (!byId.has(rn.id)) {
                byId.set(rn.id, { ...rn, sender: 'peer' });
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
  }, [driveConnected, roomCode]);

  // Debounced auto-backup of notes.json to Google Drive
  useEffect(() => {
    if (!driveConnected || !isDriveAutoSyncEnabled() || !driveLoadedRef.current) return;
    if (notes.length === 0) return;

    const timer = window.setTimeout(() => {
      const records: NoteRecord[] = notes.map(({ id, text, createdAt, pinned, device }) => ({
        id,
        text,
        createdAt,
        pinned,
        device,
      }));
      void saveDriveNotes(roomCode, records).catch(() => undefined);
    }, 900);

    return () => window.clearTimeout(timer);
  }, [driveConnected, roomCode, notes]);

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
      } catch {
        setTransfers((prev) =>
          prev.map((t) =>
            t.id === id ? { ...t, driveSyncState: undefined } : t
          )
        );
      }
    },
    [roomCode]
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
        setPreviewTarget({ item: updated, kind: openPreviewKind });
      }
    } catch {
      setTransfers((prev) =>
        prev.map((t) => (t.id === item.id ? { ...t, driveSyncState: 'remote' } : t))
      );
    }
  };

  const handleNotesAppMessage = useCallback((msg: NotesAppMessage) => {
    switch (msg.type) {
      case 'note-add': {
        setNotes((prev) => {
          if (prev.some((n) => n.id === msg.note.id)) return prev;
          return [{ ...msg.note, sender: 'peer' }, ...prev];
        });
        break;
      }
      case 'note-pin': {
        setNotes((prev) =>
          prev.map((n) => (n.id === msg.id ? { ...n, pinned: msg.pinned } : n))
        );
        break;
      }
      case 'note-delete': {
        setNotes((prev) => prev.filter((n) => n.id !== msg.id));
        break;
      }
      case 'notes-sync': {
        setNotes((prev) => {
          const byId = new Map<string, NoteItem>();
          for (const item of prev) {
            byId.set(item.id, item);
          }
          for (const incoming of msg.notes) {
            if (!byId.has(incoming.id)) {
              byId.set(incoming.id, { ...incoming, sender: 'peer' });
            }
          }
          return Array.from(byId.values()).sort((a, b) => b.createdAt - a.createdAt);
        });
        break;
      }
    }
  }, []);

  useEffect(() => {
    const manager = new PeerManager(roomCode, {
      onStatusChange: (status, nextTransport) => {
        setPeerStatus(status);
        setTransport(nextTransport);
      },
      onSignalingModeChange: (mode) => setSignalingMode(mode),
      onEncryptionChange: (enabled) => setE2eEncrypted(enabled),
      onNotesMessage: handleNotesAppMessage,
      onIncomingFileStart: (meta) => {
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
      onIncomingFileComplete: (meta, downloadUrl, speedMbps, blob) => {
        objectUrlsRef.current.push(downloadUrl);
        fileBlobsRef.current.set(meta.id, blob);
        void saveFileToArchive({
          id: meta.id,
          roomCode,
          index: transferCounterRef.current,
          name: meta.name,
          size: meta.size,
          mimeType: meta.mimeType,
          direction: 'in',
          device: meta.device,
          blob,
        });
        setTransfers((prev) =>
          prev.map((item) =>
            item.id === meta.id
              ? {
                  ...item,
                  status: 'complete',
                  percent: 100,
                  bytesTransferred: meta.size,
                  speedMbps,
                  downloadUrl,
                }
              : item
          )
        );
        if (isDriveConnected() && isDriveAutoSyncEnabled()) {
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
      onOutgoingFileComplete: (id) => {
        setTransfers((prev) =>
          prev.map((item) =>
            item.id === id
              ? {
                  ...item,
                  status: 'complete',
                  percent: 100,
                  bytesTransferred: item.size,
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
    manager.connect();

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
  }, [roomCode, handleNotesAppMessage]);

  // Sync cached notes once a peer connects (over relay or direct P2P)
  useEffect(() => {
    if (peerStatus !== 'connected') return;
    const manager = peerRef.current;
    if (!manager || notesRef.current.length === 0) return;

    const payload: NoteRecord[] = notesRef.current.map(
      ({ id, text, createdAt, pinned, device }) => ({
        id,
        text,
        createdAt,
        pinned,
        device,
      })
    );

    const timer = window.setTimeout(() => {
      void manager.sendNotesAppMessage({ type: 'notes-sync', notes: payload });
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

  const handleRemoveTransfer = (id: string) => {
    setTransfers((prev) => prev.filter((item) => item.id !== id));
    void deleteArchivedFile(id);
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
    }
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
    };

    setNotes((prev) => [{ ...record, sender: 'you' }, ...prev]);
    setDraft('');
    void peerRef.current?.sendNotesAppMessage({ type: 'note-add', note: record });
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

  const handleCopyNote = async (note: NoteItem) => {
    const ok = await copyToClipboard(note.text);
    if (ok) {
      setCopiedNoteId(note.id);
      window.setTimeout(() => {
        setCopiedNoteId((curr) => (curr === note.id ? null : curr));
      }, 1500);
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

  const handleDeleteNote = (id: string) => {
    setNotes((prev) => prev.filter((n) => n.id !== id));
    void peerRef.current?.sendNotesAppMessage({ type: 'note-delete', id });
  };

  const handleCopyRoomLink = async () => {
    const ok = await copyToClipboard(buildRoomUrl(roomCode));
    if (ok) {
      setCopiedRoom(true);
      window.setTimeout(() => setCopiedRoom(false), 1500);
    }
  };

  const sortedNotes = useMemo(() => {
    return [...notes].sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return b.createdAt - a.createdAt;
    });
  }, [notes]);

  return (
    <div className="h-dvh flex flex-col bg-[#fcfcfb] text-[#141413] overflow-hidden">
      {/* Top Strip: Fixed 48px height, bottom 1px hairline */}
      <header className="h-12 shrink-0 border-b border-[#141413] px-4 md:px-6 grid grid-cols-3 items-center">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="font-sans font-medium text-base lowercase tracking-[-0.03em] select-none">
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
        </div>

        <div className="flex items-center justify-center">
          {peerStatus === 'connected' ? (
            <span
              className="font-mono text-xs tabular flex items-center gap-1.5"
              title={
                transport === 'p2p'
                  ? e2eEncrypted
                    ? 'Direct P2P · AES-GCM 256-bit E2E'
                    : 'Direct P2P · WebRTC DTLS'
                  : 'Encrypted relay active · establishing direct P2P'
              }
            >
              <span className="text-[#d9381e] leading-none">■</span>
              <span className="text-[#141413]">1 peer</span>
            </span>
          ) : (
            <span
              className="font-mono text-xs tabular text-[#6b6b66] flex items-center gap-1.5"
              title={
                signalingMode === 'relay'
                  ? 'Zero-server WSS signaling relay active'
                  : signalingMode === 'local'
                    ? 'Local BroadcastChannel fallback active'
                    : 'Connected to signaling server'
              }
            >
              <span className="leading-none">□</span>
              <span>{peerStatus === 'connecting' ? 'connecting' : 'waiting'}</span>
            </span>
          )}
        </div>

        <div className="flex items-center justify-end gap-3 md:gap-4">
          <button
            type="button"
            onClick={() => setDriveOpen(true)}
            className="font-mono text-xs text-[#6b6b66] hover:text-[#141413] underline underline-offset-4 cursor-pointer"
            title="Google Drive cloud backup"
          >
            {driveConnected ? 'drive ✓' : 'drive'}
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
                <span className="hidden sm:inline">refresh </span>
                <span aria-hidden="true">↻</span>
              </>
            )}
          </button>
          {!isStandalone && (
            <button
              type="button"
              onClick={() => setInstallOpen(true)}
              className="font-mono text-xs text-[#6b6b66] hover:text-[#141413] underline underline-offset-4 cursor-pointer"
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

      {/* Mobile Tab Bar */}
      <nav
        aria-label="Workspace panels"
        className="md:hidden h-10 shrink-0 grid grid-cols-2 border-b border-[#141413]"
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
        </button>
      </nav>

      {/* Two-Column Architectural Grid */}
      <main className="flex-1 min-h-0 grid grid-cols-1 md:grid-cols-2">
        {/* Column 01: beam */}
        <section
          onDragEnter={handleDragEnter}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={`${
            mobileTab === 'beam' ? 'flex' : 'hidden'
          } md:flex flex-col min-h-0 md:border-r md:border-[#141413] transition-colors ${
            isDragging ? 'bg-[#141413]/[0.05]' : 'bg-[#fcfcfb]'
          }`}
        >
          {/* Desktop column header */}
          <div className="hidden md:flex h-10 shrink-0 items-center justify-between px-6 border-b border-[#141413]">
            <div className="flex items-baseline gap-2.5">
              <span className="font-mono text-xs tabular text-[#6b6b66]">01</span>
              <h2 className="font-sans text-sm font-medium lowercase tracking-tight">
                beam
              </h2>
            </div>
            <span className="font-mono text-[11px] tabular text-[#6b6b66]">
              {transfers.length > 0
                ? `${formatIndex(transfers.length)} files · lossless`
                : 'original quality · lossless'}
            </span>
          </div>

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
              transfers.length === 0 ? 'flex-1 flex flex-col items-center justify-center' : 'py-9'
            }`}
          >
            <span className="font-mono text-xs text-[#141413] tracking-tight">
              {isDragging ? 'release to beam' : 'drop files or click to select'}
            </span>
            <span className="mt-2 block font-mono text-[11px] text-[#6b6b66]">
              {transport === 'p2p'
                ? 'bit-for-bit original quality · no compression'
                : peerStatus === 'connected'
                  ? 'linking direct p2p channel for lossless files…'
                  : 'waiting for peer · files queue automatically'}
            </span>
          </button>

          {/* Chronological transfer list */}
          {transfers.length > 0 && (
            <div className="flex-1 min-h-0 overflow-y-auto">
              <ul>
                {transfers.map((item) => {
                  const isActive = item.status === 'transferring' || item.status === 'queued';
                  const hasMediaUrl = Boolean(item.downloadUrl);
                  const isImage = hasMediaUrl && isImageMime(item.mimeType, item.name);
                  const isVideo = hasMediaUrl && isVideoMime(item.mimeType, item.name);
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

                      {/* Original-resolution lossless image/video inline preview */}
                      {isImage && item.downloadUrl && (
                        <div className="mt-3">
                          <button
                            type="button"
                            onClick={() => setPreviewTarget({ item, kind: 'image' })}
                            title="Click to inspect full-resolution preview"
                            className="block cursor-zoom-in border border-[rgba(20,20,19,0.2)] hover:border-[#141413] bg-[#fcfcfb] focus:outline-none"
                          >
                            <img
                              src={item.downloadUrl}
                              alt={item.name}
                              className="max-h-56 w-auto max-w-full object-contain block"
                            />
                          </button>
                        </div>
                      )}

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

                      {item.status === 'complete' && (
                        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] tabular text-[#6b6b66]">
                          <span>
                            {item.driveSyncState === 'remote'
                              ? 'stored in google drive · original quality'
                              : item.driveSyncState === 'loading'
                                ? 'loading from google drive…'
                                : item.driveSyncState === 'saving'
                                  ? `${item.direction === 'out' ? 'sent' : 'received'} · backing up to drive…`
                                  : item.driveSyncState === 'saved'
                                    ? `${item.direction === 'out' ? 'sent' : 'received'} · saved to drive`
                                    : `${item.direction === 'out' ? 'sent' : 'received'} · original quality`}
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
                                onClick={() => setPreviewTarget({ item, kind: mediaKind })}
                                className="text-[#141413] underline underline-offset-4 hover:opacity-70 cursor-pointer"
                              >
                                preview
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
          } md:flex flex-col min-h-0 bg-[#fcfcfb]`}
        >
          {/* Desktop column header */}
          <div className="hidden md:flex h-10 shrink-0 items-center justify-between px-6 border-b border-[#141413]">
            <div className="flex items-baseline gap-2.5">
              <span className="font-mono text-xs tabular text-[#6b6b66]">02</span>
              <h2 className="font-sans text-sm font-medium lowercase tracking-tight">
                notes
              </h2>
            </div>
            <span className="font-mono text-[11px] tabular text-[#6b6b66]">
              {notes.length > 0 ? `${formatIndex(notes.length)} entries` : 'synced clipboard'}
            </span>
          </div>

          {/* Top Composer */}
          <div className="shrink-0 border-b border-[#141413] px-4 md:px-6 pt-4 pb-3">
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={handleComposerKeyDown}
              rows={3}
              placeholder="paste text, link, or note…"
              className="w-full bg-transparent resize-none text-sm leading-relaxed text-[#141413] placeholder:text-[#6b6b66] focus:outline-none"
            />
            <div className="mt-2 flex items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => void handlePasteClipboard()}
                  className="font-mono text-xs text-[#141413] underline underline-offset-4 hover:opacity-70 cursor-pointer"
                >
                  paste clipboard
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

          {/* Live Synced Listing */}
          <div className="flex-1 min-h-0 overflow-y-auto">
            {sortedNotes.length === 0 ? (
              <div className="h-full flex items-center justify-center px-6">
                <p className="font-mono text-xs text-[#6b6b66]">
                  no notes yet · ctrl+enter to send
                </p>
              </div>
            ) : (
              <ul>
                {sortedNotes.map((note) => (
                  <li
                    key={note.id}
                    className="px-4 md:px-6 py-4 border-b border-[rgba(20,20,19,0.2)]"
                  >
                    <div className="flex items-center justify-between gap-4 mb-2 font-mono text-[11px] tabular">
                      <div className="flex items-center gap-2 text-[#6b6b66]">
                        <span>{formatTimestamp(note.createdAt)}</span>
                        <span>·</span>
                        <DeviceIcon device={note.device} />
                        <span className="text-[#141413]">{note.sender}</span>
                        {note.pinned && (
                          <>
                            <span>·</span>
                            <span className="text-[#141413]">pinned</span>
                          </>
                        )}
                      </div>

                      <div className="flex items-center gap-3.5 text-[#141413]">
                        <button
                          type="button"
                          onClick={() => void handleCopyNote(note)}
                          className="underline underline-offset-4 hover:opacity-70 cursor-pointer"
                        >
                          {copiedNoteId === note.id ? 'copied' : 'copy'}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleTogglePin(note)}
                          className="hover:underline underline-offset-4 text-[#6b6b66] hover:text-[#141413] cursor-pointer"
                        >
                          {note.pinned ? 'unpin' : 'pin'}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteNote(note.id)}
                          aria-label="Delete note"
                          className="text-[#6b6b66] hover:text-[#141413] cursor-pointer px-0.5"
                        >
                          ×
                        </button>
                      </div>
                    </div>

                    <p className="text-sm leading-relaxed text-[#141413] whitespace-pre-wrap break-words select-text">
                      {renderLinkedText(note.text)}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      </main>

      <InstallModal open={installOpen} onClose={() => setInstallOpen(false)} />
      <DriveModal open={driveOpen} onClose={() => setDriveOpen(false)} />
      <MediaPreviewModal
        item={previewTarget?.item ?? null}
        kind={previewTarget?.kind ?? null}
        onClose={() => setPreviewTarget(null)}
      />
    </div>
  );
}
