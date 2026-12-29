import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getCustomDisplayName } from '../p2p/friendsManager';
import { PeerManager } from '../p2p/peerManager';
import type {
  ConnectionTransport,
  NoteItem,
  NoteRecord,
  NotesAppMessage,
  PeerStatus,
} from '../types';
import { detectDeviceType, formatTimestamp, generateId } from '../utils/format';
import {
  deleteSavedRoom,
  loadSavedRooms,
  notesStorageKey,
  saveFileToArchive,
  upsertSavedRoom,
} from '../utils/storage';
import { DeviceIcon } from './DeviceIcon';
import { ReplyIcon } from './ReplyIcon';

interface WidgetViewProps {
  initialRoomCode: string;
  onOpenFullApp: (roomCode: string) => void;
}

function loadNotes(code: string): NoteItem[] {
  try {
    const raw = localStorage.getItem(notesStorageKey(code));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as NoteItem[]) : [];
  } catch {
    return [];
  }
}

export function WidgetView({ initialRoomCode, onOpenFullApp }: WidgetViewProps) {
  const localDevice = useMemo(() => detectDeviceType(), []);
  const [savedRooms] = useState(() => loadSavedRooms());
  const [roomCode, setRoomCode] = useState<string>(initialRoomCode);
  const [peerStatus, setPeerStatus] = useState<PeerStatus>('waiting');
  const [peerCount, setPeerCount] = useState<number>(0);
  const [, setTransport] = useState<ConnectionTransport>('none');
  const [notes, setNotes] = useState<NoteItem[]>(() => loadNotes(initialRoomCode));
  const [draft, setDraft] = useState<string>('');
  const [statusToast, setStatusToast] = useState<string | null>(null);

  const peerRef = useRef<PeerManager | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setNotes(loadNotes(roomCode));
  }, [roomCode]);

  useEffect(() => {
    try {
      localStorage.setItem(notesStorageKey(roomCode), JSON.stringify(notes));
    } catch {
      // Ignore storage errors
    }
  }, [roomCode, notes]);

  const handleNotesMsg = useCallback((msg: NotesAppMessage) => {
    if (msg.type === 'note-add') {
      setNotes((prev) =>
        prev.some((n) => n.id === msg.note.id)
          ? prev
          : [{ ...msg.note, sender: 'peer' }, ...prev]
      );
    } else if (msg.type === 'note-delete') {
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
    } else if (msg.type === 'room-delete-all') {
      setNotes([]);
      setStatusToast('room deleted by owner');
      void deleteSavedRoom(roomCode);
      peerRef.current?.disconnect();
    } else if (msg.type === 'notes-sync') {
      setNotes((prev) => {
        const byId = new Map(prev.map((n) => [n.id, n]));
        for (const n of msg.notes) {
          const existing = byId.get(n.id);
          if (!existing) {
            byId.set(n.id, { ...n, sender: 'peer' });
          } else if (n.deletedForEveryone && !existing.deletedForEveryone) {
            byId.set(n.id, {
              ...existing,
              text: '',
              pinned: false,
              deletedForEveryone: true,
              deletedBy: n.deletedBy,
              deletedAt: n.deletedAt,
              updatedAt: n.updatedAt ?? n.deletedAt ?? Date.now(),
            });
          }
        }
        return Array.from(byId.values()).sort((a, b) => b.createdAt - a.createdAt);
      });
    }
  }, [roomCode]);

  useEffect(() => {
    const manager = new PeerManager(roomCode, {
      onStatusChange: (status, nextTransport, count) => {
        setPeerStatus(status);
        setTransport(nextTransport);
        setPeerCount(count);
      },
      onSignalingModeChange: () => undefined,
      onEncryptionChange: () => undefined,
      onNotesMessage: handleNotesMsg,
      onIncomingFileStart: (meta) => setStatusToast(`receiving ${meta.name}…`),
      onIncomingFileProgress: () => undefined,
      onIncomingFileComplete: (meta, _url, _speed, blob) => {
        if (blob) {
          void saveFileToArchive({
            id: meta.id,
            roomCode,
            index: 1,
            name: meta.name,
            size: meta.size,
            mimeType: meta.mimeType,
            direction: 'in',
            device: meta.device,
            blob,
          });
        }
        setStatusToast(`received ${meta.name}`);
        window.setTimeout(() => setStatusToast(null), 2500);
      },
      onIncomingFileError: () => setStatusToast('transfer failed'),
      onOutgoingFileProgress: () => undefined,
      onOutgoingFileComplete: () => {
        setStatusToast('file beamed ✓');
        window.setTimeout(() => setStatusToast(null), 2200);
      },
      onOutgoingFileError: () => setStatusToast('beam failed'),
    });

    peerRef.current = manager;
    manager.connect();
    return () => {
      manager.disconnect();
      peerRef.current = null;
    };
  }, [roomCode, handleNotesMsg]);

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
    upsertSavedRoom({
      roomCode,
      lastActiveAt: Date.now(),
      noteCount: notes.length + 1,
      fileCount: 0,
      lastPreview: text.slice(0, 64),
    });
    void peerRef.current?.sendNotesAppMessage({ type: 'note-add', note: record });
  };

  const handleQuickFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const items = Array.from(files).map((file) => {
      const id = generateId();
      void saveFileToArchive({
        id,
        roomCode,
        index: 1,
        name: file.name,
        size: file.size,
        mimeType: file.type || 'application/octet-stream',
        direction: 'out',
        device: localDevice,
        blob: file,
      });
      return { id, file };
    });
    peerRef.current?.enqueueFiles(items);
    setStatusToast(`beaming ${items.length} file${items.length > 1 ? 's' : ''}…`);
  };

  return (
    <div className="min-h-dvh flex flex-col bg-[#fcfcfb] text-[#141413]">
      {/* Compact Widget Top Bar */}
      <header className="h-11 px-3.5 border-b border-[#141413] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-mono text-xs tabular">
          <span className="font-sans font-medium text-sm lowercase">poyo</span>
          <span className="text-[rgba(20,20,19,0.25)]">/</span>
          <span>{roomCode}</span>
        </div>

        <div className="flex items-center gap-3 font-mono text-[11px] tabular">
          {peerStatus === 'connected' ? (
            <span className="flex items-center gap-1 text-[#141413]">
              <span className="text-[#d9381e]">■</span>
              <span>{peerCount <= 1 ? '1 peer' : `${peerCount} peers`}</span>
            </span>
          ) : (
            <span className="text-[#6b6b66]">□ waiting</span>
          )}
          <button
            type="button"
            onClick={() => onOpenFullApp(roomCode)}
            className="text-[#141413] underline underline-offset-4 cursor-pointer"
          >
            full ↗
          </button>
        </div>
      </header>

      {/* Saved Room Quick Switcher */}
      {savedRooms.length > 1 && (
        <div className="px-3.5 py-2 border-b border-[rgba(20,20,19,0.2)] flex items-center gap-2 overflow-x-auto font-mono text-[11px]">
          {savedRooms.slice(0, 6).map((r) => (
            <button
              key={r.roomCode}
              type="button"
              onClick={() => setRoomCode(r.roomCode)}
              className={`px-2 py-0.5 border shrink-0 cursor-pointer tabular ${
                roomCode === r.roomCode
                  ? 'border-[#141413] bg-[#141413] text-[#fcfcfb]'
                  : 'border-[rgba(20,20,19,0.2)] text-[#6b6b66]'
              }`}
            >
              {r.title ? `${r.roomCode} · ${r.title}` : r.roomCode}
            </button>
          ))}
        </div>
      )}

      {/* Quick Beam + Quick Send Controls */}
      <div className="p-3.5 border-b border-[#141413] space-y-2.5">
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            handleQuickFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="w-full h-10 px-4 bg-[#141413] text-[#fcfcfb] font-mono text-xs flex items-center justify-between cursor-pointer hover:bg-[#141413]/90"
        >
          <span>{statusToast || 'beam photo / file'}</span>
          <span aria-hidden="true">↑</span>
        </button>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleSendNote();
          }}
          className="flex items-center gap-2"
        >
          <input
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="quick note or link…"
            className="flex-1 h-9 px-2.5 border border-[#141413] bg-transparent text-xs text-[#141413] placeholder:text-[#6b6b66] focus:outline-none"
          />
          <button
            type="submit"
            disabled={!draft.trim()}
            className="h-9 px-3.5 border border-[#141413] bg-[#fcfcfb] font-mono text-xs text-[#141413] cursor-pointer disabled:opacity-40"
          >
            send
          </button>
        </form>
      </div>

      {/* Latest Notes (Newest on Top) */}
      <div className="flex-1 overflow-y-auto">
        {notes.length === 0 ? (
          <div className="p-6 text-center font-mono text-[11px] text-[#6b6b66]">
            ready to beam &amp; sync
          </div>
        ) : (
          <ul>
            {notes.slice(0, 8).map((n) => (
              <li
                key={n.id}
                className="px-3.5 py-2.5 border-b border-[rgba(20,20,19,0.2)]"
              >
                <div className="flex items-center gap-1.5 font-mono text-[10px] tabular text-[#6b6b66]">
                  {n.parentId && (
                    <ReplyIcon className="w-2.5 h-2.5 text-[#141413]" title="Reply submessage" />
                  )}
                  <span>{formatTimestamp(n.createdAt)}</span>
                  <span>·</span>
                  <DeviceIcon device={n.device} className="w-2.5 h-2.5" />
                  <span className="text-[#141413]">
                    {n.sender === 'you' ? 'you' : n.senderName || 'peer'}
                  </span>
                </div>
                {n.deletedForEveryone ? (
                  <p className="mt-1 font-mono text-[11px] italic text-[#6b6b66]">
                    deleted a message
                  </p>
                ) : (
                  <p className="mt-1 text-xs text-[#141413] line-clamp-2 break-words">
                    {n.text}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
