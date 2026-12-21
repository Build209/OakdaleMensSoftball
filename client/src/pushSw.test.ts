import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

type Listener = (event: Record<string, unknown>) => void;

/** Runs the real alert handler file against a stand-in for the service worker. */
function loadWorker(fetchImpl: (url: string, init: RequestInit) => Promise<{ ok: boolean }>) {
  const listeners: Record<string, Listener> = {};
  const shown: { title: string; options: Record<string, unknown> }[] = [];
  const opened: string[] = [];
  const self = {
    location: { origin: 'https://app.example' },
    addEventListener: (type: string, fn: Listener) => {
      listeners[type] = fn;
    },
    registration: {
      showNotification: async (title: string, options: Record<string, unknown>) => {
        shown.push({ title, options });
      },
    },
    clients: {
      matchAll: async () => [] as unknown[],
      openWindow: async (url: string) => {
        opened.push(url);
      },
    },
  };
  const source = readFileSync(join(__dirname, '..', 'public', 'push-sw.js'), 'utf8');
  new Function('self', 'fetch', source)(self, fetchImpl);
  const run = async (type: string, event: Record<string, unknown>) => {
    let pending: Promise<unknown> = Promise.resolve();
    listeners[type]({ ...event, waitUntil: (p: Promise<unknown>) => (pending = p) });
    await pending;
  };
  return { run, shown, opened };
}

const push = (data: unknown) => ({ data: { json: () => data } });
const click = (data: Record<string, unknown>, action = '') => ({
  action,
  notification: { close: vi.fn(), tag: 'checkin-40', data },
});

describe('alert handler', () => {
  it('shows a message alert and keeps only same-site links', async () => {
    const w = loadWorker(async () => ({ ok: true }));
    await w.run('push', push({ title: 'Oakdale', body: 'Rainout', url: '//evil.example/', tag: 'notice-1' }));
    expect(w.shown[0].title).toBe('Oakdale');
    expect((w.shown[0].options.data as { url: string }).url).toBe('/');
    expect(w.shown[0].options.actions).toBeUndefined();
  });

  it('shows answer buttons on a check-in alert', async () => {
    const w = loadWorker(async () => ({ ok: true }));
    await w.run(
      'push',
      push({ title: 'Are you in tonight?', body: 'x', url: '/', tag: 'checkin-40', checkin: { week: 40, endpoint: '/api/checkin' } }),
    );
    expect(w.shown[0].options.actions).toEqual([
      { action: 'in', title: "I'm in" },
      { action: 'out', title: "Can't make it" },
    ]);
  });

  it('refuses answer buttons that point anywhere but a check-in address', async () => {
    const w = loadWorker(async () => ({ ok: true }));
    for (const endpoint of ['https://evil.example/api/checkin', '/api/auth/logout', '/api/l/../checkin', '//evil.example/api/checkin']) {
      await w.run('push', push({ title: 't', body: 'b', url: '/', checkin: { week: 1, endpoint } }));
    }
    expect(w.shown.every((s) => s.options.actions === undefined)).toBe(true);
  });

  it('survives a broken push payload', async () => {
    const w = loadWorker(async () => ({ ok: true }));
    await w.run('push', { data: { json: () => { throw new Error('bad'); } } });
    expect(w.shown[0].title).toBe('League message');
  });

  it('posts the answer and confirms when a button is tapped', async () => {
    const fetchSpy = vi.fn(async () => ({ ok: true }));
    const w = loadWorker(fetchSpy);
    await w.run('notificationclick', click({ url: '/', checkin: { week: 40, endpoint: '/api/l/tuesday/checkin' } }, 'in'));
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/l/tuesday/checkin',
      expect.objectContaining({ method: 'POST', credentials: 'same-origin', body: JSON.stringify({ week: 40, status: 'in' }) }),
    );
    expect(w.shown[0].title).toBe('Thanks');
    expect(w.opened).toEqual([]);
  });

  it('opens the app when the answer could not be saved', async () => {
    const w = loadWorker(async () => ({ ok: false }));
    await w.run('notificationclick', click({ url: '/l/tuesday/', checkin: { week: 40, endpoint: '/api/l/tuesday/checkin' } }, 'out'));
    expect(w.shown).toEqual([]);
    expect(w.opened).toEqual(['/l/tuesday/']);
  });

  it('opens the app when the alert itself is tapped', async () => {
    const fetchSpy = vi.fn(async () => ({ ok: true }));
    const w = loadWorker(fetchSpy);
    await w.run('notificationclick', click({ url: '/', checkin: { week: 40, endpoint: '/api/checkin' } }));
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(w.opened).toEqual(['/']);
  });
});
