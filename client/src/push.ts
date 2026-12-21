import { api } from './api';

/**
 * Phone and browser alerts (web push).
 *   unsupported   this browser cannot show alerts
 *   needs-install iPhone and iPad only allow alerts once the app is on the Home Screen
 *   ready         alerts can be turned on
 */
export type PushSupport = 'unsupported' | 'needs-install' | 'ready';

function isIos(): boolean {
  const ua = navigator.userAgent || '';
  return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

function isInstalled(): boolean {
  const standaloneFlag = (navigator as unknown as { standalone?: boolean }).standalone === true;
  return standaloneFlag || (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches);
}

export function pushSupport(): PushSupport {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return 'unsupported';
  const capable = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  if (capable) return 'ready';
  return isIos() && !isInstalled() ? 'needs-install' : 'unsupported';
}

function keyToBytes(base64Url: string): Uint8Array {
  const padded = base64Url + '='.repeat((4 - (base64Url.length % 4)) % 4);
  const raw = atob(padded.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (ch) => ch.charCodeAt(0));
}

async function currentSubscription(): Promise<PushSubscription | null> {
  if (pushSupport() !== 'ready') return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return reg ? reg.pushManager.getSubscription() : null;
}

export interface PushStatus {
  support: PushSupport;
  /** The browser's own setting: 'granted', 'denied' or 'default' (not asked yet). */
  permission: NotificationPermission | 'unavailable';
  /** True when this device is set up for alerts in this league. */
  on: boolean;
  /** False when the server has no alert keys, so the option should not be offered. */
  serverReady: boolean;
}

export async function getPushStatus(): Promise<PushStatus> {
  const support = pushSupport();
  if (support !== 'ready') return { support, permission: 'unavailable', on: false, serverReady: true };
  const sub = await currentSubscription();
  const cfg = await api.getPushConfig(sub?.endpoint).catch(() => ({ publicKey: null, subscribed: false }));
  return {
    support,
    permission: Notification.permission,
    on: Boolean(sub) && cfg.subscribed && Notification.permission === 'granted',
    serverReady: Boolean(cfg.publicKey),
  };
}

export async function enablePush(): Promise<void> {
  if (pushSupport() !== 'ready') throw new Error('This browser cannot show alerts');
  const cfg = await api.getPushConfig();
  if (!cfg.publicKey) throw new Error('Alerts are not available right now');
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error('Alerts are blocked. Allow notifications for this site in your browser or phone settings, then try again.');
  }
  const reg = await navigator.serviceWorker.ready;
  const sub =
    (await reg.pushManager.getSubscription()) ??
    (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyToBytes(cfg.publicKey) as BufferSource }));
  const json = sub.toJSON() as { endpoint?: string; keys?: { p256dh?: string; auth?: string } };
  if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) throw new Error('This device could not be set up for alerts');
  await api.subscribePush({ endpoint: json.endpoint, keys: { p256dh: json.keys.p256dh, auth: json.keys.auth } });
}

/** Stops alerts for the signed-in person on this device. The browser keeps its own permission. */
export async function forgetThisDevice(): Promise<void> {
  const sub = await currentSubscription();
  if (sub) await api.unsubscribePush(sub.endpoint);
}
