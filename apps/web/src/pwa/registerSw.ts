import { useEffect, useState } from 'react';

/**
 * Registers the static app-shell Service Worker in production builds.
 * Fails silently when service workers are unavailable or blocked (e.g. private windows / E2E).
 */
export function registerServiceWorker(isProd = import.meta.env.PROD): void {
  if (!isProd || typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return;
  }
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
      // Non-fatal: app works identically without SW caching
    });
  });
}

/** Tracks browser `navigator.onLine` connectivity for honest offline status display. */
export function useOnlineStatus(): boolean {
  const [online, setOnline] = useState(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine !== false,
  );

  useEffect(() => {
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  return online;
}
