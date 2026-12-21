// web-push 4 ships plain ESM without types; this covers the small part we use.
declare module 'web-push' {
  export interface PushSubscriptionJson {
    endpoint: string;
    keys: { p256dh: string; auth: string };
  }
  export interface SendOptions {
    TTL?: number;
    urgency?: 'very-low' | 'low' | 'normal' | 'high';
    timeout?: number;
    vapidDetails?: { subject: string; publicKey: string; privateKey: string };
  }
  export class WebPushError extends Error {
    statusCode: number;
  }
  export function generateVAPIDKeys(): { publicKey: string; privateKey: string };
  export function sendNotification(
    subscription: PushSubscriptionJson,
    payload?: string,
    options?: SendOptions,
  ): Promise<unknown>;
}
