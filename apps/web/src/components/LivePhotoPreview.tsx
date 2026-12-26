import { useRef, useState } from 'react';

interface LivePhotoPreviewProps {
  stillUrl: string;
  motionUrl: string;
  alt: string;
  onOpenFullPreview: () => void;
}

export function LivePhotoPreview({
  stillUrl,
  motionUrl,
  alt,
  onOpenFullPreview,
}: LivePhotoPreviewProps) {
  const [playing, setPlaying] = useState<boolean>(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const startMotion = () => {
    setPlaying(true);
    const v = videoRef.current;
    if (v) {
      v.currentTime = 0;
      void v.play().catch(() => undefined);
    }
  };

  const stopMotion = () => {
    setPlaying(false);
    const v = videoRef.current;
    if (v) {
      v.pause();
      v.currentTime = 0;
    }
  };

  return (
    <div className="mt-3 inline-block max-w-full">
      <div
        onMouseEnter={startMotion}
        onMouseLeave={stopMotion}
        onTouchStart={startMotion}
        onTouchEnd={stopMotion}
        onTouchCancel={stopMotion}
        className="relative inline-block border border-[rgba(20,20,19,0.25)] hover:border-[#141413] bg-[#fcfcfb] overflow-hidden select-none"
      >
        <img
          src={stillUrl}
          alt={alt}
          onClick={onOpenFullPreview}
          className={`max-h-56 w-auto max-w-full object-contain block cursor-zoom-in transition-opacity duration-150 ${
            playing ? 'opacity-0' : 'opacity-100'
          }`}
        />
        <video
          ref={videoRef}
          src={motionUrl}
          muted
          playsInline
          loop
          preload="auto"
          onClick={onOpenFullPreview}
          className={`absolute inset-0 w-full h-full object-contain bg-[#141413] cursor-zoom-in transition-opacity duration-150 ${
            playing ? 'opacity-100' : 'opacity-0 pointer-events-none'
          }`}
        />

        {/* Crisp Swiss LIVE indicator badge */}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            if (playing) stopMotion();
            else startMotion();
          }}
          title="Hold photo or tap to play Live Photo motion"
          className="absolute top-2 left-2 px-1.5 py-0.5 bg-[#fcfcfb]/95 border border-[#141413] font-mono text-[10px] tracking-wider text-[#141413] flex items-center gap-1 cursor-pointer"
        >
          <span className={playing ? 'text-[#d9381e]' : 'text-[#141413]'}>■</span>
          <span>{playing ? 'LIVE · PLAYING' : 'LIVE'}</span>
        </button>
      </div>
    </div>
  );
}
