import { useEffect, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { buildRoomUrl } from '../utils/format';

interface RoomQrModalProps {
  open: boolean;
  roomCode: string;
  roomTitle?: string;
  onClose: () => void;
  onCreateOfflineOffer?: () => Promise<string>;
  onAcceptOfflineOffer?: (offerCode: string) => Promise<string>;
  onAcceptOfflineAnswer?: (answerCode: string) => Promise<void>;
}

type QrTab = 'online' | 'offline';

export function RoomQrModal({
  open,
  roomCode,
  roomTitle,
  onClose,
  onCreateOfflineOffer,
  onAcceptOfflineOffer,
  onAcceptOfflineAnswer,
}: RoomQrModalProps) {
  const [tab, setTab] = useState<QrTab>('online');
  const [copied, setCopied] = useState<boolean>(false);

  // Zero-Internet Offline Hotspot Handshake state
  const [offlineRole, setOfflineRole] = useState<'host' | 'join'>('host');
  const [offerCode, setOfferCode] = useState<string>('');
  const [answerCode, setAnswerCode] = useState<string>('');
  const [pasteInput, setPasteInput] = useState<string>('');
  const [offlineStatus, setOfflineStatus] = useState<string | null>(null);
  const [offlineBusy, setOfflineBusy] = useState<boolean>(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) {
      setCopied(false);
      setOfflineStatus(null);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  if (!open) return null;

  const shareUrl = buildRoomUrl(roomCode);
  const canWebShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  const handleCopy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Ignore clipboard restrictions
    }
  };

  const handleNativeShare = async () => {
    try {
      await navigator.share({
        title: roomTitle ? `poyo · ${roomTitle}` : `poyo · room ${roomCode}`,
        text: `Join poyo room ${roomCode}`,
        url: shareUrl,
      });
    } catch {
      // Ignore user cancel
    }
  };

  const handleGenerateOffer = async () => {
    if (!onCreateOfflineOffer) return;
    setOfflineBusy(true);
    setOfflineStatus(null);
    try {
      const code = await onCreateOfflineOffer();
      setOfferCode(code);
      setOfflineStatus('step 1 ready — share offer code/qr with the other device');
    } catch (err) {
      setOfflineStatus(err instanceof Error ? err.message : 'failed to create offline offer');
    } finally {
      setOfflineBusy(false);
    }
  };

  const handleApplyOfferOnJoiner = async () => {
    if (!onAcceptOfflineOffer || !pasteInput.trim()) return;
    setOfflineBusy(true);
    setOfflineStatus(null);
    try {
      const ans = await onAcceptOfflineOffer(pasteInput.trim());
      setAnswerCode(ans);
      setOfflineStatus('answer ready — send this back to device 1 to finish pairing');
    } catch (err) {
      setOfflineStatus(err instanceof Error ? err.message : 'invalid offer code');
    } finally {
      setOfflineBusy(false);
    }
  };

  const handleApplyAnswerOnHost = async () => {
    if (!onAcceptOfflineAnswer || !pasteInput.trim()) return;
    setOfflineBusy(true);
    setOfflineStatus(null);
    try {
      await onAcceptOfflineAnswer(pasteInput.trim());
      setOfflineStatus('direct offline p2p link connected ✓');
      window.setTimeout(() => onClose(), 900);
    } catch (err) {
      setOfflineStatus(err instanceof Error ? err.message : 'invalid answer code');
    } finally {
      setOfflineBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#141413]/45 p-4 md:p-6"
      role="dialog"
      aria-modal="true"
      aria-label={`Pair room ${roomCode}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md bg-[#fcfcfb] text-[#141413] border border-[#141413] flex flex-col max-h-[88dvh]">
        <div className="h-12 shrink-0 px-5 border-b border-[#141413] flex items-center justify-between">
          <div className="flex items-baseline gap-2 min-w-0">
            <span className="font-mono text-xs tabular tracking-wider text-[#141413]">
              {roomCode}
            </span>
            {roomTitle && (
              <span className="font-mono text-[11px] text-[#6b6b66] truncate">
                · {roomTitle}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close QR dialog"
            className="font-mono text-sm text-[#6b6b66] hover:text-[#141413] cursor-pointer px-1"
          >
            ×
          </button>
        </div>

        {/* Mode Tabs: Online Room QR | Zero-Internet Offline Hotspot QR */}
        <div className="h-10 shrink-0 grid grid-cols-2 border-b border-[#141413] font-mono text-xs">
          <button
            type="button"
            onClick={() => setTab('online')}
            className={`border-r border-[#141413] cursor-pointer ${
              tab === 'online'
                ? 'bg-[#141413] text-[#fcfcfb]'
                : 'bg-[#fcfcfb] text-[#6b6b66] hover:text-[#141413]'
            }`}
          >
            01 room qr
          </button>
          <button
            type="button"
            onClick={() => setTab('offline')}
            className={`cursor-pointer ${
              tab === 'offline'
                ? 'bg-[#141413] text-[#fcfcfb]'
                : 'bg-[#fcfcfb] text-[#6b6b66] hover:text-[#141413]'
            }`}
          >
            02 offline hotspot
          </button>
        </div>

        {tab === 'online' ? (
          <div className="p-6 flex flex-col items-center">
            <div className="border border-[#141413] p-3 bg-[#fcfcfb]">
              <QRCodeSVG
                value={shareUrl}
                size={196}
                bgColor="#fcfcfb"
                fgColor="#141413"
                level="M"
              />
            </div>

            <p className="mt-4 font-mono text-[11px] text-[#6b6b66] text-center leading-relaxed">
              scan on phone or tablet to pair directly into room {roomCode}
            </p>

            <div className="mt-5 w-full flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleCopy(shareUrl)}
                className="flex-1 h-10 px-4 bg-[#141413] text-[#fcfcfb] font-mono text-xs cursor-pointer hover:bg-[#141413]/90"
              >
                {copied ? 'link copied' : 'copy room link'}
              </button>
              {canWebShare && (
                <button
                  type="button"
                  onClick={() => void handleNativeShare()}
                  className="h-10 px-4 border border-[#141413] bg-[#fcfcfb] text-[#141413] font-mono text-xs cursor-pointer hover:bg-[#141413]/[0.04]"
                >
                  share
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="p-5 space-y-4 overflow-y-auto font-mono text-xs">
            <p className="text-[11px] text-[#6b6b66] leading-relaxed">
              no internet or cell signal? connect both devices to one phone&apos;s wi-fi hotspot (no SIM needed) and exchange this direct WebRTC handshake.
            </p>

            <div className="grid grid-cols-2 border border-[#141413] text-[11px]">
              <button
                type="button"
                onClick={() => {
                  setOfflineRole('host');
                  setPasteInput('');
                  setOfflineStatus(null);
                }}
                className={`h-8 border-r border-[#141413] cursor-pointer ${
                  offlineRole === 'host'
                    ? 'bg-[#141413] text-[#fcfcfb]'
                    : 'bg-[#fcfcfb] text-[#6b6b66]'
                }`}
              >
                device 1 · create offer
              </button>
              <button
                type="button"
                onClick={() => {
                  setOfflineRole('join');
                  setPasteInput('');
                  setOfflineStatus(null);
                }}
                className={`h-8 cursor-pointer ${
                  offlineRole === 'join'
                    ? 'bg-[#141413] text-[#fcfcfb]'
                    : 'bg-[#fcfcfb] text-[#6b6b66]'
                }`}
              >
                device 2 · paste offer
              </button>
            </div>

            {offlineRole === 'host' ? (
              <div className="space-y-4">
                <button
                  type="button"
                  disabled={offlineBusy}
                  onClick={() => void handleGenerateOffer()}
                  className="w-full h-10 px-4 bg-[#141413] text-[#fcfcfb] cursor-pointer hover:bg-[#141413]/90 disabled:opacity-40"
                >
                  {offlineBusy ? 'gathering local hotspot ip…' : '1. generate offline offer'}
                </button>

                {offerCode && (
                  <div className="space-y-3 border-t border-[rgba(20,20,19,0.2)] pt-3">
                    {offerCode.length <= 1800 && (
                      <div className="flex justify-center">
                        <div className="border border-[#141413] p-2 bg-[#fcfcfb]">
                          <QRCodeSVG
                            value={offerCode}
                            size={172}
                            bgColor="#fcfcfb"
                            fgColor="#141413"
                            level="L"
                          />
                        </div>
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleCopy(offerCode)}
                      className="w-full h-9 border border-[#141413] text-[#141413] cursor-pointer hover:bg-[#141413]/[0.04]"
                    >
                      {copied ? 'offer copied ✓' : 'copy offer code'}
                    </button>

                    <div className="pt-2 space-y-2">
                      <label className="block text-[11px] text-[#6b6b66]">
                        2. paste answer from device 2:
                      </label>
                      <textarea
                        value={pasteInput}
                        onChange={(e) => setPasteInput(e.target.value)}
                        rows={2}
                        placeholder="paste answer code here…"
                        className="w-full border border-[#141413] bg-transparent p-2 text-[11px] focus:outline-none resize-none"
                      />
                      <button
                        type="button"
                        disabled={!pasteInput.trim() || offlineBusy}
                        onClick={() => void handleApplyAnswerOnHost()}
                        className="w-full h-9 bg-[#141413] text-[#fcfcfb] cursor-pointer disabled:opacity-40"
                      >
                        connect offline peer →
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-3">
                <label className="block text-[11px] text-[#6b6b66]">
                  1. scan or paste offer code from device 1:
                </label>
                <textarea
                  value={pasteInput}
                  onChange={(e) => setPasteInput(e.target.value)}
                  rows={3}
                  placeholder="paste offer code here…"
                  className="w-full border border-[#141413] bg-transparent p-2 text-[11px] focus:outline-none resize-none"
                />
                <button
                  type="button"
                  disabled={!pasteInput.trim() || offlineBusy}
                  onClick={() => void handleApplyOfferOnJoiner()}
                  className="w-full h-10 bg-[#141413] text-[#fcfcfb] cursor-pointer disabled:opacity-40"
                >
                  {offlineBusy ? 'generating answer…' : '2. generate offline answer'}
                </button>

                {answerCode && (
                  <div className="space-y-3 border-t border-[rgba(20,20,19,0.2)] pt-3">
                    {answerCode.length <= 1800 && (
                      <div className="flex justify-center">
                        <div className="border border-[#141413] p-2 bg-[#fcfcfb]">
                          <QRCodeSVG
                            value={answerCode}
                            size={172}
                            bgColor="#fcfcfb"
                            fgColor="#141413"
                            level="L"
                          />
                        </div>
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleCopy(answerCode)}
                      className="w-full h-9 border border-[#141413] text-[#141413] cursor-pointer hover:bg-[#141413]/[0.04]"
                    >
                      {copied ? 'answer copied ✓' : 'copy answer code for device 1'}
                    </button>
                  </div>
                )}
              </div>
            )}

            {offlineStatus && (
              <p className="text-[11px] text-[#141413] border-t border-[rgba(20,20,19,0.2)] pt-2">
                {offlineStatus}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
