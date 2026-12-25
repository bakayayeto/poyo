import { useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { usePwaInstall } from '../hooks/usePwaInstall';
import { DeviceIcon } from './DeviceIcon';

interface InstallModalProps {
  open: boolean;
  onClose: () => void;
}

function getCleanAppUrl(widget = false): string {
  const url = new URL(window.location.href);
  url.search = widget ? '?widget=1' : '';
  url.hash = '';
  return url.toString();
}

export function InstallModal({ open, onClose }: InstallModalProps) {
  const { canPromptNative, isStandalone, isIos, triggerInstall } = usePwaInstall();
  const [desktopNote, setDesktopNote] = useState<string | null>(null);
  const [widgetQr, setWidgetQr] = useState<boolean>(false);

  useEffect(() => {
    if (!open) {
      setDesktopNote(null);
      return;
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const appUrl = getCleanAppUrl(widgetQr);

  const handleDesktopDownload = async () => {
    if (isStandalone) {
      setDesktopNote('already running as installed desktop app.');
      return;
    }

    if (canPromptNative) {
      const outcome = await triggerInstall();
      if (outcome === 'accepted') {
        onClose();
        return;
      }
      if (outcome === 'dismissed') {
        setDesktopNote('install prompt dismissed — click again anytime.');
        return;
      }
    }

    setDesktopNote('click the install icon in your browser address bar or menu (⋮) → install poyo.');
  };

  const handleMobileTapInstall = async () => {
    if (canPromptNative) {
      const outcome = await triggerInstall();
      if (outcome === 'accepted') {
        onClose();
      }
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#141413]/45 p-4 md:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="Install poyo"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-2xl bg-[#fcfcfb] text-[#141413] border border-[#141413]">
        {/* Modal Header */}
        <div className="h-12 px-5 md:px-6 border-b border-[#141413] flex items-center justify-between">
          <div className="flex items-baseline gap-2.5">
            <span className="font-sans text-sm font-medium lowercase tracking-tight">
              install poyo
            </span>
            <span className="font-mono text-[11px] text-[#6b6b66]">
              mobile &amp; desktop
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close install dialog"
            className="font-mono text-sm text-[#6b6b66] hover:text-[#141413] cursor-pointer px-1"
          >
            ×
          </button>
        </div>

        {/* Two Choices Only: 01 Mobile (QR) | 02 Desktop (Download) */}
        <div className="grid grid-cols-1 md:grid-cols-2">
          {/* Choice 01: Mobile QR */}
          <div className="p-6 md:p-7 border-b md:border-b-0 md:border-r border-[#141413] flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between gap-2 font-mono text-xs text-[#6b6b66] mb-5">
                <div className="flex items-center gap-2">
                  <span className="tabular">01</span>
                  <span>·</span>
                  <DeviceIcon device="mobile" />
                  <span className="text-[#141413]">mobile</span>
                </div>
                <button
                  type="button"
                  onClick={() => setWidgetQr((v) => !v)}
                  className="text-[11px] text-[#6b6b66] hover:text-[#141413] underline underline-offset-4 cursor-pointer"
                >
                  {widgetQr ? 'full app qr' : 'widget qr'}
                </button>
              </div>

              <div className="inline-block border border-[#141413] p-2.5 bg-[#fcfcfb]">
                <QRCodeSVG
                  value={appUrl}
                  size={148}
                  bgColor="#fcfcfb"
                  fgColor="#141413"
                  level="M"
                />
              </div>
            </div>

            <div className="mt-5 font-mono text-[11px] text-[#6b6b66] leading-relaxed">
              <p className="text-[#141413]">
                {widgetQr ? 'scan for compact mobile widget' : 'scan with phone camera'}
              </p>
              <p className="mt-1">
                {widgetQr
                  ? '1-tap beam & quick notes · works in android web-widget apps or pinned shortcut'
                  : isIos
                    ? 'safari: tap share → add to home screen'
                    : 'add to home screen · long-press icon for quick widget & shortcuts'}
              </p>
              {canPromptNative && (
                <button
                  type="button"
                  onClick={() => void handleMobileTapInstall()}
                  className="md:hidden mt-2 text-[#141413] underline underline-offset-4 cursor-pointer"
                >
                  install on this phone ↓
                </button>
              )}
            </div>
          </div>

          {/* Choice 02: Desktop Download */}
          <div className="p-6 md:p-7 flex flex-col justify-between">
            <div>
              <div className="flex items-center gap-2 font-mono text-xs text-[#6b6b66] mb-5">
                <span className="tabular">02</span>
                <span>·</span>
                <DeviceIcon device="desktop" />
                <span className="text-[#141413]">desktop</span>
              </div>

              <p className="text-sm text-[#141413] leading-relaxed">
                Install poyo as a standalone app window on your computer for instant file beaming and synced notes.
              </p>
              <p className="mt-3 font-mono text-[11px] text-[#6b6b66]">
                windows · macos · linux
              </p>
            </div>

            <div className="mt-8">
              <button
                type="button"
                onClick={() => void handleDesktopDownload()}
                className="w-full h-11 px-5 bg-[#141413] text-[#fcfcfb] font-mono text-xs tracking-tight flex items-center justify-between cursor-pointer hover:bg-[#141413]/90"
              >
                <span>download for desktop</span>
                <span aria-hidden="true">↓</span>
              </button>

              {desktopNote && (
                <p className="mt-3 font-mono text-[11px] text-[#6b6b66] leading-relaxed">
                  {desktopNote}
                </p>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
