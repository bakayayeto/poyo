import { useEffect, useMemo, useState } from 'react';
import type { FileTransferItem, NoteItem } from '../types';
import { formatBytes, formatIndex, formatTimestamp } from '../utils/format';
import { DeviceIcon } from './DeviceIcon';
import { ReplyIcon } from './ReplyIcon';

export type VaultTab = 'media' | 'files' | 'links' | 'pinned';

interface RoomVaultDrawerProps {
  open: boolean;
  roomCode: string;
  transfers: FileTransferItem[];
  notes: NoteItem[];
  onClose: () => void;
  onPreviewMedia: (item: FileTransferItem, kind: 'image' | 'video') => void;
  onLoadFromDrive: (item: FileTransferItem, kind?: 'image' | 'video') => void;
  onUnpinNote: (note: NoteItem) => void;
}

const URL_FINDER = /https?:\/\/[^\s<>"')]+/g;

function isImage(item: FileTransferItem): boolean {
  return (
    item.mimeType.startsWith('image/') ||
    /\.(png|jpe?g|webp|gif|avif|bmp|svg|heic|heif)$/i.test(item.name)
  );
}

function isVideo(item: FileTransferItem): boolean {
  return (
    item.mimeType.startsWith('video/') ||
    /\.(mp4|webm|mov|m4v|ogv|mkv|3gp)$/i.test(item.name)
  );
}

function extractDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

export function RoomVaultDrawer({
  open,
  roomCode,
  transfers,
  notes,
  onClose,
  onPreviewMedia,
  onLoadFromDrive,
  onUnpinNote,
}: RoomVaultDrawerProps) {
  const [tab, setTab] = useState<VaultTab>('media');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  // Newest first (reversed from chronological transfer order)
  const newestTransfers = useMemo(() => [...transfers].reverse(), [transfers]);

  const mediaItems = useMemo(
    () => newestTransfers.filter((t) => isImage(t) || isVideo(t)),
    [newestTransfers]
  );

  const docFiles = useMemo(
    () => newestTransfers.filter((t) => !isImage(t) && !isVideo(t)),
    [newestTransfers]
  );

  const linkItems = useMemo(() => {
    const out: Array<{
      key: string;
      url: string;
      domain: string;
      createdAt: number;
      sender: 'you' | 'peer';
      device?: NoteItem['device'];
    }> = [];
    const seen = new Set<string>();
    const sorted = [...notes].sort((a, b) => b.createdAt - a.createdAt);

    for (const note of sorted) {
      if (note.deletedForEveryone) continue;
      const matches = note.text.match(URL_FINDER);
      if (!matches) continue;
      for (const rawUrl of matches) {
        const clean = rawUrl.replace(/[.,;:!?]+$/, '');
        if (seen.has(clean)) continue;
        seen.add(clean);
        out.push({
          key: `${note.id}-${clean}`,
          url: clean,
          domain: extractDomain(clean),
          createdAt: note.createdAt,
          sender: note.sender,
          device: note.device,
        });
      }
    }
    return out;
  }, [notes]);

  const pinnedNotes = useMemo(
    () =>
      notes
        .filter((n) => n.pinned && !n.deletedForEveryone)
        .sort((a, b) => b.createdAt - a.createdAt),
    [notes]
  );

  if (!open) return null;

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((curr) => (curr === key ? null : curr));
      }, 1500);
    } catch {
      // Ignore clipboard permission errors
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-[#141413]/45"
      role="dialog"
      aria-modal="true"
      aria-label={`Media, files, and links for room ${roomCode}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside className="w-full max-w-md h-full bg-[#fcfcfb] text-[#141413] border-l border-[#141413] flex flex-col">
        {/* Header */}
        <div className="h-12 shrink-0 px-5 border-b border-[#141413] flex items-center justify-between">
          <div className="flex items-baseline gap-2.5">
            <span className="font-sans text-sm font-medium lowercase tracking-tight">
              room media &amp; files
            </span>
            <span className="font-mono text-[11px] tabular text-[#6b6b66]">
              {roomCode}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close media drawer"
            className="font-mono text-sm text-[#6b6b66] hover:text-[#141413] cursor-pointer px-1"
          >
            ×
          </button>
        </div>

        {/* 4-Tab Bar: media | files | links | pinned */}
        <div className="h-10 shrink-0 grid grid-cols-4 border-b border-[#141413] font-mono text-[11px] tabular">
          {(
            [
              { id: 'media', label: 'media', count: mediaItems.length },
              { id: 'files', label: 'files', count: docFiles.length },
              { id: 'links', label: 'links', count: linkItems.length },
              { id: 'pinned', label: 'pinned', count: pinnedNotes.length },
            ] as Array<{ id: VaultTab; label: string; count: number }>
          ).map((t, idx) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`cursor-pointer flex items-center justify-center gap-1 ${
                idx < 3 ? 'border-r border-[#141413]' : ''
              } ${
                tab === t.id
                  ? 'bg-[#141413] text-[#fcfcfb]'
                  : 'bg-[#fcfcfb] text-[#6b6b66] hover:text-[#141413]'
              }`}
            >
              <span>{t.label}</span>
              <span className="opacity-70">{t.count}</span>
            </button>
          ))}
        </div>

        {/* Drawer Body */}
        <div className="flex-1 min-h-0 overflow-y-auto">
          {tab === 'media' &&
            (mediaItems.length === 0 ? (
              <div className="h-full flex items-center justify-center p-8 font-mono text-xs text-[#6b6b66]">
                no images or videos yet
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-[1px] bg-[rgba(20,20,19,0.2)] border-b border-[rgba(20,20,19,0.2)]">
                {mediaItems.map((item) => {
                  const vid = isVideo(item);
                  const kind: 'image' | 'video' = vid ? 'video' : 'image';
                  return (
                    <div
                      key={item.id}
                      className="bg-[#fcfcfb] flex flex-col justify-between"
                    >
                      {item.downloadUrl ? (
                        <button
                          type="button"
                          onClick={() => onPreviewMedia(item, kind)}
                          className="relative aspect-square w-full overflow-hidden bg-[#141413]/5 cursor-zoom-in focus:outline-none group"
                        >
                          {vid ? (
                            <>
                              <video
                                src={item.downloadUrl}
                                muted
                                playsInline
                                preload="metadata"
                                className="w-full h-full object-cover"
                              />
                              <span className="absolute top-2 left-2 px-1.5 py-0.5 bg-[#141413] text-[#fcfcfb] font-mono text-[10px]">
                                video
                              </span>
                            </>
                          ) : (
                            <img
                              src={item.previewUrl ?? item.downloadUrl}
                              alt={item.name}
                              className="w-full h-full object-cover group-hover:opacity-90 transition-opacity"
                            />
                          )}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onLoadFromDrive(item, kind)}
                          className="aspect-square w-full flex flex-col items-center justify-center p-4 bg-[#fcfcfb] font-mono text-[11px] text-[#6b6b66] hover:text-[#141413] cursor-pointer"
                        >
                          <span>{item.driveSyncState === 'loading' ? 'loading…' : 'in google drive'}</span>
                          <span className="mt-1 underline underline-offset-4 text-[#141413]">
                            load preview
                          </span>
                        </button>
                      )}

                      <div className="px-2.5 py-2 border-t border-[rgba(20,20,19,0.15)] flex items-center justify-between gap-2 font-mono text-[10px] tabular">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <DeviceIcon device={item.device} className="w-2.5 h-2.5" />
                          <span className="truncate text-[#141413]" title={item.name}>
                            {item.name}
                          </span>
                        </div>
                        {item.downloadUrl && (
                          <a
                            href={item.downloadUrl}
                            download={item.name}
                            title="Download original quality"
                            className="text-[#141413] underline underline-offset-2 shrink-0"
                          >
                            ↓
                          </a>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            ))}

          {tab === 'files' &&
            (docFiles.length === 0 ? (
              <div className="h-full flex items-center justify-center p-8 font-mono text-xs text-[#6b6b66]">
                no documents or audio files yet
              </div>
            ) : (
              <ul>
                {docFiles.map((item, idx) => (
                  <li
                    key={item.id}
                    className="px-5 py-3.5 border-b border-[rgba(20,20,19,0.2)] flex items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="font-mono text-[11px] tabular text-[#6b6b66] shrink-0">
                        {formatIndex(docFiles.length - idx)}
                      </span>
                      <DeviceIcon device={item.device} />
                      <div className="min-w-0">
                        <p className="text-xs text-[#141413] truncate" title={item.name}>
                          {item.name}
                        </p>
                        <p className="font-mono text-[10px] tabular text-[#6b6b66] mt-0.5">
                          {formatBytes(item.size)} ·{' '}
                          {item.direction === 'out'
                            ? '↑ out'
                            : item.senderName
                              ? `↓ ${item.senderName}`
                              : '↓ in'}
                        </p>
                      </div>
                    </div>

                    {item.downloadUrl ? (
                      <a
                        href={item.downloadUrl}
                        download={item.name}
                        className="font-mono text-[11px] text-[#141413] underline underline-offset-4 hover:opacity-70 shrink-0"
                      >
                        download
                      </a>
                    ) : item.driveFileId ? (
                      <button
                        type="button"
                        onClick={() => onLoadFromDrive(item)}
                        className="font-mono text-[11px] text-[#141413] underline underline-offset-4 hover:opacity-70 cursor-pointer shrink-0"
                      >
                        load
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            ))}

          {tab === 'links' &&
            (linkItems.length === 0 ? (
              <div className="h-full flex items-center justify-center p-8 font-mono text-xs text-[#6b6b66]">
                no shared links yet
              </div>
            ) : (
              <div>
                {linkItems.length >= 2 && (
                  <div className="px-5 py-2.5 border-b border-[rgba(20,20,19,0.2)] flex justify-end">
                    <button
                      type="button"
                      onClick={() =>
                        void copyText(
                          'all-links',
                          linkItems.map((l) => l.url).join('\n')
                        )
                      }
                      className="font-mono text-[11px] text-[#141413] underline underline-offset-4 cursor-pointer"
                    >
                      {copiedKey === 'all-links' ? 'copied all links' : 'copy all links'}
                    </button>
                  </div>
                )}
                <ul>
                  {linkItems.map((link) => (
                    <li
                      key={link.key}
                      className="px-5 py-3.5 border-b border-[rgba(20,20,19,0.2)]"
                    >
                      <div className="flex items-center justify-between gap-2 font-mono text-[10px] tabular text-[#6b6b66]">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span>{formatTimestamp(link.createdAt)}</span>
                          <span>·</span>
                          <DeviceIcon device={link.device} className="w-2.5 h-2.5" />
                          <span className="text-[#141413] truncate">{link.domain}</span>
                        </div>
                        <div className="flex items-center gap-3 shrink-0">
                          <button
                            type="button"
                            onClick={() => void copyText(link.key, link.url)}
                            className="text-[#141413] underline underline-offset-4 cursor-pointer"
                          >
                            {copiedKey === link.key ? 'copied' : 'copy'}
                          </button>
                          <a
                            href={link.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-[#141413] underline underline-offset-4"
                          >
                            open ↗
                          </a>
                        </div>
                      </div>
                      <a
                        href={link.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mt-1.5 block text-xs text-[#141413] break-all hover:underline underline-offset-4"
                      >
                        {link.url}
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            ))}

          {tab === 'pinned' &&
            (pinnedNotes.length === 0 ? (
              <div className="h-full flex items-center justify-center p-8 font-mono text-xs text-[#6b6b66]">
                no pinned notes yet
              </div>
            ) : (
              <ul>
                {pinnedNotes.map((note) => (
                  <li
                    key={note.id}
                    className="px-5 py-4 border-b border-[rgba(20,20,19,0.2)]"
                  >
                    <div className="flex items-center justify-between gap-2 font-mono text-[10px] tabular text-[#6b6b66] mb-1.5">
                      <div className="flex items-center gap-1.5">
                        {note.parentId && (
                          <ReplyIcon className="w-2.5 h-2.5 text-[#141413]" title="Reply submessage" />
                        )}
                        <span>{formatTimestamp(note.createdAt)}</span>
                        <span>·</span>
                        <DeviceIcon device={note.device} className="w-2.5 h-2.5" />
                        <span className="text-[#141413]">
                          {note.sender === 'you' ? 'you' : note.senderName || 'peer'}
                        </span>
                      </div>
                      <div className="flex items-center gap-3 text-[#141413]">
                        <button
                          type="button"
                          onClick={() => void copyText(note.id, note.text)}
                          className="underline underline-offset-4 cursor-pointer"
                        >
                          {copiedKey === note.id ? 'copied' : 'copy'}
                        </button>
                        <button
                          type="button"
                          onClick={() => onUnpinNote(note)}
                          className="text-[#6b6b66] hover:text-[#141413] underline underline-offset-4 cursor-pointer"
                        >
                          unpin
                        </button>
                      </div>
                    </div>
                    <p className="text-xs leading-relaxed text-[#141413] whitespace-pre-wrap break-words">
                      {note.text}
                    </p>
                  </li>
                ))}
              </ul>
            ))}
        </div>
      </aside>
    </div>
  );
}
