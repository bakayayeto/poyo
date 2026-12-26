import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  connectGoogleDrive,
  deleteDriveFile,
  deleteDriveRoomFolder,
  disconnectGoogleDrive,
  downloadDriveFileBlob,
  fetchDriveAccountInfo,
  getBakedGoogleClientId,
  getCachedDriveAccount,
  getDriveFileWebUrl,
  getGoogleClientId,
  isDriveAutoSyncEnabled,
  isDriveConnected,
  listDriveRoomFiles,
  listDriveRooms,
  renameDriveFile,
  setCustomGoogleClientId,
  setDriveAutoSyncEnabled,
  subscribeDriveAuth,
  type DriveAccountInfo,
  type DriveRemoteFile,
  type DriveRoomFolder,
} from '../cloud/googleDrive';
import { formatBytes, formatIndex } from '../utils/format';

interface DriveModalProps {
  open: boolean;
  activeRoomCode?: string;
  onClose: () => void;
  onSyncNow?: () => void;
}

type DriveTab = 'status' | 'files';

export function DriveModal({
  open,
  activeRoomCode,
  onClose,
  onSyncNow,
}: DriveModalProps) {
  const bakedClientId = getBakedGoogleClientId();
  const [clientId, setClientId] = useState<string>(() => getGoogleClientId());
  const [connected, setConnected] = useState<boolean>(() => isDriveConnected());
  const [account, setAccount] = useState<DriveAccountInfo | null>(() =>
    getCachedDriveAccount()
  );
  const [autoSync, setAutoSync] = useState<boolean>(() => isDriveAutoSyncEnabled());
  const [tab, setTab] = useState<DriveTab>('status');
  const [busy, setBusy] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedOrigin, setCopiedOrigin] = useState<boolean>(false);

  // Drive File Manager state
  const [rooms, setRooms] = useState<DriveRoomFolder[]>([]);
  const [selectedRoom, setSelectedRoom] = useState<string>(activeRoomCode || '');
  const [files, setFiles] = useState<DriveRemoteFile[]>([]);
  const [loadingFiles, setLoadingFiles] = useState<boolean>(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState<string>('');
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const syncState = () => {
      setConnected(isDriveConnected());
      setAccount(getCachedDriveAccount());
      setAutoSync(isDriveAutoSyncEnabled());
    };
    return subscribeDriveAuth(syncState);
  }, []);

  const refreshFileManager = useCallback(
    async (roomOverride?: string) => {
      if (!isDriveConnected()) return;
      setLoadingFiles(true);
      setError(null);
      try {
        const fetchedRooms = await listDriveRooms();
        setRooms(fetchedRooms);

        const targetRoom =
          roomOverride ||
          selectedRoom ||
          activeRoomCode ||
          fetchedRooms[0]?.roomCode ||
          '';
        setSelectedRoom(targetRoom);

        if (targetRoom) {
          const roomFiles = await listDriveRoomFiles(targetRoom);
          setFiles(roomFiles);
        } else {
          setFiles([]);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to browse Drive files');
      } finally {
        setLoadingFiles(false);
      }
    },
    [activeRoomCode, selectedRoom]
  );

  useEffect(() => {
    if (!open) {
      setError(null);
      setRenamingId(null);
      return;
    }

    if (activeRoomCode) {
      setSelectedRoom(activeRoomCode);
    }

    if (isDriveConnected() && !getCachedDriveAccount()) {
      void fetchDriveAccountInfo()
        .then((info) => setAccount(info))
        .catch(() => undefined);
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, activeRoomCode]);

  useEffect(() => {
    if (open && connected && tab === 'files') {
      void refreshFileManager();
    }
  }, [open, connected, tab, refreshFileManager]);

  if (!open) return null;

  const currentOrigin = window.location.origin;

  const handleConnect = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const info = await connectGoogleDrive(bakedClientId || clientId);
      setAccount(info);
      setConnected(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Google Drive connection failed');
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = () => {
    disconnectGoogleDrive();
    setConnected(false);
    setAccount(null);
    setRooms([]);
    setFiles([]);
    setTab('status');
    setError(null);
  };

  const handleToggleAutoSync = () => {
    const next = !autoSync;
    setAutoSync(next);
    setDriveAutoSyncEnabled(next);
  };

  const handleCopyOrigin = async () => {
    try {
      await navigator.clipboard.writeText(currentOrigin);
      setCopiedOrigin(true);
      window.setTimeout(() => setCopiedOrigin(false), 1500);
    } catch {
      // Ignore clipboard permission errors
    }
  };

  const handleSelectRoom = async (roomCode: string) => {
    setSelectedRoom(roomCode);
    setRenamingId(null);
    await refreshFileManager(roomCode);
  };

  const handleDownloadDriveFile = async (file: DriveRemoteFile) => {
    setActionBusyId(file.id);
    try {
      const blob = await downloadDriveFileBlob(file.id);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = file.name;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Download failed');
    } finally {
      setActionBusyId(null);
    }
  };

  const handleCommitRename = async (fileId: string) => {
    const clean = renameDraft.trim();
    if (!clean) {
      setRenamingId(null);
      return;
    }
    setActionBusyId(fileId);
    try {
      await renameDriveFile(fileId, clean);
      setFiles((prev) => prev.map((f) => (f.id === fileId ? { ...f, name: clean } : f)));
      setRenamingId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Rename failed');
    } finally {
      setActionBusyId(null);
    }
  };

  const handleDeleteFile = async (fileId: string) => {
    setActionBusyId(fileId);
    try {
      await deleteDriveFile(fileId);
      setFiles((prev) => prev.filter((f) => f.id !== fileId));
      onSyncNow?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setActionBusyId(null);
    }
  };

  const handleDeleteRoomFolder = async (roomCode: string) => {
    setLoadingFiles(true);
    try {
      await deleteDriveRoomFolder(roomCode);
      const nextRooms = rooms.filter((r) => r.roomCode !== roomCode);
      setRooms(nextRooms);
      const fallback = nextRooms[0]?.roomCode || '';
      setSelectedRoom(fallback);
      if (fallback) {
        setFiles(await listDriveRoomFiles(fallback));
      } else {
        setFiles([]);
      }
      onSyncNow?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete room folder');
    } finally {
      setLoadingFiles(false);
    }
  };

  const quotaPct =
    account && account.limitBytes > 0
      ? Math.min(100, (account.usageBytes / account.limitBytes) * 100)
      : 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#141413]/45 p-4 md:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="Google Drive cloud storage"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-xl bg-[#fcfcfb] text-[#141413] border border-[#141413] flex flex-col max-h-[85dvh]">
        {/* Header */}
        <div className="h-12 shrink-0 px-5 md:px-6 border-b border-[#141413] flex items-center justify-between">
          <div className="flex items-baseline gap-2.5">
            <span className="font-sans text-sm font-medium lowercase tracking-tight">
              google drive storage
            </span>
            <span className="font-mono text-[11px] text-[#6b6b66]">
              {connected ? 'connected · auto-refresh' : 'private · drive.file'}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Google Drive dialog"
            className="font-mono text-sm text-[#6b6b66] hover:text-[#141413] cursor-pointer px-1"
          >
            ×
          </button>
        </div>

        {/* Connected Tabs: 01 status | 02 files */}
        {connected && (
          <div className="h-10 shrink-0 grid grid-cols-2 border-b border-[#141413] font-mono text-xs">
            <button
              type="button"
              onClick={() => setTab('status')}
              className={`border-r border-[#141413] cursor-pointer ${
                tab === 'status'
                  ? 'bg-[#141413] text-[#fcfcfb]'
                  : 'bg-[#fcfcfb] text-[#6b6b66] hover:text-[#141413]'
              }`}
            >
              01 status
            </button>
            <button
              type="button"
              onClick={() => setTab('files')}
              className={`cursor-pointer ${
                tab === 'files'
                  ? 'bg-[#141413] text-[#fcfcfb]'
                  : 'bg-[#fcfcfb] text-[#6b6b66] hover:text-[#141413]'
              }`}
            >
              02 drive files
            </button>
          </div>
        )}

        {connected ? (
          tab === 'status' ? (
            <div className="p-6 space-y-5 overflow-y-auto">
              <div className="border-b border-[rgba(20,20,19,0.2)] pb-4 space-y-2 font-mono text-xs">
                <div className="flex items-baseline justify-between gap-4">
                  <span className="text-[#6b6b66]">account</span>
                  <span className="text-[#141413] truncate">
                    {account?.email || 'signed in'}
                  </span>
                </div>
                {account && account.limitBytes > 0 && (
                  <div className="space-y-1.5">
                    <div className="flex items-baseline justify-between gap-4 tabular">
                      <span className="text-[#6b6b66]">storage</span>
                      <span className="text-[#141413]">
                        {formatBytes(account.usageBytes)} / {formatBytes(account.limitBytes)}
                      </span>
                    </div>
                    <div className="w-full h-[2px] bg-[rgba(20,20,19,0.15)]">
                      <div
                        className="h-full bg-[#141413]"
                        style={{ width: `${Math.max(1, quotaPct)}%` }}
                      />
                    </div>
                  </div>
                )}
                <div className="flex items-baseline justify-between gap-4">
                  <span className="text-[#6b6b66]">folder</span>
                  <span className="text-[#141413]">My Drive / poyo / &lt;room&gt;</span>
                </div>
              </div>

              <div className="flex items-center justify-between gap-4">
                <div>
                  <p className="text-sm text-[#141413]">auto-backup notes &amp; beamed files</p>
                  <p className="font-mono text-[11px] text-[#6b6b66] mt-0.5">
                    saves original quality &amp; hands off large files when P2P is firewalled
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleToggleAutoSync}
                  className={`h-8 px-3 font-mono text-xs border border-[#141413] cursor-pointer shrink-0 ${
                    autoSync
                      ? 'bg-[#141413] text-[#fcfcfb]'
                      : 'bg-[#fcfcfb] text-[#141413]'
                  }`}
                >
                  {autoSync ? 'on' : 'off'}
                </button>
              </div>

              {error && (
                <p className="font-mono text-[11px] text-[#d9381e]">{error}</p>
              )}

              <div className="pt-2 flex items-center justify-between gap-4">
                <div className="flex items-center gap-4">
                  <button
                    type="button"
                    onClick={handleDisconnect}
                    className="font-mono text-xs text-[#6b6b66] hover:text-[#141413] underline underline-offset-4 cursor-pointer"
                  >
                    disconnect
                  </button>
                  {onSyncNow && (
                    <button
                      type="button"
                      onClick={() => {
                        onSyncNow();
                        onClose();
                      }}
                      className="font-mono text-xs text-[#141413] underline underline-offset-4 hover:opacity-70 cursor-pointer"
                    >
                      sync now ↻
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  onClick={onClose}
                  className="h-10 px-5 bg-[#141413] text-[#fcfcfb] font-mono text-xs cursor-pointer hover:bg-[#141413]/90"
                >
                  done
                </button>
              </div>
            </div>
          ) : (
            /* Tab 02: In-App Google Drive Room Browser & File Manager */
            <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
              <div className="shrink-0 px-5 py-3 border-b border-[rgba(20,20,19,0.2)] flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
                  <span className="text-[#6b6b66]">room:</span>
                  {rooms.length === 0 ? (
                    <span className="text-[#6b6b66]">none yet</span>
                  ) : (
                    rooms.map((r) => (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => void handleSelectRoom(r.roomCode)}
                        className={`px-2 py-0.5 border cursor-pointer tabular ${
                          selectedRoom === r.roomCode
                            ? 'border-[#141413] bg-[#141413] text-[#fcfcfb]'
                            : 'border-[rgba(20,20,19,0.2)] text-[#6b6b66] hover:text-[#141413]'
                        }`}
                      >
                        {r.roomCode}
                      </button>
                    ))
                  )}
                </div>

                <div className="flex items-center gap-3 font-mono text-[11px]">
                  <button
                    type="button"
                    onClick={() => void refreshFileManager(selectedRoom)}
                    className="text-[#6b6b66] hover:text-[#141413] underline underline-offset-4 cursor-pointer"
                  >
                    reload ↻
                  </button>
                  {selectedRoom && (
                    <button
                      type="button"
                      onClick={() => void handleDeleteRoomFolder(selectedRoom)}
                      className="text-[#6b6b66] hover:text-[#d9381e] underline underline-offset-4 cursor-pointer"
                    >
                      delete room
                    </button>
                  )}
                </div>
              </div>

              {error && (
                <p className="shrink-0 px-5 py-2 border-b border-[rgba(20,20,19,0.2)] font-mono text-[11px] text-[#d9381e]">
                  {error}
                </p>
              )}

              <div className="flex-1 min-h-0 overflow-y-auto">
                {loadingFiles ? (
                  <div className="py-12 text-center font-mono text-xs text-[#6b6b66]">
                    loading drive folder…
                  </div>
                ) : files.length === 0 ? (
                  <div className="py-12 text-center font-mono text-xs text-[#6b6b66]">
                    no files in My Drive / poyo / {selectedRoom || '—'}
                  </div>
                ) : (
                  <ul>
                    {files.map((file, idx) => {
                      const isRenaming = renamingId === file.id;
                      const isBusy = actionBusyId === file.id;
                      return (
                        <li
                          key={file.id}
                          className="px-5 py-3 border-b border-[rgba(20,20,19,0.2)]"
                        >
                          <div className="flex items-center justify-between gap-3">
                            <div className="flex items-baseline gap-2.5 min-w-0 flex-1">
                              <span className="font-mono text-[11px] tabular text-[#6b6b66] shrink-0">
                                {formatIndex(idx + 1)}
                              </span>
                              {isRenaming ? (
                                <form
                                  onSubmit={(e) => {
                                    e.preventDefault();
                                    void handleCommitRename(file.id);
                                  }}
                                  className="flex-1 flex items-center gap-2"
                                >
                                  <input
                                    type="text"
                                    value={renameDraft}
                                    onChange={(e) => setRenameDraft(e.target.value)}
                                    autoFocus
                                    className="flex-1 bg-transparent border-b border-[#141413] text-xs font-mono text-[#141413] focus:outline-none"
                                  />
                                  <button
                                    type="submit"
                                    className="font-mono text-[11px] text-[#141413] underline underline-offset-4 cursor-pointer"
                                  >
                                    save
                                  </button>
                                </form>
                              ) : (
                                <span
                                  className="text-xs text-[#141413] truncate"
                                  title={file.name}
                                >
                                  {file.name}
                                </span>
                              )}
                            </div>

                            <span className="font-mono text-[11px] tabular text-[#6b6b66] shrink-0">
                              {formatBytes(file.size)}
                            </span>
                          </div>

                          <div className="mt-2 flex items-center justify-end gap-3.5 font-mono text-[11px]">
                            <a
                              href={getDriveFileWebUrl(file.id)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-[#6b6b66] hover:text-[#141413] underline underline-offset-4"
                            >
                              open ↗
                            </a>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => {
                                setRenamingId(isRenaming ? null : file.id);
                                setRenameDraft(file.name);
                              }}
                              className="text-[#6b6b66] hover:text-[#141413] underline underline-offset-4 cursor-pointer"
                            >
                              {isRenaming ? 'cancel' : 'rename'}
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleDownloadDriveFile(file)}
                              className="text-[#141413] underline underline-offset-4 hover:opacity-70 cursor-pointer disabled:opacity-40"
                            >
                              {isBusy ? '…' : 'download'}
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleDeleteFile(file.id)}
                              aria-label={`Delete ${file.name} from Google Drive`}
                              className="text-[#6b6b66] hover:text-[#d9381e] cursor-pointer px-0.5"
                            >
                              ×
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </div>
          )
        ) : (
          <form onSubmit={(e) => void handleConnect(e)} className="p-6 space-y-5">
            <p className="text-sm text-[#141413] leading-relaxed">
              Back up saved rooms, notes, and original-quality images &amp; videos directly to your own Google Drive (<span className="font-mono text-xs">My Drive/poyo/</span>). Only files created by poyo are accessible.
            </p>

            {!bakedClientId && (
              <div>
                <label
                  htmlFor="poyo-google-client-id"
                  className="block font-mono text-[11px] uppercase tracking-wider text-[#6b6b66] mb-2"
                >
                  google oauth client id
                </label>
                <input
                  id="poyo-google-client-id"
                  type="text"
                  value={clientId}
                  onChange={(e) => {
                    setClientId(e.target.value);
                    setCustomGoogleClientId(e.target.value);
                  }}
                  placeholder="1234567890-xxxx.apps.googleusercontent.com"
                  spellCheck={false}
                  autoComplete="off"
                  className="w-full bg-transparent border-0 border-b border-[#141413] pb-2 font-mono text-xs text-[#141413] placeholder:text-[#6b6b66]/50 focus:outline-none"
                />

                <div className="mt-4 pt-4 border-t border-[rgba(20,20,19,0.2)] font-mono text-[11px] text-[#6b6b66] space-y-1.5 leading-relaxed">
                  <p className="text-[#141413]">one-time setup (google cloud console):</p>
                  <p>1. enable &ldquo;google drive api&rdquo; in a free project.</p>
                  <p>2. oauth consent screen → external (testing) → add your gmail as test user.</p>
                  <p>3. credentials → oauth client id (web app) → authorized js origin:</p>
                  <div className="flex items-center justify-between gap-2 pt-1 text-[#141413]">
                    <span className="truncate">{currentOrigin}</span>
                    <button
                      type="button"
                      onClick={() => void handleCopyOrigin()}
                      className="underline underline-offset-4 cursor-pointer shrink-0"
                    >
                      {copiedOrigin ? 'copied' : 'copy'}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {error && (
              <p className="font-mono text-[11px] text-[#d9381e] leading-relaxed">
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={busy || (!bakedClientId && !clientId.trim())}
              className="w-full h-11 px-5 bg-[#141413] text-[#fcfcfb] font-mono text-xs tracking-tight flex items-center justify-between cursor-pointer hover:bg-[#141413]/90 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <span>{busy ? 'connecting to google drive…' : 'connect google drive'}</span>
              <span aria-hidden="true">→</span>
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
