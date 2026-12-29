import { useEffect, useRef, useState } from 'react';
import { normalizeIp } from '../p2p/ipResolver';
import type { ConnectedPeerInfo, DeviceType, RoomGovernance } from '../types';
import { formatTimestamp } from '../utils/format';
import { DeviceIcon } from './DeviceIcon';

interface RoomAdminModalProps {
  open: boolean;
  roomCode: string;
  governance: RoomGovernance | null;
  isOwner: boolean;
  localIp: string | null;
  localName?: string;
  localDevice: DeviceType;
  connectedPeers: ConnectedPeerInfo[];
  onClose: () => void;
  onClaimOwnership: () => void;
  onKickPeer: (peer: ConnectedPeerInfo) => void;
  onBanPeerIp: (peer: ConnectedPeerInfo) => void;
  onManualBanIp: (ip: string) => void;
  onUnbanIp: (ip: string) => void;
  onDeleteRoomForEveryone: () => void;
}

type AdminTab = 'peers' | 'banned';

export function RoomAdminModal({
  open,
  roomCode,
  governance,
  isOwner,
  localIp,
  localName,
  localDevice,
  connectedPeers,
  onClose,
  onClaimOwnership,
  onKickPeer,
  onBanPeerIp,
  onManualBanIp,
  onUnbanIp,
  onDeleteRoomForEveryone,
}: RoomAdminModalProps) {
  const [tab, setTab] = useState<AdminTab>('peers');
  const [manualIp, setManualIp] = useState<string>('');
  const [ipError, setIpError] = useState<string | null>(null);
  const [confirmDeleteRoom, setConfirmDeleteRoom] = useState<boolean>(false);

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) {
      setConfirmDeleteRoom(false);
      setIpError(null);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  if (!open) return null;

  const bannedIps = governance?.bannedIps ?? [];

  const handleManualBanSubmit = () => {
    const clean = normalizeIp(manualIp);
    if (!clean || clean.length < 3) {
      setIpError('enter a valid ip address');
      return;
    }
    if (localIp && clean === normalizeIp(localIp)) {
      setIpError('cannot ban your own ip');
      return;
    }
    setIpError(null);
    onManualBanIp(clean);
    setManualIp('');
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#141413]/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Room controls for ${roomCode}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-lg bg-[#fcfcfb] text-[#141413] border border-[#141413] flex flex-col max-h-[88dvh]">
        {/* Header */}
        <div className="h-12 px-5 border-b border-[#141413] flex items-center justify-between shrink-0">
          <div className="flex items-baseline gap-2.5">
            <span className="font-sans text-sm font-medium lowercase tracking-tight">
              room controls
            </span>
            <span className="font-mono text-[11px] tabular text-[#6b6b66]">
              {roomCode}
            </span>
            <span className="font-mono text-[10px] px-1.5 py-0.5 border border-[#141413] text-[#141413]">
              {isOwner ? 'owner' : governance ? 'member' : 'unclaimed'}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close room controls"
            className="font-mono text-sm text-[#6b6b66] hover:text-[#141413] cursor-pointer px-1"
          >
            ×
          </button>
        </div>

        {/* Owner Status Banner */}
        <div className="px-5 py-2.5 border-b border-[rgba(20,20,19,0.2)] flex items-center justify-between gap-3 font-mono text-[11px] text-[#6b6b66] shrink-0">
          {isOwner ? (
            <span>you created this room · full moderation permissions active</span>
          ) : governance ? (
            <span>
              owner:{' '}
              <span className="text-[#141413]">
                {governance.ownerName || governance.ownerId}
              </span>
            </span>
          ) : (
            <>
              <span>no owner assigned to this room yet</span>
              <button
                type="button"
                onClick={onClaimOwnership}
                className="text-[#141413] underline underline-offset-4 hover:opacity-70 cursor-pointer shrink-0"
              >
                claim owner
              </button>
            </>
          )}
        </div>

        {/* 2-Tab Bar */}
        <div className="h-10 shrink-0 grid grid-cols-2 border-b border-[#141413] font-mono text-xs tabular">
          <button
            type="button"
            onClick={() => setTab('peers')}
            className={`border-r border-[#141413] cursor-pointer ${
              tab === 'peers'
                ? 'bg-[#141413] text-[#fcfcfb]'
                : 'bg-[#fcfcfb] text-[#6b6b66] hover:text-[#141413]'
            }`}
          >
            01 peers ({connectedPeers.length + 1})
          </button>
          <button
            type="button"
            onClick={() => setTab('banned')}
            className={`cursor-pointer ${
              tab === 'banned'
                ? 'bg-[#141413] text-[#fcfcfb]'
                : 'bg-[#fcfcfb] text-[#6b6b66] hover:text-[#141413]'
            }`}
          >
            02 banned ips ({bannedIps.length})
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto">
          {tab === 'peers' ? (
            <ul>
              {/* Local Device Row */}
              <li className="px-5 py-3.5 border-b border-[rgba(20,20,19,0.2)] flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 font-mono text-xs">
                    <span className="text-[#d9381e] leading-none" aria-hidden="true">
                      ■
                    </span>
                    <DeviceIcon device={localDevice} />
                    <span className="text-[#141413] truncate">
                      {localName ? `${localName} (you)` : 'you'}
                    </span>
                    {isOwner && (
                      <span className="text-[10px] text-[#6b6b66]">· owner</span>
                    )}
                  </div>
                  <p className="mt-1 font-mono text-[11px] tabular text-[#6b6b66]">
                    ip: {localIp || 'resolving…'}
                  </p>
                </div>
                <span className="font-mono text-[10px] text-[#6b6b66] shrink-0">
                  this device
                </span>
              </li>

              {connectedPeers.length === 0 ? (
                <li className="px-5 py-8 text-center font-mono text-xs text-[#6b6b66]">
                  no other peers currently connected
                </li>
              ) : (
                connectedPeers.map((peer) => {
                  const isPeerOwner = Boolean(
                    governance && peer.friendId && governance.ownerId === peer.friendId
                  );
                  return (
                    <li
                      key={peer.peerId}
                      className="px-5 py-3.5 border-b border-[rgba(20,20,19,0.2)] flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 font-mono text-xs">
                          <span className="text-[#d9381e] leading-none" aria-hidden="true">
                            ■
                          </span>
                          <DeviceIcon device={peer.device} />
                          <span className="text-[#141413] truncate">
                            {peer.name || 'peer'}
                          </span>
                          {isPeerOwner && (
                            <span className="text-[10px] text-[#6b6b66]">· owner</span>
                          )}
                        </div>
                        <p className="mt-1 font-mono text-[11px] tabular text-[#6b6b66]">
                          ip: {peer.ip || 'resolving…'} · {peer.transport}
                        </p>
                      </div>

                      {isOwner && (
                        <div className="flex items-center gap-2.5 font-mono text-[11px] shrink-0">
                          <button
                            type="button"
                            onClick={() => onKickPeer(peer)}
                            className="text-[#6b6b66] hover:text-[#141413] underline underline-offset-4 cursor-pointer"
                          >
                            kick
                          </button>
                          <button
                            type="button"
                            onClick={() => onBanPeerIp(peer)}
                            disabled={!peer.ip}
                            title={
                              peer.ip
                                ? `Kick and ban IP ${peer.ip} from this room`
                                : 'Waiting for peer IP address'
                            }
                            className="px-2.5 py-1 bg-[#141413] text-[#fcfcfb] hover:bg-[#141413]/90 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                          >
                            ban ip
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })
              )}
            </ul>
          ) : (
            <div>
              {isOwner && (
                <div className="px-5 py-3.5 border-b border-[rgba(20,20,19,0.2)]">
                  <label className="block font-mono text-[10px] uppercase tracking-wider text-[#6b6b66] mb-1.5">
                    ban ip address manually
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={manualIp}
                      onChange={(e) => {
                        setManualIp(e.target.value);
                        setIpError(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleManualBanSubmit();
                        }
                      }}
                      placeholder="e.g. 203.0.113.42"
                      className="flex-1 h-8 px-2.5 border border-[#141413] bg-transparent font-mono text-xs text-[#141413] placeholder:text-[#6b6b66] focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={handleManualBanSubmit}
                      disabled={!manualIp.trim()}
                      className="h-8 px-3.5 bg-[#141413] text-[#fcfcfb] font-mono text-xs cursor-pointer hover:bg-[#141413]/90 disabled:opacity-40"
                    >
                      ban
                    </button>
                  </div>
                  {ipError && (
                    <p className="mt-1.5 font-mono text-[10px] text-[#d9381e]">
                      {ipError}
                    </p>
                  )}
                </div>
              )}

              {bannedIps.length === 0 ? (
                <div className="px-5 py-8 text-center font-mono text-xs text-[#6b6b66]">
                  no banned ip addresses
                </div>
              ) : (
                <ul>
                  {bannedIps.map((entry) => (
                    <li
                      key={entry.ip}
                      className="px-5 py-3.5 border-b border-[rgba(20,20,19,0.2)] flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 font-mono text-xs tabular text-[#141413]">
                          <DeviceIcon device={entry.device} />
                          <span className="truncate">{entry.ip}</span>
                        </div>
                        <p className="mt-0.5 font-mono text-[10px] tabular text-[#6b6b66]">
                          {entry.peerName ? `${entry.peerName} · ` : ''}
                          banned {formatTimestamp(entry.bannedAt)}
                        </p>
                      </div>

                      {isOwner && (
                        <button
                          type="button"
                          onClick={() => onUnbanIp(entry.ip)}
                          className="px-2.5 py-1 border border-[#141413] font-mono text-[11px] text-[#141413] hover:bg-[#141413] hover:text-[#fcfcfb] cursor-pointer shrink-0"
                        >
                          unban
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>

        {/* Owner Danger Zone: Delete Conversation for Everyone */}
        {isOwner && (
          <div className="px-5 py-3.5 border-t border-[#141413] bg-[#fcfcfb] shrink-0">
            {confirmDeleteRoom ? (
              <div className="space-y-2.5">
                <p className="font-mono text-[11px] text-[#141413] leading-relaxed">
                  permanently delete room {roomCode} and wipe all notes &amp; files for every peer?
                </p>
                <div className="flex items-center justify-end gap-3 font-mono text-xs">
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteRoom(false)}
                    className="text-[#6b6b66] hover:text-[#141413] underline underline-offset-4 cursor-pointer"
                  >
                    cancel
                  </button>
                  <button
                    type="button"
                    onClick={onDeleteRoomForEveryone}
                    className="h-8 px-4 bg-[#141413] text-[#fcfcfb] hover:bg-[#141413]/90 cursor-pointer"
                  >
                    confirm delete for everyone
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-between gap-3">
                <span className="font-mono text-[11px] text-[#6b6b66]">
                  owner action
                </span>
                <button
                  type="button"
                  onClick={() => setConfirmDeleteRoom(true)}
                  className="font-mono text-xs text-[#141413] underline underline-offset-4 hover:opacity-70 cursor-pointer"
                >
                  delete conversation for everyone
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
