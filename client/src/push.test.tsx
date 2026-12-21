import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as pushModule from './push';
import { enablePush, forgetThisDevice, getPushStatus, pushSupport } from './push';
import { PhoneAlerts } from './CommissionerTools';

type Json = Record<string, unknown>;
const calls: { url: string; method: string; body: Json | null }[] = [];
let config = { publicKey: 'BPubKey_abc-123', subscribed: false };

beforeEach(() => {
  calls.length = 0;
  config = { publicKey: 'BPubKey_abc-123', subscribed: false };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? (JSON.parse(String(init.body)) as Json) : null });
      if (url.includes('/api/push/config')) return new Response(JSON.stringify(config), { status: 200 });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function setUserAgent(ua: string) {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(ua);
}

/** A browser that can show alerts, with one subscription slot. */
function fakeBrowser(opts: { permission?: NotificationPermission; subscribed?: boolean } = {}) {
  let current: { endpoint: string; toJSON: () => unknown; unsubscribe: () => Promise<boolean> } | null = opts.subscribed
    ? makeSub()
    : null;
  function makeSub() {
    return {
      endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
      toJSON: () => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'P'.repeat(87), auth: 'A'.repeat(22) } }),
      unsubscribe: async () => {
        current = null;
        return true;
      },
    };
  }
  const subscribe = vi.fn(async () => {
    current = makeSub();
    return current;
  });
  const reg = { pushManager: { getSubscription: async () => current, subscribe } };
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { ready: Promise.resolve(reg), getRegistration: async () => reg },
  });
  vi.stubGlobal('PushManager', class {});
  const notification = {
    permission: (opts.permission ?? 'default') as NotificationPermission,
    requestPermission: vi.fn(async () => {
      notification.permission = 'granted';
      return 'granted' as NotificationPermission;
    }),
  };
  const request = notification.requestPermission;
  vi.stubGlobal('Notification', notification);
  return { subscribe, request, current: () => current };
}

describe('push support', () => {
  afterEach(() => {
    // jsdom has no service worker; remove whatever a test added.
    delete (navigator as unknown as { serviceWorker?: unknown }).serviceWorker;
  });

  it('is unsupported where the browser has no alerts', () => {
    expect(pushSupport()).toBe('unsupported');
  });

  it('asks iPhone users to add the app to the Home Screen first', () => {
    setUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1');
    expect(pushSupport()).toBe('needs-install');
  });

  it('is ready when the browser has service workers, push and notifications', () => {
    fakeBrowser();
    expect(pushSupport()).toBe('ready');
  });
});

describe('turning alerts on and off', () => {
  afterEach(() => {
    delete (navigator as unknown as { serviceWorker?: unknown }).serviceWorker;
  });

  it('asks permission, subscribes with the server key and registers the device', async () => {
    const b = fakeBrowser();
    await enablePush();
    expect(b.request).toHaveBeenCalled();
    expect(b.subscribe).toHaveBeenCalledWith(expect.objectContaining({ userVisibleOnly: true }));
    const post = calls.find((c) => c.url.endsWith('/api/push/subscribe'))!;
    expect(post.method).toBe('POST');
    expect(post.body).toEqual({
      endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
      keys: { p256dh: 'P'.repeat(87), auth: 'A'.repeat(22) },
    });
  });

  it('does not subscribe when permission is refused', async () => {
    const b = fakeBrowser();
    b.request.mockResolvedValue('denied' as never);
    await expect(enablePush()).rejects.toThrow(/blocked/i);
    expect(b.subscribe).not.toHaveBeenCalled();
    expect(calls.some((c) => c.url.endsWith('/api/push/subscribe'))).toBe(false);
  });

  it('says so when the server has no alert keys', async () => {
    fakeBrowser();
    config = { publicKey: null as unknown as string, subscribed: false };
    await expect(enablePush()).rejects.toThrow(/not available/i);
  });

  it('reports whether this device is on, and tells the server when it is turned off', async () => {
    fakeBrowser({ permission: 'granted', subscribed: true });
    config = { publicKey: 'BPubKey_abc-123', subscribed: true };
    expect((await getPushStatus()).on).toBe(true);
    await forgetThisDevice();
    const del = calls.find((c) => c.url.endsWith('/api/push/unsubscribe'))!;
    expect(del.body).toEqual({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc' });
  });

  it('forgetting a device does nothing when there is none', async () => {
    fakeBrowser({ subscribed: false });
    await forgetThisDevice();
    expect(calls.length).toBe(0);
  });
});

describe('PhoneAlerts button', () => {
  afterEach(() => {
    delete (navigator as unknown as { serviceWorker?: unknown }).serviceWorker;
  });

  it('shows nothing in a browser without alerts', async () => {
    const { container } = render(<PhoneAlerts />);
    await new Promise((r) => setTimeout(r, 20));
    expect(container.textContent).toBe('');
  });

  it('shows the Home Screen hint on an iPhone that has not installed the app', async () => {
    setUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1');
    render(<PhoneAlerts />);
    expect(await screen.findByText(/add this app to your Home Screen/i)).toBeInTheDocument();
  });

  it('turns alerts on and then offers to turn them off', async () => {
    fakeBrowser();
    render(<PhoneAlerts />);
    const on = await screen.findByRole('button', { name: 'Turn on phone alerts' });
    config = { publicKey: 'BPubKey_abc-123', subscribed: true };
    fireEvent.click(on);
    expect(await screen.findByRole('button', { name: 'Turn off phone alerts on this device' })).toBeInTheDocument();
    expect(calls.some((c) => c.url.endsWith('/api/push/subscribe'))).toBe(true);
  });

  it('explains how to unblock alerts when the browser has them blocked', async () => {
    fakeBrowser({ permission: 'denied' });
    render(<PhoneAlerts />);
    expect(await screen.findByText(/Alerts are blocked for this site/)).toBeInTheDocument();
  });

  it('is hidden when the server has no alert keys', async () => {
    fakeBrowser();
    config = { publicKey: null as unknown as string, subscribed: false };
    const { container } = render(<PhoneAlerts />);
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 20));
    expect(container.textContent).toBe('');
  });
});

describe('module surface', () => {
  it('exports the helpers the app uses', () => {
    expect(Object.keys(pushModule).sort()).toEqual(['enablePush', 'forgetThisDevice', 'getPushStatus', 'pushSupport']);
  });
});
