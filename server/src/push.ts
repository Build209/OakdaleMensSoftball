import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as webpush from 'web-push';

export interface PushSubscriptionInput {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface PushPayload {
  title: string;
  body: string;
  /** Where tapping the alert opens, as a path on this site. */
  url: string;
  /** Alerts with the same tag replace each other instead of piling up. */
  tag: string;
  /** Answer buttons on the alert (shown on Android and desktop; iPhones just open the app). */
  actions?: { action: string; title: string }[];
  /** Lets a tapped answer button post the check-in without opening the app. */
  checkin?: { week: number; endpoint: string };
}

/** 'gone' means the phone or browser dropped the subscription and it should be forgotten. */
export type PushResult = 'ok' | 'gone' | 'error';

export interface PushService {
  publicKey: string;
  send(subscription: PushSubscriptionInput, payload: PushPayload): Promise<PushResult>;
}

/**
 * Browsers hand out a push address on the vendor's own service. We only ever send to those, so a signed-in
 * person cannot make the server call some other web address.
 */
const PUSH_HOST_SUFFIXES = [
  'fcm.googleapis.com',
  'push.services.mozilla.com',
  'push.apple.com',
  'notify.windows.com',
];

export function isAllowedPushEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== 'string' || endpoint.length > 600) return false;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
  const host = url.hostname.toLowerCase();
  return PUSH_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

const BASE64URL = /^[A-Za-z0-9_-]+={0,2}$/;

export function parseSubscription(body: unknown): PushSubscriptionInput | null {
  const b = (body ?? {}) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  const p256dh = b.keys?.p256dh;
  const auth = b.keys?.auth;
  if (!isAllowedPushEndpoint(b.endpoint)) return null;
  if (typeof p256dh !== 'string' || p256dh.length < 20 || p256dh.length > 200 || !BASE64URL.test(p256dh)) return null;
  if (typeof auth !== 'string' || auth.length < 8 || auth.length > 60 || !BASE64URL.test(auth)) return null;
  return { endpoint: b.endpoint, p256dh, auth };
}

/** The server's push identity. Made once, kept in the data folder, and the same for every league. */
export function loadVapidKeys(dataDir: string): { publicKey: string; privateKey: string } {
  const file = join(dataDir, 'vapid.json');
  if (existsSync(file)) {
    try {
      const saved = JSON.parse(readFileSync(file, 'utf8')) as { publicKey?: string; privateKey?: string };
      if (saved.publicKey && saved.privateKey) return { publicKey: saved.publicKey, privateKey: saved.privateKey };
    } catch {
      /* fall through and make new keys */
    }
  }
  const keys = webpush.generateVAPIDKeys();
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(file, JSON.stringify(keys), { mode: 0o600 });
  try {
    chmodSync(file, 0o600);
  } catch {
    /* not supported on every platform */
  }
  return keys;
}

export function createPushService(dataDir: string, contact: string): PushService {
  const keys = loadVapidKeys(dataDir);
  const subject = /^https:\/\//.test(contact) || /^mailto:/.test(contact) ? contact : `mailto:${contact}`;
  return {
    publicKey: keys.publicKey,
    async send(subscription, payload) {
      try {
        await webpush.sendNotification(
          { endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
          JSON.stringify(payload),
          {
            TTL: 60 * 60 * 24,
            urgency: 'normal',
            timeout: 10_000,
            vapidDetails: { subject, publicKey: keys.publicKey, privateKey: keys.privateKey },
          },
        );
        return 'ok';
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode;
        return status === 404 || status === 410 ? 'gone' : 'error';
      }
    },
  };
}

/** Alert text is kept short so it fits on a lock screen. */
export function shortenForAlert(text: string, max = 140): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
}
