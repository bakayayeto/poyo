import { useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { buildRoomUrl } from '../utils/format';

interface RoomQrModalProps {
  open: boolean;
  roomCode: string;
  roomTitle?: string;
  onClose: () => void;
}

export function RoomQrModal({ open, roomCode, roomTitle, onClose }: RoomQrModalProps) {
  const [copied, setCopied] = useState<boolean>(false);

  useEffect(() => {
    if (!open) {
      setCopied(false);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const shareUrl = buildRoomUrl(roomCode);
  const canWebShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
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
      <div className="w-full max-w-sm bg-[#fcfcfb] text-[#141413] border border-[#141413]">
        <div className="h-12 px-5 border-b border-[#141413] flex items-center justify-between">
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
              onClick={() => void handleCopy()}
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
      </div>
    </div>
  );
}
