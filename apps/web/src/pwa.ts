import { ref } from 'vue';

/** Chrome's install prompt event (not in the DOM typings). */
interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

/** Running as the installed app (its own window, no browser bar). */
export const pwaInstalled = ref(false);
/** Chrome offered installation: Settings shows Install app. */
export const pwaCanInstall = ref(false);
/** Installing needs https (or localhost); a plain http LAN address cannot install. */
export const pwaSecure = ref(true);
let promptEvent: InstallPromptEvent | undefined;

/** Registers the service worker and listens for Chrome's install offer. */
export function startPwa() {
  pwaSecure.value = window.isSecureContext;
  const display = window.matchMedia(
    '(display-mode: standalone), (display-mode: fullscreen), (display-mode: minimal-ui)',
  );
  const sync = () => (pwaInstalled.value = display.matches);
  sync();
  display.addEventListener('change', sync);
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    promptEvent = event as InstallPromptEvent;
    pwaCanInstall.value = true;
  });
  window.addEventListener('appinstalled', () => {
    pwaInstalled.value = true;
    pwaCanInstall.value = false;
    promptEvent = undefined;
  });
  if (!pwaSecure.value || !('serviceWorker' in navigator)) return;
  const register = () =>
    navigator.serviceWorker
      .register('/sw.js', { scope: '/', updateViaCache: 'none' })
      .catch(() => {});
  if (document.readyState === 'complete') void register();
  else window.addEventListener('load', () => void register(), { once: true });
}

/** Shows Chrome's install dialog; afterwards Chrome may offer it again only after a reload. */
export async function installPwa() {
  const event = promptEvent;
  if (!event) return;
  promptEvent = undefined;
  pwaCanInstall.value = false;
  await event.prompt().catch(() => {});
}
