import { useEffect, useState } from 'react';

export function useObjectUrl(blob: Blob | undefined | null): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!blob) {
      setUrl(null);
      return;
    }
    const next = URL.createObjectURL(blob);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [blob]);
  return url;
}

export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

export function useInstallPrompt(): {
  available: boolean;
  promptInstall: () => Promise<void>;
} {
  const [available, setAvailable] = useState(Boolean(window.__pwaPrompt));
  useEffect(() => {
    const onPrompt = () => setAvailable(true);
    const onInstalled = () => setAvailable(false);
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);
  const promptInstall = async () => {
    const event = window.__pwaPrompt;
    if (!event) return;
    event.prompt();
    await event.userChoice;
    window.__pwaPrompt = null;
    setAvailable(false);
  };
  return { available, promptInstall };
}
