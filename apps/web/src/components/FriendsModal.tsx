import { useEffect, useRef, useState, type FormEvent } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { poyoSound } from '../audio/poyoSoundEngine';
import {
  addFriend,
  buildAddFriendUrl,
  friendsPresence,
  getMyIdentity,
  loadFriends,
  normalizeFriendId,
  removeFriend,
  saveMyIdentity,
  type FriendPresenceState,
  type FriendRecord,
  type UserIdentity,
} from '../p2p/friendsManager';
import { formatTimestamp } from '../utils/format';
import { DeviceIcon } from './DeviceIcon';

interface FriendsModalProps {
  open: boolean;
  onClose: () => void;
  onOpenFriendRoom: (roomCode: string, friendName: string) => void;
}

type FriendsTab = 'list' | 'add';

export function FriendsModal({ open, onClose, onOpenFriendRoom }: FriendsModalProps) {
  const [tab, setTab] = useState<FriendsTab>('list');
  const [identity, setIdentity] = useState<UserIdentity>(() => getMyIdentity());
  const [nameDraft, setNameDraft] = useState<string>(() => getMyIdentity().displayName);
  const [friends, setFriends] = useState<FriendRecord[]>(() => loadFriends());
  const [presence, setPresence] = useState<Record<string, FriendPresenceState>>({});

  const [addId, setAddId] = useState<string>('');
  const [addName, setAddName] = useState<string>('');
  const [addError, setAddError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<boolean>(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    return friendsPresence.subscribe(setPresence);
  }, []);

  useEffect(() => {
    if (!open) {
      setAddError(null);
      return;
    }
    setFriends(loadFriends());
    const id = getMyIdentity();
    setIdentity(id);
    setNameDraft(id.displayName);
    friendsPresence.refreshFriends();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  if (!open) return null;

  const onlineCount = Object.values(presence).filter((p) => p.online).length;
  const friendQrUrl = buildAddFriendUrl(identity);

  const handleSaveName = (e: FormEvent) => {
    e.preventDefault();
    const updated = saveMyIdentity({ ...identity, displayName: nameDraft });
    setIdentity(updated);
    setNameDraft(updated.displayName);
    friendsPresence.refreshFriends();
    poyoSound.playDetent(0.8);
  };

  const handleAddFriend = (e: FormEvent) => {
    e.preventDefault();
    setAddError(null);
    const cleaned = normalizeFriendId(addId);
    if (cleaned.length < 3) {
      setAddError('enter a valid friend id (e.g. POYO-428)');
      return;
    }
    if (cleaned === identity.friendId) {
      setAddError('that is your own friend id');
      return;
    }
    const created = addFriend(cleaned, addName);
    if (!created) {
      setAddError('could not add friend');
      return;
    }
    setFriends(loadFriends());
    friendsPresence.refreshFriends();
    setAddId('');
    setAddName('');
    setTab('list');
    poyoSound.playHoverBlip();
  };

  const handleRemove = (friendId: string) => {
    setFriends(removeFriend(friendId));
    friendsPresence.refreshFriends();
    poyoSound.playDetent(0.7);
  };

  const handleCopyMyId = async () => {
    try {
      await navigator.clipboard.writeText(identity.friendId);
      setCopiedId(true);
      window.setTimeout(() => setCopiedId(false), 1500);
    } catch {
      // Ignore clipboard errors
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#141413]/45 p-4 md:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="Friends and live device presence"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-lg bg-[#fcfcfb] text-[#141413] border border-[#141413] flex flex-col max-h-[85dvh]">
        {/* Header */}
        <div className="h-12 shrink-0 px-5 border-b border-[#141413] flex items-center justify-between">
          <div className="flex items-baseline gap-2.5">
            <span className="font-sans text-sm font-medium lowercase tracking-tight">
              friends
            </span>
            <span className="font-mono text-[11px] tabular text-[#6b6b66]">
              {onlineCount > 0 ? `${onlineCount} online` : `${friends.length} saved`}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close friends dialog"
            className="font-mono text-sm text-[#6b6b66] hover:text-[#141413] cursor-pointer px-1"
          >
            ×
          </button>
        </div>

        {/* Two Tabs */}
        <div className="h-10 shrink-0 grid grid-cols-2 border-b border-[#141413] font-mono text-xs">
          <button
            type="button"
            onClick={() => setTab('list')}
            className={`border-r border-[#141413] cursor-pointer ${
              tab === 'list'
                ? 'bg-[#141413] text-[#fcfcfb]'
                : 'bg-[#fcfcfb] text-[#6b6b66] hover:text-[#141413]'
            }`}
          >
            01 friends ({friends.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('add')}
            className={`cursor-pointer ${
              tab === 'add'
                ? 'bg-[#141413] text-[#fcfcfb]'
                : 'bg-[#fcfcfb] text-[#6b6b66] hover:text-[#141413]'
            }`}
          >
            02 add &amp; my id
          </button>
        </div>

        {tab === 'list' ? (
          <div className="flex-1 min-h-0 overflow-y-auto">
            {friends.length === 0 ? (
              <div className="p-8 text-center space-y-3">
                <p className="font-mono text-xs text-[#6b6b66]">
                  no friends added yet
                </p>
                <p className="font-mono text-[11px] text-[#6b6b66]">
                  share your friend id or scan a friend&apos;s qr to see when they&apos;re online on mobile or desktop.
                </p>
                <button
                  type="button"
                  onClick={() => setTab('add')}
                  className="mt-2 h-9 px-4 bg-[#141413] text-[#fcfcfb] font-mono text-xs cursor-pointer hover:bg-[#141413]/90"
                >
                  add friend / view my qr →
                </button>
              </div>
            ) : (
              <ul>
                {friends.map((friend) => {
                  const state = presence[friend.friendId];
                  const isOnline = Boolean(state?.online);
                  const devices = state?.devices ?? [];
                  const displayName =
                    friend.name !== friend.friendId
                      ? friend.name
                      : state?.remoteName && state.remoteName !== 'me'
                        ? state.remoteName
                        : friend.friendId;

                  return (
                    <li
                      key={friend.friendId}
                      className="px-5 py-3.5 border-b border-[rgba(20,20,19,0.2)] flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span
                            className={`font-mono text-xs leading-none ${
                              isOnline ? 'text-[#d9381e]' : 'text-[#6b6b66]'
                            }`}
                          >
                            {isOnline ? '■' : '□'}
                          </span>
                          <span className="text-sm font-medium text-[#141413] truncate">
                            {displayName}
                          </span>
                          <span className="font-mono text-[11px] tabular text-[#6b6b66] shrink-0">
                            {friend.friendId}
                          </span>
                        </div>

                        <div className="mt-1.5 flex items-center gap-2 font-mono text-[11px] tabular text-[#6b6b66]">
                          {isOnline ? (
                            <>
                              <span className="text-[#141413]">online</span>
                              {devices.map((dev) => (
                                <span
                                  key={dev}
                                  className="inline-flex items-center gap-1 text-[#141413]"
                                >
                                  <DeviceIcon device={dev} className="w-3 h-3" />
                                  <span>{dev}</span>
                                </span>
                              ))}
                            </>
                          ) : (
                            <span>
                              offline
                              {state?.lastSeen
                                ? ` · seen ${formatTimestamp(state.lastSeen)}`
                                : ''}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-3 shrink-0 font-mono text-xs">
                        <button
                          type="button"
                          onClick={() => {
                            poyoSound.playEnterRoom();
                            onOpenFriendRoom(friend.roomCode, displayName);
                            onClose();
                          }}
                          className="h-8 px-3 bg-[#141413] text-[#fcfcfb] cursor-pointer hover:bg-[#141413]/90"
                        >
                          open →
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRemove(friend.friendId)}
                          aria-label={`Remove ${displayName}`}
                          className="text-[#6b6b66] hover:text-[#141413] cursor-pointer px-1"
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
        ) : (
          <div className="p-5 md:p-6 space-y-6 overflow-y-auto">
            {/* My Identity & Friend QR */}
            <div className="pb-5 border-b border-[rgba(20,20,19,0.2)] flex flex-col sm:flex-row items-start gap-5">
              <div className="border border-[#141413] p-2 bg-[#fcfcfb] shrink-0">
                <QRCodeSVG
                  value={friendQrUrl}
                  size={120}
                  bgColor="#fcfcfb"
                  fgColor="#141413"
                  level="M"
                />
              </div>

              <div className="flex-1 min-w-0 space-y-3 w-full">
                <div>
                  <p className="font-mono text-[10px] uppercase tracking-wider text-[#6b6b66]">
                    your friend id
                  </p>
                  <div className="mt-1 flex items-center gap-3">
                    <span className="font-mono text-lg tabular tracking-wider text-[#141413]">
                      {identity.friendId}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopyMyId()}
                      className="font-mono text-[11px] text-[#141413] underline underline-offset-4 cursor-pointer"
                    >
                      {copiedId ? 'copied' : 'copy'}
                    </button>
                  </div>
                </div>

                <form onSubmit={handleSaveName} className="flex items-center gap-2">
                  <input
                    type="text"
                    value={nameDraft}
                    onChange={(e) => setNameDraft(e.target.value)}
                    placeholder="your display name"
                    maxLength={28}
                    className="flex-1 min-w-0 bg-transparent border-b border-[#141413] pb-1 font-mono text-xs text-[#141413] focus:outline-none"
                  />
                  <button
                    type="submit"
                    className="font-mono text-[11px] text-[#141413] underline underline-offset-4 cursor-pointer shrink-0"
                  >
                    save name
                  </button>
                </form>

                <p className="font-mono text-[10px] text-[#6b6b66] leading-relaxed">
                  friends scan this qr or type your id to pair privately &amp; see mobile/desktop online status.
                </p>
              </div>
            </div>

            {/* Add Friend Form */}
            <form onSubmit={handleAddFriend} className="space-y-4">
              <p className="font-mono text-[11px] uppercase tracking-wider text-[#6b6b66]">
                add a friend by id
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <input
                  type="text"
                  value={addId}
                  onChange={(e) => setAddId(normalizeFriendId(e.target.value))}
                  placeholder="POYO-428"
                  autoCapitalize="characters"
                  spellCheck={false}
                  className="bg-transparent border-0 border-b border-[#141413] pb-2 font-mono text-sm tabular text-[#141413] placeholder:text-[#6b6b66]/50 focus:outline-none"
                />
                <input
                  type="text"
                  value={addName}
                  onChange={(e) => setAddName(e.target.value)}
                  placeholder="nickname (optional)"
                  maxLength={28}
                  className="bg-transparent border-0 border-b border-[#141413] pb-2 font-mono text-sm text-[#141413] placeholder:text-[#6b6b66]/50 focus:outline-none"
                />
              </div>

              {addError && (
                <p className="font-mono text-[11px] text-[#d9381e]">{addError}</p>
              )}

              <button
                type="submit"
                disabled={normalizeFriendId(addId).length < 3}
                className="w-full h-10 px-5 bg-[#141413] text-[#fcfcfb] font-mono text-xs flex items-center justify-between cursor-pointer hover:bg-[#141413]/90 disabled:opacity-40"
              >
                <span>add friend</span>
                <span aria-hidden="true">→</span>
              </button>
            </form>
          </div>
        )}
      </div>
    </div>
  );
}
