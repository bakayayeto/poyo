import { useEffect, useState } from 'react';
import type { FileTransferItem } from '../types';
import { formatBytes } from '../utils/format';
import { DeviceIcon } from './DeviceIcon';

interface MediaPreviewModalProps {
  item: FileTransferItem | null;
  kind: 'image' | 'video' | null;
  onClose: () => void;
}

export function MediaPreviewModal({ item, kind, onClose }: MediaPreviewModalProps) {
  const [dimensions, setDimensions] = useState<{ w: number; h: number } | null>(null);

  useEffect(() => {
    setDimensions(null);
    if (!item) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [item, onClose]);

  if (!item || !kind || !item.downloadUrl) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-[#141413]/85 p-3 md:p-6"
      role="dialog"
      aria-modal="true"
      aria-label={`Preview ${item.name}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full h-full max-w-5xl mx-auto flex flex-col bg-[#fcfcfb] text-[#141413] border border-[#141413] overflow-hidden">
        {/* Top Metadata Strip */}
        <div className="h-12 shrink-0 px-4 md:px-6 border-b border-[#141413] flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <DeviceIcon device={item.device} />
            <span className="text-sm text-[#141413] truncate" title={item.name}>
              {item.name}
            </span>
            <span className="hidden sm:inline font-mono text-[11px] tabular text-[#6b6b66] shrink-0">
              {formatBytes(item.size)}
              {dimensions ? ` · ${dimensions.w}×${dimensions.h}` : ''}
            </span>
          </div>

          <div className="flex items-center gap-4 shrink-0">
            <a
              href={item.downloadUrl}
              download={item.name}
              className="h-8 px-3.5 bg-[#141413] text-[#fcfcfb] font-mono text-xs flex items-center gap-1.5 hover:bg-[#141413]/90"
            >
              <span>download</span>
              <span aria-hidden="true">↓</span>
            </a>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close preview"
              className="font-mono text-sm text-[#6b6b66] hover:text-[#141413] cursor-pointer px-1"
            >
              ×
            </button>
          </div>
        </div>

        {/* Full-Resolution Media Viewport */}
        <div className="flex-1 min-h-0 flex items-center justify-center bg-[#141413] p-2 md:p-4 overflow-auto">
          {kind === 'image' ? (
            <img
              src={item.downloadUrl}
              alt={item.name}
              onLoad={(e) => {
                const el = e.currentTarget;
                if (el.naturalWidth && el.naturalHeight) {
                  setDimensions({ w: el.naturalWidth, h: el.naturalHeight });
                }
              }}
              className="max-h-full max-w-full object-contain select-none"
            />
          ) : (
            <video
              src={item.downloadUrl}
              controls
              autoPlay
              playsInline
              onLoadedMetadata={(e) => {
                const el = e.currentTarget;
                if (el.videoWidth && el.videoHeight) {
                  setDimensions({ w: el.videoWidth, h: el.videoHeight });
                }
              }}
              className="max-h-full max-w-full object-contain"
            />
          )}
        </div>

        {/* Bottom Hairline Bar */}
        <div className="h-10 shrink-0 px-4 md:px-6 border-t border-[#141413] flex items-center justify-between font-mono text-[11px] tabular text-[#6b6b66]">
          <span>
            original quality · {formatBytes(item.size)}
            {dimensions ? ` · ${dimensions.w}×${dimensions.h} px` : ''}
          </span>
          <span className="hidden sm:inline">esc to close</span>
        </div>
      </div>
    </div>
  );
}
