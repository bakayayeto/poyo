import { useEffect, useState, type FormEvent } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import {
  isDriveConnected,
  listDriveRooms,
  subscribeDriveAuth,
} from '../cloud/googleDrive';
import { useAppUpdate } from '../hooks/useAppUpdate';
import { usePwaInstall } from '../hooks/usePwaInstall';
import {
  buildRoomUrl,
  formatIndex,
  formatTimestamp,
  generateRoomCode,
  normalizeRoomCode,
} from '../utils/format';
import {
  deleteSavedRoom,
  loadSavedRooms,
  type SavedRoomSummary,
} from '../utils/storage';
import { DriveModal } from './DriveModal';
import { InstallModal } from './InstallModal';

interface LandingGateProps {
  initialRoomCode: string;
  onEnterRoom: (roomCode: string) => void;
}

interface RoomListItem extends SavedRoomSummary {
  inDrive?: boolean;
}

export function LandingGate({ initialRoomCode, onEnterRoom }: LandingGateProps) {
  const [roomCode, setRoomCode] = useState<string>(initialRoomCode);
  const [showQr, setShowQr] = useState<boolean>(false);
  const [installOpen, setInstallOpen] = useState<boolean>(false);
  const [driveOpen, setDriveOpen] = useState<boolean>(false);
  const [driveConnected, setDriveConnected] = useState<boolean>(() => isDriveConnected());
  const [savedRooms, setSavedRooms] = useState<RoomListItem[]>(() => loadSavedRooms());

  const { isStandalone } = usePwaInstall();
  const { isRefreshing, refreshApp } = useAppUpdate(false);

  useEffect(() => {
    const syncDrive = () => setDriveConnected(isDriveConnected());
    return subscribeDriveAuth(syncDrive);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const localRooms = loadSavedRooms();

    if (!driveConnected) {
      setSavedRooms(localRooms);
      return;
    }

    void listDriveRooms()
      .then((driveFolders) => {
        if (cancelled) return;
        const byCode = new Map<string, RoomListItem>();
        for (const r of localRooms) {
          byCode.set(r.roomCode, { ...r });
        }
        for (const folder of driveFolders) {
          const existing = byCode.get(folder.roomCode);
          if (existing) {
            byCode.set(folder.roomCode, {
              ...existing,
              lastActiveAt: Math.max(existing.lastActiveAt, folder.modifiedTime),
              inDrive: true,
            });
          } else {
            byCode.set(folder.roomCode, {
              roomCode: folder.roomCode,
              lastActiveAt: folder.modifiedTime,
              noteCount: 0,
              fileCount: 0,
              lastPreview: 'stored in google drive',
              inDrive: true,
            });
          }
        }
        setSavedRooms(
          Array.from(byCode.values()).sort((a, b) => b.lastActiveAt - a.lastActiveAt)
        );
      })
      .catch(() => {
        if (!cancelled) setSavedRooms(localRooms);
      });

    return () => {
      cancelled = true;
    };
  }, [driveConnected]);

  const normalized = normalizeRoomCode(roomCode);
  const canEnter = normalized.length >= 2;
  const shareUrl = canEnter ? buildRoomUrl(normalized) : '';

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!canEnter) return;
    onEnterRoom(normalized);
  };

  const handleRegenerate = () => {
    setRoomCode(generateRoomCode());
  };

  const handleDeleteRoom = async (code: string) => {
    await deleteSavedRoom(code);
    setSavedRooms((prev) => prev.filter((r) => r.roomCode !== code));
  };

  return (
    <div className="min-h-dvh flex flex-col bg-[#fcfcfb] text-[#141413]">
      {/* Top monograph header band */}
      <header className="border-b border-[#141413] px-6 py-6 md:px-10 md:py-8">
        <h1 className="wordmark font-medium lowercase select-none">poyo</h1>
        <p className="mt-3 font-mono text-xs tracking-tight text-[#6b6b66]">
          p2p file &amp; note transfer
        </p>
      </header>

      {/* Center architectural pairing block */}
      <main className="flex-1 flex flex-col items-center justify-center px-6 py-12 md:px-10">
        <form onSubmit={handleSubmit} className="w-full max-w-md">
          <div className="flex items-baseline justify-between mb-3">
            <label
              htmlFor="poyo-room-code"
              className="font-mono text-xs text-[#6b6b66] uppercase tracking-wider"
            >
              room code
            </label>
            <div className="flex items-center gap-4 font-mono text-xs">
              <button
                type="button"
                onClick={handleRegenerate}
                className="text-[#6b6b66] hover:text-[#141413] underline underline-offset-4 cursor-pointer"
              >
                new
              </button>
              <button
                type="button"
                onClick={() => setShowQr((prev) => !prev)}
                disabled={!canEnter}
                className="text-[#141413] underline underline-offset-4 cursor-pointer disabled:opacity-40"
              >
                {showQr ? 'hide qr' : 'show qr'}
              </button>
            </div>
          </div>

          <input
            id="poyo-room-code"
            type="text"
            value={roomCode}
            onChange={(e) => setRoomCode(normalizeRoomCode(e.target.value))}
            placeholder="PY-42"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            className="w-full bg-transparent border-0 border-b border-[#141413] pb-3 font-mono text-3xl md:text-4xl tracking-[0.06em] tabular text-[#141413] placeholder:text-[#6b6b66]/40 focus:outline-none"
          />

          {showQr && canEnter && (
            <div className="mt-6 pt-6 border-t border-[rgba(20,20,19,0.2)] flex items-start gap-6">
              <div className="border border-[#141413] p-2 bg-[#fcfcfb] shrink-0">
                <QRCodeSVG
                  value={shareUrl}
                  size={148}
                  bgColor="#fcfcfb"
                  fgColor="#141413"
                  level="M"
                />
              </div>
              <div className="font-mono text-xs text-[#6b6b66] leading-relaxed">
                <p className="text-[#141413] mb-1">scan to pair</p>
                <p>opens room {normalized} directly on phone or tablet.</p>
              </div>
            </div>
          )}

          <div className="mt-8">
            <button
              type="submit"
              disabled={!canEnter}
              className="w-full h-12 px-6 bg-[#141413] text-[#fcfcfb] font-mono text-sm tracking-tight flex items-center justify-between cursor-pointer hover:bg-[#141413]/90 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <span>enter room</span>
              <span aria-hidden="true">→</span>
            </button>
          </div>
        </form>

        {/* Saved Conversations Archive */}
        {savedRooms.length > 0 && (
          <section className="w-full max-w-md mt-12">
            <div className="flex items-baseline justify-between pb-2 border-b border-[#141413]">
              <h2 className="font-mono text-xs text-[#6b6b66] uppercase tracking-wider">
                saved rooms
              </h2>
              <span className="font-mono text-[11px] tabular text-[#6b6b66]">
                {formatIndex(savedRooms.length)}
              </span>
            </div>

            <ul>
              {savedRooms.map((room) => (
                <li
                  key={room.roomCode}
                  className="border-b border-[rgba(20,20,19,0.2)] flex items-center justify-between gap-3 py-3"
                >
                  <button
                    type="button"
                    onClick={() => onEnterRoom(room.roomCode)}
                    className="flex-1 min-w-0 text-left group cursor-pointer"
                  >
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="font-mono text-sm tabular tracking-wider text-[#141413] group-hover:underline underline-offset-4">
                        {room.roomCode}
                      </span>
                      <span className="font-mono text-[11px] tabular text-[#6b6b66] shrink-0">
                        {room.inDrive ? 'drive · ' : ''}
                        {room.noteCount > 0 ? `${room.noteCount}n` : ''}
                        {room.noteCount > 0 && room.fileCount > 0 ? ' · ' : ''}
                        {room.fileCount > 0 ? `${room.fileCount}f` : ''}
                        {(room.noteCount > 0 || room.fileCount > 0) ? ' · ' : ''}
                        {formatTimestamp(room.lastActiveAt)}
                      </span>
                    </div>
                    {room.lastPreview && (
                      <p className="mt-1 text-xs text-[#6b6b66] truncate">
                        {room.lastPreview}
                      </p>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleDeleteRoom(room.roomCode)}
                    title={`Delete saved room ${room.roomCode}`}
                    aria-label={`Delete saved room ${room.roomCode}`}
                    className="font-mono text-xs text-[#6b6b66] hover:text-[#141413] cursor-pointer px-1.5 py-1 shrink-0"
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </main>

      {/* Subtle footer hairline */}
      <footer className="border-t border-[#141413] px-6 py-4 md:px-10 flex flex-wrap items-center justify-between gap-3">
        <p className="font-mono text-[11px] text-[#6b6b66] tracking-tight">
          {driveConnected
            ? 'webrtc encrypted · synced to your google drive'
            : 'webrtc encrypted · saved locally on device'}
        </p>
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={() => setDriveOpen(true)}
            className="font-mono text-[11px] text-[#141413] underline underline-offset-4 hover:opacity-70 cursor-pointer"
          >
            {driveConnected ? 'drive ✓' : 'google drive'}
          </button>
          <button
            type="button"
            onClick={refreshApp}
            disabled={isRefreshing}
            title="Check for updates and refresh"
            className="font-mono text-[11px] text-[#6b6b66] hover:text-[#141413] underline underline-offset-4 cursor-pointer disabled:opacity-40"
          >
            {isRefreshing ? 'updating…' : 'refresh ↻'}
          </button>
          {!isStandalone && (
            <button
              type="button"
              onClick={() => setInstallOpen(true)}
              className="font-mono text-[11px] text-[#141413] underline underline-offset-4 hover:opacity-70 cursor-pointer"
            >
              install app ↓
            </button>
          )}
        </div>
      </footer>

      <InstallModal open={installOpen} onClose={() => setInstallOpen(false)} />
      <DriveModal open={driveOpen} onClose={() => setDriveOpen(false)} />
    </div>
  );
}
