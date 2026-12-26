import { useCallback, useEffect, useRef, useState } from 'react';
import { poyoSound } from '../audio/poyoSoundEngine';

interface LiveCameraModalProps {
  open: boolean;
  onClose: () => void;
  onCaptureFiles: (files: File[]) => void;
}

function formatStamp(): string {
  const d = new Date();
  return [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map((n) => String(n).padStart(2, '0'))
    .join('');
}

function pickVideoMime(): { mimeType: string; ext: string } {
  if (typeof MediaRecorder === 'undefined') {
    return { mimeType: 'video/webm', ext: 'webm' };
  }
  const list = [
    { mimeType: 'video/mp4', ext: 'mp4' },
    { mimeType: 'video/webm;codecs=vp9,opus', ext: 'webm' },
    { mimeType: 'video/webm;codecs=vp8,opus', ext: 'webm' },
    { mimeType: 'video/webm', ext: 'webm' },
  ];
  for (const c of list) {
    if (MediaRecorder.isTypeSupported(c.mimeType)) return c;
  }
  return { mimeType: '', ext: 'webm' };
}

export function LiveCameraModal({ open, onClose, onCaptureFiles }: LiveCameraModalProps) {
  const [facing, setFacing] = useState<'environment' | 'user'>('environment');
  const [capturingLive, setCapturingLive] = useState<boolean>(false);
  const [progressPct, setProgressPct] = useState<number>(0);
  const [error, setError] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const onCloseRef = useRef(onClose);
  const capturingRef = useRef(capturingLive);
  onCloseRef.current = onClose;
  capturingRef.current = capturingLive;

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  useEffect(() => {
    if (!open) {
      stopCamera();
      setCapturingLive(false);
      setProgressPct(0);
      setError(null);
      return;
    }

    let cancelled = false;
    setError(null);

    const start = async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setError('camera not supported in this browser');
        return;
      }
      try {
        stopCamera();
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: facing },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
          },
          audio: true,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => undefined);
        }
      } catch {
        // Retry without audio in case microphone is blocked
        try {
          const videoOnly = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: facing } },
            audio: false,
          });
          if (cancelled) {
            videoOnly.getTracks().forEach((t) => t.stop());
            return;
          }
          streamRef.current = videoOnly;
          if (videoRef.current) {
            videoRef.current.srcObject = videoOnly;
            await videoRef.current.play().catch(() => undefined);
          }
        } catch {
          if (!cancelled) setError('camera permission denied or unavailable');
        }
      }
    };

    void start();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !capturingRef.current) onCloseRef.current();
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      cancelled = true;
      window.removeEventListener('keydown', onKeyDown);
      stopCamera();
    };
  }, [open, facing, stopCamera]);

  if (!open) return null;

  const captureStillBlob = (): Promise<Blob | null> => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) {
      return Promise.resolve(null);
    }
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return Promise.resolve(null);
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    return new Promise((resolve) => {
      canvas.toBlob((blob) => resolve(blob), 'image/jpeg', 0.96);
    });
  };

  const handleSnapStill = async () => {
    const blob = await captureStillBlob();
    if (!blob) return;
    poyoSound.playDetent(1.0);
    const file = new File([blob], `photo-${formatStamp()}.jpg`, { type: 'image/jpeg' });
    onCaptureFiles([file]);
    onClose();
  };

  const handleCaptureLivePhoto = async () => {
    const stream = streamRef.current;
    if (!stream || capturingLive || typeof MediaRecorder === 'undefined') return;

    setCapturingLive(true);
    setProgressPct(0);
    poyoSound.playDetent(1.0);

    const stamp = formatStamp();
    const stillBlob = await captureStillBlob();
    const { mimeType, ext } = pickVideoMime();
    const chunks: Blob[] = [];

    try {
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };

      const done = new Promise<Blob>((resolve) => {
        recorder.onstop = () => {
          resolve(new Blob(chunks, { type: recorder.mimeType || mimeType || 'video/webm' }));
        };
      });

      recorder.start(150);

      const durationMs = 2500;
      const started = performance.now();
      const ticker = window.setInterval(() => {
        const pct = Math.min(100, ((performance.now() - started) / durationMs) * 100);
        setProgressPct(pct);
      }, 60);

      window.setTimeout(() => {
        window.clearInterval(ticker);
        setProgressPct(100);
        if (recorder.state !== 'inactive') {
          recorder.stop();
        }
      }, durationMs);

      const motionBlob = await done;
      const outFiles: File[] = [];

      if (stillBlob) {
        outFiles.push(new File([stillBlob], `live-${stamp}.jpg`, { type: 'image/jpeg' }));
      }
      if (motionBlob.size > 0) {
        outFiles.push(
          new File([motionBlob], `live-${stamp}.${ext}`, {
            type: motionBlob.type || mimeType || 'video/webm',
          })
        );
      }

      if (outFiles.length > 0) {
        onCaptureFiles(outFiles);
        onClose();
      }
    } catch {
      setError('live photo capture failed on this browser');
    } finally {
      setCapturingLive(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#141413]/75 p-3 md:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="Live Photo camera"
      onClick={(e) => {
        if (e.target === e.currentTarget && !capturingLive) onClose();
      }}
    >
      <div className="w-full max-w-xl bg-[#fcfcfb] text-[#141413] border border-[#141413] flex flex-col overflow-hidden">
        <div className="h-12 px-5 border-b border-[#141413] flex items-center justify-between">
          <div className="flex items-baseline gap-2.5">
            <span className="font-sans text-sm font-medium lowercase tracking-tight">
              live photo camera
            </span>
            <span className="font-mono text-[11px] text-[#6b6b66]">
              lossless still + 2.5s motion
            </span>
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              disabled={capturingLive}
              onClick={() => setFacing((f) => (f === 'environment' ? 'user' : 'environment'))}
              className="font-mono text-xs text-[#6b6b66] hover:text-[#141413] underline underline-offset-4 cursor-pointer"
            >
              flip
            </button>
            <button
              type="button"
              disabled={capturingLive}
              onClick={onClose}
              aria-label="Close camera"
              className="font-mono text-sm text-[#6b6b66] hover:text-[#141413] cursor-pointer px-1"
            >
              ×
            </button>
          </div>
        </div>

        <div className="relative bg-[#141413] aspect-[4/3] w-full flex items-center justify-center overflow-hidden">
          {error ? (
            <p className="font-mono text-xs text-[#fcfcfb]/80 px-6 text-center">{error}</p>
          ) : (
            <video
              ref={videoRef}
              autoPlay
              muted
              playsInline
              className="w-full h-full object-cover"
            />
          )}

          {capturingLive && (
            <div className="absolute top-3 left-3 px-2 py-1 bg-[#fcfcfb] border border-[#141413] font-mono text-[11px] text-[#141413] flex items-center gap-1.5">
              <span className="text-[#d9381e]">■</span>
              <span>CAPTURING LIVE…</span>
            </div>
          )}
        </div>

        {capturingLive && (
          <div className="h-[2px] w-full bg-[rgba(20,20,19,0.15)]">
            <div className="h-full bg-[#d9381e]" style={{ width: `${progressPct}%` }} />
          </div>
        )}

        <div className="p-4 border-t border-[#141413] grid grid-cols-2 gap-3">
          <button
            type="button"
            disabled={Boolean(error) || capturingLive}
            onClick={() => void handleSnapStill()}
            className="h-11 px-4 border border-[#141413] bg-[#fcfcfb] text-[#141413] font-mono text-xs cursor-pointer hover:bg-[#141413]/[0.04] disabled:opacity-40"
          >
            snap photo
          </button>
          <button
            type="button"
            disabled={Boolean(error) || capturingLive}
            onClick={() => void handleCaptureLivePhoto()}
            className="h-11 px-4 bg-[#141413] text-[#fcfcfb] font-mono text-xs cursor-pointer hover:bg-[#141413]/90 disabled:opacity-40"
          >
            {capturingLive ? 'recording…' : 'live photo (2.5s)'}
          </button>
        </div>
      </div>
    </div>
  );
}
