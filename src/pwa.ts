import { registerSW } from 'virtual:pwa-register';

/**
 * Registers the service worker that precaches the app shell and star data, so the
 * app works with no signal after the first visit.
 */
export function registerOffline(onStatus: (offlineReady: boolean) => void) {
  if (!('serviceWorker' in navigator)) return;
  registerSW({
    immediate: true,
    onOfflineReady: () => onStatus(true),
    onRegisteredSW: () => {
      if (navigator.serviceWorker.controller) onStatus(true);
    },
  });
}
