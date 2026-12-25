import { useEffect, useState, type FormEvent } from 'react';
import {
  connectGoogleDrive,
  disconnectGoogleDrive,
  fetchDriveAccountInfo,
  getBakedGoogleClientId,
  getCachedDriveAccount,
  getGoogleClientId,
  isDriveAutoSyncEnabled,
  isDriveConnected,
  setCustomGoogleClientId,
  setDriveAutoSyncEnabled,
  subscribeDriveAuth,
  type DriveAccountInfo,
} from '../cloud/googleDrive';
import { formatBytes } from '../utils/format';

interface DriveModalProps {
  open: boolean;
  onClose: () => void;
  onSyncNow?: () => void;
}

export function DriveModal({ open, onClose, onSyncNow }: DriveModalProps) {
  const bakedClientId = getBakedGoogleClientId();
  const [clientId, setClientId] = useState<string>(() => getGoogleClientId());
  const [connected, setConnected] = useState<boolean>(() => isDriveConnected());
  const [account, setAccount] = useState<DriveAccountInfo | null>(() =>
    getCachedDriveAccount()
  );
  const [autoSync, setAutoSync] = useState<boolean>(() => isDriveAutoSyncEnabled());
  const [busy, setBusy] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedOrigin, setCopiedOrigin] = useState<boolean>(false);

  useEffect(() => {
    const syncState = () => {
      setConnected(isDriveConnected());
      setAccount(getCachedDriveAccount());
      setAutoSync(isDriveAutoSyncEnabled());
    };
    return subscribeDriveAuth(syncState);
  }, []);

  useEffect(() => {
    if (!open) {
      setError(null);
      return;
    }

    if (isDriveConnected() && !getCachedDriveAccount()) {
      void fetchDriveAccountInfo()
        .then((info) => setAccount(info))
        .catch(() => undefined);
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const currentOrigin = window.location.origin;

  const handleConnect = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const info = await connectGoogleDrive(bakedClientId || clientId);
      setAccount(info);
      setConnected(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Google Drive connection failed');
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = () => {
    disconnectGoogleDrive();
    setConnected(false);
    setAccount(null);
    setError(null);
  };

  const handleToggleAutoSync = () => {
    const next = !autoSync;
    setAutoSync(next);
    setDriveAutoSyncEnabled(next);
  };

  const handleCopyOrigin = async () => {
    try {
      await navigator.clipboard.writeText(currentOrigin);
      setCopiedOrigin(true);
      window.setTimeout(() => setCopiedOrigin(false), 1500);
    } catch {
      // Ignore clipboard permission errors
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#141413]/45 p-4 md:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="Google Drive cloud storage"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-lg bg-[#fcfcfb] text-[#141413] border border-[#141413]">
        {/* Header */}
        <div className="h-12 px-5 md:px-6 border-b border-[#141413] flex items-center justify-between">
          <div className="flex items-baseline gap-2.5">
            <span className="font-sans text-sm font-medium lowercase tracking-tight">
              google drive storage
            </span>
            <span className="font-mono text-[11px] text-[#6b6b66]">
              {connected ? 'connected' : 'private · drive.file'}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Google Drive dialog"
            className="font-mono text-sm text-[#6b6b66] hover:text-[#141413] cursor-pointer px-1"
          >
            ×
          </button>
        </div>

        {connected ? (
          <div className="p-6 space-y-5">
            <div className="border-b border-[rgba(20,20,19,0.2)] pb-4 space-y-1.5 font-mono text-xs">
              <div className="flex items-baseline justify-between gap-4">
                <span className="text-[#6b6b66]">account</span>
                <span className="text-[#141413] truncate">
                  {account?.email || 'signed in'}
                </span>
              </div>
              {account && account.limitBytes > 0 && (
                <div className="flex items-baseline justify-between gap-4 tabular">
                  <span className="text-[#6b6b66]">storage</span>
                  <span className="text-[#141413]">
                    {formatBytes(account.usageBytes)} / {formatBytes(account.limitBytes)}
                  </span>
                </div>
              )}
              <div className="flex items-baseline justify-between gap-4">
                <span className="text-[#6b6b66]">folder</span>
                <span className="text-[#141413]">My Drive / poyo / &lt;room&gt;</span>
              </div>
            </div>

            <div className="flex items-center justify-between gap-4">
              <div>
                <p className="text-sm text-[#141413]">auto-backup notes &amp; beamed files</p>
                <p className="font-mono text-[11px] text-[#6b6b66] mt-0.5">
                  saves original quality directly to your google drive
                </p>
              </div>
              <button
                type="button"
                onClick={handleToggleAutoSync}
                className={`h-8 px-3 font-mono text-xs border border-[#141413] cursor-pointer ${
                  autoSync
                    ? 'bg-[#141413] text-[#fcfcfb]'
                    : 'bg-[#fcfcfb] text-[#141413]'
                }`}
              >
                {autoSync ? 'on' : 'off'}
              </button>
            </div>

            <div className="pt-2 flex items-center justify-between gap-4">
              <div className="flex items-center gap-4">
                <button
                  type="button"
                  onClick={handleDisconnect}
                  className="font-mono text-xs text-[#6b6b66] hover:text-[#141413] underline underline-offset-4 cursor-pointer"
                >
                  disconnect
                </button>
                {onSyncNow && (
                  <button
                    type="button"
                    onClick={() => {
                      onSyncNow();
                      onClose();
                    }}
                    className="font-mono text-xs text-[#141413] underline underline-offset-4 hover:opacity-70 cursor-pointer"
                  >
                    sync now ↻
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={onClose}
                className="h-10 px-5 bg-[#141413] text-[#fcfcfb] font-mono text-xs cursor-pointer hover:bg-[#141413]/90"
              >
                done
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={(e) => void handleConnect(e)} className="p-6 space-y-5">
            <p className="text-sm text-[#141413] leading-relaxed">
              Back up saved rooms, notes, and original-quality images &amp; videos directly to your own Google Drive (<span className="font-mono text-xs">My Drive/poyo/</span>). Only files created by poyo are accessible.
            </p>

            {!bakedClientId && (
              <div>
                <label
                  htmlFor="poyo-google-client-id"
                  className="block font-mono text-[11px] uppercase tracking-wider text-[#6b6b66] mb-2"
                >
                  google oauth client id
                </label>
                <input
                  id="poyo-google-client-id"
                  type="text"
                  value={clientId}
                  onChange={(e) => {
                    setClientId(e.target.value);
                    setCustomGoogleClientId(e.target.value);
                  }}
                  placeholder="1234567890-xxxx.apps.googleusercontent.com"
                  spellCheck={false}
                  autoComplete="off"
                  className="w-full bg-transparent border-0 border-b border-[#141413] pb-2 font-mono text-xs text-[#141413] placeholder:text-[#6b6b66]/50 focus:outline-none"
                />

                <div className="mt-4 pt-4 border-t border-[rgba(20,20,19,0.2)] font-mono text-[11px] text-[#6b6b66] space-y-1.5 leading-relaxed">
                  <p className="text-[#141413]">one-time setup (google cloud console):</p>
                  <p>1. enable &ldquo;google drive api&rdquo; in a free project.</p>
                  <p>2. oauth consent screen → external (testing) → add your gmail as test user.</p>
                  <p>3. credentials → oauth client id (web app) → authorized js origin:</p>
                  <div className="flex items-center justify-between gap-2 pt-1 text-[#141413]">
                    <span className="truncate">{currentOrigin}</span>
                    <button
                      type="button"
                      onClick={() => void handleCopyOrigin()}
                      className="underline underline-offset-4 cursor-pointer shrink-0"
                    >
                      {copiedOrigin ? 'copied' : 'copy'}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {error && (
              <p className="font-mono text-[11px] text-[#d9381e] leading-relaxed">
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={busy || (!bakedClientId && !clientId.trim())}
              className="w-full h-11 px-5 bg-[#141413] text-[#fcfcfb] font-mono text-xs tracking-tight flex items-center justify-between cursor-pointer hover:bg-[#141413]/90 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <span>{busy ? 'connecting to google drive…' : 'connect google drive'}</span>
              <span aria-hidden="true">→</span>
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
