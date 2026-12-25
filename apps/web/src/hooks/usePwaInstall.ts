import { useCallback, useEffect, useState } from 'react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

let deferredInstallPrompt: BeforeInstallPromptEvent | null = null;
const promptListeners = new Set<() => void>();

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredInstallPrompt = event as BeforeInstallPromptEvent;
    promptListeners.forEach((listener) => listener());
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    promptListeners.forEach((listener) => listener());
  });
}

function checkStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = navigator as Navigator & { standalone?: boolean };
  return (
    window.matchMedia?.('(display-mode: standalone)').matches === true ||
    nav.standalone === true
  );
}

function checkIos(): boolean {
  if (typeof navigator === 'undefined') return false;
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

export function usePwaInstall() {
  const [canPromptNative, setCanPromptNative] = useState<boolean>(
    () => deferredInstallPrompt !== null
  );
  const [isStandalone, setIsStandalone] = useState<boolean>(() => checkStandalone());
  const isIos = checkIos();

  useEffect(() => {
    const sync = () => {
      setCanPromptNative(deferredInstallPrompt !== null);
      setIsStandalone(checkStandalone());
    };

    promptListeners.add(sync);
    const media = window.matchMedia?.('(display-mode: standalone)');
    media?.addEventListener?.('change', sync);

    return () => {
      promptListeners.delete(sync);
      media?.removeEventListener?.('change', sync);
    };
  }, []);

  const triggerInstall = useCallback(async (): Promise<'accepted' | 'dismissed' | 'manual'> => {
    if (!deferredInstallPrompt) {
      return 'manual';
    }
    const promptEvent = deferredInstallPrompt;
    deferredInstallPrompt = null;
    setCanPromptNative(false);
    await promptEvent.prompt();
    const { outcome } = await promptEvent.userChoice;
    return outcome;
  }, []);

  return {
    canPromptNative,
    isStandalone,
    isIos,
    triggerInstall,
  };
}
