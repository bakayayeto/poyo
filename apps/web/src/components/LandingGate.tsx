import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { poyoSound } from '../audio/poyoSoundEngine';
import {
  isDriveConnected,
  listDriveRooms,
  subscribeDriveAuth,
  wasDriveConnectedPreviously,
} from '../cloud/googleDrive';
import { useAppUpdate } from '../hooks/useAppUpdate';
import { usePwaInstall } from '../hooks/usePwaInstall';
import { friendsPresence, type FriendPresenceState } from '../p2p/friendsManager';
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
  saveRoomTitle,
  type SavedRoomSummary,
} from '../utils/storage';
import { AmbientToggle } from './AmbientToggle';
import { ArchitecturalField } from './ArchitecturalField';
import { ContactModal } from './ContactModal';
import { DriveModal } from './DriveModal';
import { FriendsModal } from './FriendsModal';
import { InstallModal } from './InstallModal';
import { PeerSignalDiagram } from './PeerSignalDiagram';

interface LandingGateProps {
  initialRoomCode: string;
  onEnterRoom: (roomCode: string, isCreator?: boolean) => void;
}

interface RoomListItem extends SavedRoomSummary {
  inDrive?: boolean;
}

export function LandingGate({ initialRoomCode, onEnterRoom }: LandingGateProps) {
  const [roomCode, setRoomCode] = useState<string>(initialRoomCode);
  const [showQr, setShowQr] = useState<boolean>(false);
  const [installOpen, setInstallOpen] = useState<boolean>(false);
  const [driveOpen, setDriveOpen] = useState<boolean>(false);
  const [contactOpen, setContactOpen] = useState<boolean>(false);
  const [friendsOpen, setFriendsOpen] = useState<boolean>(false);
  const [friendPresence, setFriendPresence] = useState<Record<string, FriendPresenceState>>({});
  const [driveConnected, setDriveConnected] = useState<boolean>(() => isDriveConnected());
  const [driveHintReconnect, setDriveHintReconnect] = useState<boolean>(
    () => !isDriveConnected() && wasDriveConnectedPreviously()
  );
  const [savedRooms, setSavedRooms] = useState<RoomListItem[]>(() => loadSavedRooms());
  const [roomQuery, setRoomQuery] = useState<string>('');
  const [syncNonce, setSyncNonce] = useState<number>(0);
  const [pulseNonce, setPulseNonce] = useState<number>(0);

  const coordsSpanRef = useRef<HTMLSpanElement | null>(null);
  const generatedCodesRef = useRef<Set<string>>(
    new Set([normalizeRoomCode(initialRoomCode)])
  );

  const { isStandalone } = usePwaInstall();
  const { isRefreshing, refreshApp } = useAppUpdate(false);

  const handlePointerCoords = useCallback((nx: number, ny: number) => {
    if (!coordsSpanRef.current) return;
    const fx = (nx >= 0 ? '+' : '') + nx.toFixed(2);
    const fy = (ny >= 0 ? '+' : '') + ny.toFixed(2);
    coordsSpanRef.current.textContent = `X ${fx}  Y ${fy}`;
  }, []);

  // Resume saved ambient preference on first user interaction
  useEffect(() => {
    const resume = () => {
      void poyoSound.resumeIfNeeded();
    };
    window.addEventListener('pointerdown', resume, { once: true });
    window.addEventListener('keydown', resume, { once: true });
    return () => {
      window.removeEventListener('pointerdown', resume);
      window.removeEventListener('keydown', resume);
    };
  }, []);

  useEffect(() => {
    return friendsPresence.subscribe(setFriendPresence);
  }, []);

  useEffect(() => {
    const syncDrive = () => {
      const connected = isDriveConnected();
      setDriveConnected(connected);
      setDriveHintReconnect(!connected && wasDriveConnectedPreviously());
    };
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
  }, [driveConnected, syncNonce]);

  const filteredRooms = useMemo(() => {
    const q = roomQuery.trim().toLowerCase();
    if (!q) return savedRooms;
    return savedRooms.filter(
      (r) =>
        r.roomCode.toLowerCase().includes(q) ||
        (r.title && r.title.toLowerCase().includes(q)) ||
        r.lastPreview.toLowerCase().includes(q)
    );
  }, [savedRooms, roomQuery]);

  const normalized = normalizeRoomCode(roomCode);
  const canEnter = normalized.length >= 2;
  const shareUrl = canEnter ? buildRoomUrl(normalized) : '';
  const onlineFriendsCount = Object.values(friendPresence).filter((p) => p.online).length;

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!canEnter) return;
    poyoSound.playEnterRoom();
    const isCreator = generatedCodesRef.current.has(normalized);
    onEnterRoom(normalized, isCreator);
  };

  const handleRegenerate = () => {
    poyoSound.playDetent(1.0);
    setPulseNonce((n) => n + 1);
    const nextCode = generateRoomCode();
    generatedCodesRef.current.add(normalizeRoomCode(nextCode));
    setRoomCode(nextCode);
  };

  const handleEnterSaved = (code: string) => {
    poyoSound.playEnterRoom();
    onEnterRoom(code, false);
  };

  const handleDeleteRoom = async (code: string) => {
    poyoSound.playDetent(0.7);
    await deleteSavedRoom(code);
    setSavedRooms((prev) => prev.filter((r) => r.roomCode !== code));
  };

  return (
    <div className="relative min-h-dvh flex flex-col bg-[#fcfcfb] text-[#141413] overflow-x-hidden">
      {/* Interactive kinetic Swiss drafting backdrop */}
      <ArchitecturalField
        variant="landing"
        pulseNonce={pulseNonce}
        onPointerCoords={handlePointerCoords}
      />

      {/* Top Architectural Telemetry Strip */}
      <header className="relative z-10 h-12 shrink-0 border-b border-[#141413] bg-[#fcfcfb]/85 px-5 md:px-10 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 font-mono text-[11px] tabular text-[#6b6b66]">
          <span className="text-[#141413]">00 / specimen</span>
          <span className="hidden sm:inline text-[rgba(20,20,19,0.25)]">·</span>
          <span
            ref={coordsSpanRef}
            className="hidden sm:inline tabular tracking-tight"
          >
            X +0.00  Y +0.00
          </span>
        </div>

        <div className="flex items-center gap-4 md:gap-5">
          <AmbientToggle />
          <button
            type="button"
            onClick={() => {
              poyoSound.playHoverBlip();
              setFriendsOpen(true);
            }}
            className="font-mono text-[11px] text-[#141413] underline underline-offset-4 hover:opacity-70 cursor-pointer inline-flex items-center gap-1"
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
            onClick={() => {
              poyoSound.playHoverBlip();
              setDriveOpen(true);
            }}
            className="font-mono text-[11px] text-[#141413] underline underline-offset-4 hover:opacity-70 cursor-pointer"
          >
            {driveConnected
              ? 'drive ✓'
              : driveHintReconnect
                ? 'reconnect drive'
                : 'google drive'}
          </button>
          {!isStandalone && (
            <button
              type="button"
              onClick={() => {
                poyoSound.playHoverBlip();
                setInstallOpen(true);
              }}
              className="hidden sm:inline font-mono text-[11px] text-[#141413] underline underline-offset-4 hover:opacity-70 cursor-pointer"
            >
              install app ↓
            </button>
          )}
        </div>
      </header>

      {/* Main Two-Column Swiss Monograph Architecture */}
      <main className="relative z-10 flex-1 grid grid-cols-1 lg:grid-cols-12">
        {/* Left Monograph Column: Wordmark + Interactive 3D-Projected Peer Instrument + Spec Table */}
        <section className="lg:col-span-7 border-b lg:border-b-0 lg:border-r border-[#141413] flex flex-col justify-between bg-[#fcfcfb]/55">
          <div className="px-6 py-8 md:px-10 md:py-10">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h1 className="wordmark font-medium lowercase select-none">poyo</h1>
                <p className="mt-3 font-mono text-xs tracking-tight text-[#6b6b66]">
                  p2p lossless file beam &amp; synced notes
                </p>
              </div>
              <span className="hidden sm:inline-block font-mono text-[11px] tabular text-[#6b6b66] border border-[rgba(20,20,19,0.2)] px-2.5 py-1 bg-[#fcfcfb]/90">
                rev. 2026
              </span>
            </div>

            {/* Interactive Kinetic Peer Link Diagram */}
            <div className="mt-8 md:mt-10">
              <PeerSignalDiagram
                roomCode={normalized}
                onPulse={() => setPulseNonce((n) => n + 1)}
              />
            </div>
          </div>

          {/* Bottom 3-Cell Swiss Specification Matrix */}
          <div className="grid grid-cols-3 border-t border-[#141413] bg-[#fcfcfb]/80">
            <div className="px-4 py-4 md:px-6 border-r border-[rgba(20,20,19,0.2)]">
              <div className="font-mono text-[10px] tabular text-[#6b6b66]">01 · beam</div>
              <div className="mt-1 font-mono text-xs text-[#141413]">sha-256 lossless</div>
            </div>
            <div className="px-4 py-4 md:px-6 border-r border-[rgba(20,20,19,0.2)]">
              <div className="font-mono text-[10px] tabular text-[#6b6b66]">02 · cipher</div>
              <div className="mt-1 font-mono text-xs text-[#141413]">aes-gcm 256</div>
            </div>
            <div className="px-4 py-4 md:px-6">
              <div className="font-mono text-[10px] tabular text-[#6b6b66]">03 · archive</div>
              <div className="mt-1 font-mono text-xs text-[#141413]">
                {driveConnected ? 'local + drive' : 'local / drive'}
              </div>
            </div>
          </div>
        </section>

        {/* Right Pairing Console & Saved Rooms Index */}
        <section className="lg:col-span-5 flex flex-col justify-center px-6 py-10 md:px-10 bg-[#fcfcfb]/82">
          <form onSubmit={handleSubmit} className="w-full max-w-md mx-auto">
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
                  onClick={() => {
                    poyoSound.playDetent(0.8);
                    setShowQr((prev) => !prev);
                  }}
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
                onMouseEnter={() => poyoSound.playHoverBlip()}
                className="w-full h-12 px-6 bg-[#141413] text-[#fcfcfb] font-mono text-sm tracking-tight flex items-center justify-between cursor-pointer hover:bg-[#141413]/90 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <span>enter room</span>
                <span aria-hidden="true">→</span>
              </button>
            </div>
          </form>

          {/* Saved Conversations Archive */}
          {savedRooms.length > 0 && (
            <div className="w-full max-w-md mx-auto mt-10">
              <div className="flex items-baseline justify-between pb-2 border-b border-[#141413]">
                <h2 className="font-mono text-xs text-[#6b6b66] uppercase tracking-wider">
                  saved rooms
                </h2>
                <span className="font-mono text-[11px] tabular text-[#6b6b66]">
                  {formatIndex(filteredRooms.length)}
                </span>
              </div>

              {savedRooms.length >= 4 && (
                <div className="border-b border-[rgba(20,20,19,0.2)] py-2">
                  <input
                    type="text"
                    value={roomQuery}
                    onChange={(e) => setRoomQuery(e.target.value)}
                    placeholder="filter saved rooms…"
                    className="w-full bg-transparent font-mono text-xs text-[#141413] placeholder:text-[#6b6b66] focus:outline-none"
                  />
                </div>
              )}

              <ul className="max-h-64 overflow-y-auto">
                {filteredRooms.map((room) => (
                  <li
                    key={room.roomCode}
                    className="border-b border-[rgba(20,20,19,0.2)] flex items-center justify-between gap-3 py-3"
                  >
                    <button
                      type="button"
                      onMouseEnter={() => poyoSound.playHoverBlip()}
                      onClick={() => handleEnterSaved(room.roomCode)}
                      className="flex-1 min-w-0 text-left group cursor-pointer"
                    >
                      <div className="flex items-baseline justify-between gap-3">
                        <div className="flex items-baseline gap-2 min-w-0">
                          <span className="font-mono text-sm tabular tracking-wider text-[#141413] group-hover:underline underline-offset-4 shrink-0">
                            {room.roomCode}
                          </span>
                          {room.title && (
                            <span className="text-xs text-[#141413] truncate">
                              {room.title}
                            </span>
                          )}
                        </div>
                        <span className="font-mono text-[11px] tabular text-[#6b6b66] shrink-0">
                          {room.inDrive ? 'drive · ' : ''}
                          {room.noteCount > 0 ? `${room.noteCount}n` : ''}
                          {room.noteCount > 0 && room.fileCount > 0 ? ' · ' : ''}
                          {room.fileCount > 0 ? `${room.fileCount}f` : ''}
                          {room.noteCount > 0 || room.fileCount > 0 ? ' · ' : ''}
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
            </div>
          )}
        </section>
      </main>

      {/* Subtle footer hairline */}
      <footer className="relative z-10 border-t border-[#141413] bg-[#fcfcfb]/90 px-5 py-3.5 md:px-10 flex flex-wrap items-center justify-between gap-3">
        <p className="font-mono text-[11px] text-[#6b6b66] tracking-tight">
          {driveConnected
            ? 'webrtc encrypted · direct peer-to-peer · synced to your google drive'
            : 'webrtc encrypted · direct peer-to-peer · saved locally on device'}
        </p>
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={() => {
              poyoSound.playHoverBlip();
              setContactOpen(true);
            }}
            className="font-mono text-[11px] text-[#6b6b66] hover:text-[#141413] underline underline-offset-4 cursor-pointer"
          >
            contact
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
              className="sm:hidden font-mono text-[11px] text-[#141413] underline underline-offset-4 hover:opacity-70 cursor-pointer"
            >
              install app ↓
            </button>
          )}
        </div>
      </footer>

      <InstallModal open={installOpen} onClose={() => setInstallOpen(false)} />
      <DriveModal
        open={driveOpen}
        onClose={() => setDriveOpen(false)}
        onSyncNow={() => setSyncNonce((n) => n + 1)}
      />
      <ContactModal open={contactOpen} onClose={() => setContactOpen(false)} />
      <FriendsModal
        open={friendsOpen}
        onClose={() => setFriendsOpen(false)}
        onOpenFriendRoom={(code, name) => {
          saveRoomTitle(code, name);
          onEnterRoom(code);
        }}
      />
    </div>
  );
}
