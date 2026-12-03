import { toast } from 'sonner';

/*
 * The installable app (PRD §6.16): service worker registration, the "new
 * version" prompt, the install prompt and the home-screen shortcuts.
 */

type LaunchAction = 'task' | 'search';

/** What a home-screen shortcut asked for (`/?launch=task`), read once at startup. */
let launch: LaunchAction | null = null;
try {
  const url = new URL(location.href);
  const value = url.searchParams.get('launch');
  if (value === 'task' || value === 'search') launch = value;
  if (value) {
    url.searchParams.delete('launch');
    history.replaceState(history.state, '', url.pathname + url.search + url.hash);
  }
} catch {
  /* not a browser */
}

/** The shortcut's action (read it in a state initializer, then clear it once used). */
export function launchAction(): LaunchAction | null {
  return launch;
}

export function clearLaunchAction() {
  launch = null;
}

// --- Install --------------------------------------------------------------

type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
let installEvent: InstallEvent | null = null;
const installListeners = new Set<() => void>();

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installEvent = e as InstallEvent;
    installListeners.forEach((l) => l());
  });
  window.addEventListener('appinstalled', () => {
    installEvent = null;
    installListeners.forEach((l) => l());
  });
}

export function canInstall() {
  return installEvent !== null;
}

export function onInstallChange(listener: () => void) {
  installListeners.add(listener);
  return () => installListeners.delete(listener);
}

/** Shows the browser's own install dialog (Chrome, Edge, Android). */
export async function promptInstall() {
  const e = installEvent;
  if (!e) return;
  installEvent = null;
  installListeners.forEach((l) => l());
  await e.prompt();
}

// --- Updates --------------------------------------------------------------

const RELOADED = 'notey:reloadedForUpdate';

/**
 * Registers the service worker (production builds only). A new version waits
 * until you choose Reload, so a deploy never reloads the page while you type.
 * If a lazy chunk from the old version is gone (deployed over), the app
 * updates and reloads once instead of breaking.
 */
export async function registerServiceWorker() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  const { registerSW } = await import('virtual:pwa-register');
  let registration: ServiceWorkerRegistration | undefined;
  const updateSW = registerSW({
    onRegisteredSW(_url, r) {
      registration = r;
      // Look for a new version every hour while the app stays open.
      if (r) setInterval(() => void r.update().catch(() => {}), 60 * 60 * 1000);
    },
    onNeedRefresh() {
      toast('A new version of Notey is ready.', {
        id: 'notey-update',
        duration: Infinity,
        action: { label: 'Reload', onClick: () => void updateSW(true) },
      });
    },
  });

  window.addEventListener('vite:preloadError', (event) => {
    if (sessionStorage.getItem(RELOADED)) return; // already tried: let the error screen show
    event.preventDefault();
    sessionStorage.setItem(RELOADED, '1');
    void (async () => {
      await registration?.update().catch(() => {});
      if (registration?.waiting) await updateSW(true);
      else location.reload();
    })();
  });
  // A successful start clears the guard, so the next deploy gets the same help.
  setTimeout(() => sessionStorage.removeItem(RELOADED), 10_000);
}
