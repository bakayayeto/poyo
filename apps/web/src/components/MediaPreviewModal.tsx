import { useEffect, useRef, useState } from 'react';
import type { FileTransferItem } from '../types';
import { formatBytes, formatIndex } from '../utils/format';
import { DeviceIcon } from './DeviceIcon';

export interface PreviewEntry {
  item: FileTransferItem;
  kind: 'image' | 'video';
  motionUrl?: string;
}

interface MediaPreviewModalProps {
  entries: PreviewEntry[];
  activeIndex: number;
  onChangeIndex: (nextIndex: number) => void;
  onClose: () => void;
}

export function MediaPreviewModal({
  entries,
  activeIndex,
  onChangeIndex,
  onClose,
}: MediaPreviewModalProps) {
  const [dimensions, setDimensions] = useState<{ w: number; h: number } | null>(null);
  const [playingLive, setPlayingLive] = useState<boolean>(false);
  const liveVideoRef = useRef<HTMLVideoElement | null>(null);

  const current = activeIndex >= 0 && activeIndex < entries.length ? entries[activeIndex] : null;
  const hasMultiple = entries.length > 1;

  useEffect(() => {
    setDimensions(null);
    setPlayingLive(false);
    if (!current) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      } else if (e.key === 'ArrowLeft' && hasMultiple) {
        e.preventDefault();
        onChangeIndex((activeIndex - 1 + entries.length) % entries.length);
      } else if (e.key === 'ArrowRight' && hasMultiple) {
        e.preventDefault();
        onChangeIndex((activeIndex + 1) % entries.length);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [current, activeIndex, entries.length, hasMultiple, onChangeIndex, onClose]);

  if (!current || !current.item.downloadUrl) return null;

  const { item, kind, motionUrl } = current;
  const displayImageUrl = item.previewUrl ?? item.downloadUrl;

  const startLive = () => {
    if (!motionUrl) return;
    setPlayingLive(true);
    const v = liveVideoRef.current;
    if (v) {
      v.currentTime = 0;
      void v.play().catch(() => undefined);
    }
  };

  const stopLive = () => {
    setPlayingLive(false);
    const v = liveVideoRef.current;
    if (v) {
      v.pause();
      v.currentTime = 0;
    }
  };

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
            {hasMultiple && (
              <span className="font-mono text-[11px] tabular text-[#6b6b66] shrink-0">
                {formatIndex(activeIndex + 1)}/{formatIndex(entries.length)}
              </span>
            )}
            <DeviceIcon device={item.device} />
            <span className="text-sm text-[#141413] truncate" title={item.name}>
              {item.name}
            </span>
            <span className="hidden sm:inline font-mono text-[11px] tabular text-[#6b6b66] shrink-0">
              {formatBytes(item.size)}
              {dimensions ? ` · ${dimensions.w}×${dimensions.h}` : ''}
            </span>
          </div>

          <div className="flex items-center gap-3 sm:gap-4 shrink-0">
            {kind === 'image' && motionUrl && (
              <button
                type="button"
                onClick={() => (playingLive ? stopLive() : startLive())}
                className="h-8 px-3 border border-[#141413] bg-[#fcfcfb] text-[#141413] font-mono text-xs flex items-center gap-1.5 cursor-pointer hover:bg-[#141413]/[0.05]"
              >
                <span className={playingLive ? 'text-[#d9381e]' : 'text-[#141413]'}>■</span>
                <span>{playingLive ? 'stop live' : 'play live'}</span>
              </button>
            )}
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
        <div
          onMouseDown={() => {
            if (kind === 'image' && motionUrl) startLive();
          }}
          onMouseUp={() => {
            if (kind === 'image' && motionUrl && playingLive) stopLive();
          }}
          onTouchStart={() => {
            if (kind === 'image' && motionUrl) startLive();
          }}
          onTouchEnd={() => {
            if (kind === 'image' && motionUrl && playingLive) stopLive();
          }}
          className="relative flex-1 min-h-0 flex items-center justify-center bg-[#141413] p-2 md:p-4 overflow-auto select-none"
        >
          {kind === 'image' ? (
            <>
              <img
                key={item.id}
                src={displayImageUrl}
                alt={item.name}
                onLoad={(e) => {
                  const el = e.currentTarget;
                  if (el.naturalWidth && el.naturalHeight) {
                    setDimensions({ w: el.naturalWidth, h: el.naturalHeight });
                  }
                }}
                className={`max-h-full max-w-full object-contain select-none transition-opacity duration-150 ${
                  playingLive ? 'opacity-0' : 'opacity-100'
                }`}
              />
              {motionUrl && (
                <video
                  ref={liveVideoRef}
                  src={motionUrl}
                  playsInline
                  loop
                  preload="auto"
                  className={`absolute inset-2 md:inset-4 m-auto max-h-[calc(100%-1rem)] max-w-[calc(100%-1rem)] object-contain transition-opacity duration-150 ${
                    playingLive ? 'opacity-100' : 'opacity-0 pointer-events-none'
                  }`}
                />
              )}
            </>
          ) : (
            <video
              key={item.id}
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

        {/* Bottom Hairline Bar with Prev/Next Navigation */}
        <div className="h-10 shrink-0 px-4 md:px-6 border-t border-[#141413] flex items-center justify-between font-mono text-[11px] tabular text-[#6b6b66]">
          <span>
            {motionUrl ? 'live photo · hold or click play live · ' : ''}
            original quality · {formatBytes(item.size)}
            {dimensions ? ` · ${dimensions.w}×${dimensions.h} px` : ''}
          </span>

          {hasMultiple ? (
            <div className="flex items-center gap-4 text-[#141413]">
              <button
                type="button"
                onClick={() =>
                  onChangeIndex((activeIndex - 1 + entries.length) % entries.length)
                }
                className="underline underline-offset-4 hover:opacity-70 cursor-pointer"
              >
                ← prev
              </button>
              <button
                type="button"
                onClick={() => onChangeIndex((activeIndex + 1) % entries.length)}
                className="underline underline-offset-4 hover:opacity-70 cursor-pointer"
              >
                next →
              </button>
            </div>
          ) : (
            <span className="hidden sm:inline">esc to close</span>
          )}
        </div>
      </div>
    </div>
  );
}
