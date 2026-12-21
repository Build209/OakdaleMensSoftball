import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { LeagueRegistry } from './leagues.js';
import { createPlatformApp } from './platform.js';
import { isAllowedPushEndpoint, loadVapidKeys, parseSubscription, shortenForAlert } from './push.js';
import type { PushPayload, PushResult, PushService, PushSubscriptionInput } from './push.js';
import { LeagueStore } from './store.js';

const open: LeagueRegistry[] = [];
afterEach(() => {
  while (open.length) {
    try {
      open.pop()!.close();
    } catch {
      /* already closed */
    }
  }
});

const league = {
  name: 'Tuesday Night Slowpitch',
  adminEmail: 'boss@example.com',
  adminName: 'The Boss',
  adminPassword: 'boss-password-1',
  city: 'Modesto',
  fieldAddress: '100 Park Rd',
  state: 'CA',
};
const OTHER = '/api/l/tuesday-night-slowpitch';
type App = ReturnType<typeof createPlatformApp>;

function fakePush(result: PushResult = 'ok') {
  const sent: { to: PushSubscriptionInput; payload: PushPayload }[] = [];
  const service: PushService = {
    publicKey: 'test-public-key',
    async send(to, payload) {
      sent.push({ to, payload });
      return result;
    },
  };
  return { sent, service };
}

async function setup(push?: PushService) {
  const dir = mkdtempSync(join(tmpdir(), 'oakdale-push-'));
  const store = new LeagueStore(dir);
  store.ensureAdmin('admin@oakdale.local', 'Commish', 'oakdale-admin-pass');
  const registry = new LeagueRegistry(dir, store);
  open.push(registry);
  const app = createPlatformApp(registry, {
    sessionSecret: 'test-master-secret',
    allowLeagueSignup: true,
    notifyEmail: '',
    adminEmail: '',
    pushService: push,
  });
  await request(app).post('/api/leagues').send(league).expect(201);
  return { app, registry };
}

async function login(app: App, email: string, password: string) {
  const agent = request.agent(app);
  expect((await agent.post(`${OTHER}/auth/login`).send({ email, password })).status).toBe(200);
  return agent;
}

async function signUp(app: App, email: string, name: string) {
  const res = await request(app).post(`${OTHER}/auth/register`).send({ email, name, password: 'password-123' });
  expect(res.status).toBe(201);
  return res.body as { id: string };
}

let counter = 0;
const device = (host = 'fcm.googleapis.com') => {
  counter += 1;
  return {
    endpoint: `https://${host}/fcm/send/device-${counter}`,
    keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) },
  };
};

const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

describe('push addresses', () => {
  it('only accepts the browser makers\' own push services', () => {
    expect(isAllowedPushEndpoint('https://fcm.googleapis.com/fcm/send/abc')).toBe(true);
    expect(isAllowedPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/abc')).toBe(true);
    expect(isAllowedPushEndpoint('https://web.push.apple.com/abc')).toBe(true);
    expect(isAllowedPushEndpoint('https://wns2-par02p.notify.windows.com/?token=abc')).toBe(true);
    expect(isAllowedPushEndpoint('http://fcm.googleapis.com/fcm/send/abc')).toBe(false);
    expect(isAllowedPushEndpoint('https://evil.example/fcm.googleapis.com')).toBe(false);
    expect(isAllowedPushEndpoint('https://fcm.googleapis.com.evil.example/x')).toBe(false);
    expect(isAllowedPushEndpoint('https://notfcm.googleapis.com.evil.example/x')).toBe(false);
    expect(isAllowedPushEndpoint('https://169.254.169.254/latest')).toBe(false);
    expect(isAllowedPushEndpoint('https://user:pw@fcm.googleapis.com/x')).toBe(false);
    expect(isAllowedPushEndpoint('https://fcm.googleapis.com:8443/x')).toBe(false);
    expect(isAllowedPushEndpoint(42)).toBe(false);
    expect(isAllowedPushEndpoint(`https://fcm.googleapis.com/${'a'.repeat(700)}`)).toBe(false);
  });

  it('rejects malformed device keys', () => {
    expect(parseSubscription(device())).not.toBeNull();
    expect(parseSubscription({ ...device(), keys: { p256dh: 'short', auth: 'a'.repeat(22) } })).toBeNull();
    expect(parseSubscription({ ...device(), keys: { p256dh: 'B'.repeat(87), auth: '<script>' } })).toBeNull();
    expect(parseSubscription(null)).toBeNull();
    expect(parseSubscription({ endpoint: device().endpoint })).toBeNull();
  });

  it('shortens long alert text to one line', () => {
    expect(shortenForAlert('a\n\n  b')).toBe('a b');
    const long = shortenForAlert('word '.repeat(100));
    expect(long.length).toBeLessThanOrEqual(140);
    expect(long.endsWith('…')).toBe(true);
  });
});

describe('push keys', () => {
  it('makes keys once, keeps them private and reuses them', () => {
    const dir = mkdtempSync(join(tmpdir(), 'oakdale-vapid-'));
    const first = loadVapidKeys(dir);
    expect(first.publicKey.length).toBeGreaterThan(40);
    expect(first.privateKey).not.toBe(first.publicKey);
    expect(loadVapidKeys(dir)).toEqual(first);
    expect(JSON.parse(readFileSync(join(dir, 'vapid.json'), 'utf8'))).toEqual(first);
    if (process.platform !== 'win32') expect(statSync(join(dir, 'vapid.json')).mode & 0o077).toBe(0);
  });
});

describe('alerts', () => {
  async function ready(push: PushService) {
    const { app } = await setup(push);
    const commish = await login(app, league.adminEmail, league.adminPassword);
    const a = (await commish.post(`${OTHER}/team-signups`).send({ teamName: 'Alpha', managerName: 'Al', managerEmail: 'al@example.com' })).body.team.id;
    await commish.post(`${OTHER}/team-signups`).send({ teamName: 'Bravo', managerName: 'Bo', managerEmail: 'bo@example.com' }).expect(201);
    await signUp(app, 'al@example.com', 'Al');
    await signUp(app, 'bo@example.com', 'Bo');
    const al = await login(app, 'al@example.com', 'password-123');
    const bo = await login(app, 'bo@example.com', 'password-123');
    const patUser = await signUp(app, 'pat@example.com', 'Pat');
    await commish.post(`${OTHER}/users/${patUser.id}/team`).send({ teamId: a }).expect(200);
    const pat = await login(app, 'pat@example.com', 'password-123');
    const fa = await (async () => {
      await signUp(app, 'fa@example.com', 'Free Agent');
      return login(app, 'fa@example.com', 'password-123');
    })();
    const devices: Record<string, ReturnType<typeof device>> = {};
    for (const [name, agent] of Object.entries({ commish, al, bo, pat, fa })) {
      devices[name] = device();
      await agent.post(`${OTHER}/push/subscribe`).send(devices[name]).expect(201);
    }
    return { app, commish, al, bo, pat, fa, devices };
  }

  it('needs sign-in and hands out only the public key', async () => {
    const { service } = fakePush();
    const { app } = await setup(service);
    expect((await request(app).get(`${OTHER}/push/config`)).status).toBe(401);
    expect((await request(app).post(`${OTHER}/push/subscribe`).send(device())).status).toBe(401);
    const commish = await login(app, league.adminEmail, league.adminPassword);
    expect((await commish.get(`${OTHER}/push/config`)).body).toEqual({ publicKey: 'test-public-key', subscribed: false });
    const d = device();
    await commish.post(`${OTHER}/push/subscribe`).send(d).expect(201);
    const q = encodeURIComponent(d.endpoint);
    expect((await commish.get(`${OTHER}/push/config?endpoint=${q}`)).body.subscribed).toBe(true);
    await signUp(app, 'other@example.com', 'Other');
    const other = await login(app, 'other@example.com', 'password-123');
    expect((await other.get(`${OTHER}/push/config?endpoint=${q}`)).body.subscribed).toBe(false);
  });

  it('says alerts are off when the server has no push keys', async () => {
    const { app } = await setup(undefined);
    const commish = await login(app, league.adminEmail, league.adminPassword);
    expect((await commish.get(`${OTHER}/push/config`)).body).toEqual({ publicKey: null, subscribed: false });
    expect((await commish.post(`${OTHER}/push/subscribe`).send(device())).status).toBe(503);
  });

  it('refuses bad devices and addresses', async () => {
    const { service } = fakePush();
    const { app } = await setup(service);
    const commish = await login(app, league.adminEmail, league.adminPassword);
    expect((await commish.post(`${OTHER}/push/subscribe`).send(device('evil.example'))).status).toBe(400);
    expect((await commish.post(`${OTHER}/push/subscribe`).send({})).status).toBe(400);
    expect((await commish.post(`${OTHER}/push/unsubscribe`).send({})).status).toBe(400);
  });

  it('keeps only a person\'s five newest devices', async () => {
    const { service, sent } = fakePush();
    const { app } = await setup(service);
    const commish = await login(app, league.adminEmail, league.adminPassword);
    await signUp(app, 'p@example.com', 'P');
    const reader = await login(app, 'p@example.com', 'password-123');
    const devices = Array.from({ length: 7 }, () => device());
    for (const d of devices) await reader.post(`${OTHER}/push/subscribe`).send(d).expect(201);
    await commish.post(`${OTHER}/notices`).send({ scope: 'league', text: 'hello' }).expect(201);
    await flush();
    expect(sent.map((s) => s.to.endpoint).sort()).toEqual(devices.slice(2).map((d) => d.endpoint).sort());
  });

  it('moves a device to whoever signs in on it last', async () => {
    const { service, sent } = fakePush();
    const { app } = await setup(service);
    const commish = await login(app, league.adminEmail, league.adminPassword);
    await signUp(app, 'one@example.com', 'One');
    await signUp(app, 'two@example.com', 'Two');
    const one = await login(app, 'one@example.com', 'password-123');
    const two = await login(app, 'two@example.com', 'password-123');
    const shared = device();
    await one.post(`${OTHER}/push/subscribe`).send(shared).expect(201);
    await two.post(`${OTHER}/push/subscribe`).send(shared).expect(201);
    await commish.post(`${OTHER}/notices`).send({ scope: 'league', text: 'hi' }).expect(201);
    await flush();
    expect(sent.length).toBe(1);
    await two.put(`${OTHER}/notices/preferences`).send({ muted: true }).expect(200);
    sent.length = 0;
    await commish.post(`${OTHER}/notices`).send({ scope: 'league', text: 'again' }).expect(201);
    await flush();
    expect(sent.length).toBe(0);
  });

  it('alerts the whole league for a league message, but not the sender or anyone who muted', async () => {
    const { service, sent } = fakePush();
    const { commish, pat, devices } = await ready(service);
    await pat.put(`${OTHER}/notices/preferences`).send({ muted: true }).expect(200);
    await commish.post(`${OTHER}/notices`).send({ scope: 'league', text: 'Rainout Tuesday' }).expect(201);
    await flush();
    const got = sent.map((s) => s.to.endpoint).sort();
    expect(got).toEqual([devices.al.endpoint, devices.bo.endpoint, devices.fa.endpoint].sort());
    expect(sent[0].payload.title).toBe('Tuesday Night Slowpitch');
    expect(sent[0].payload.body).toBe('The Boss: Rainout Tuesday');
    expect(sent[0].payload.url).toBe('/l/tuesday-night-slowpitch/');
  });

  it('alerts only the team for a team message', async () => {
    const { service, sent } = fakePush();
    const { al, devices } = await ready(service);
    await al.post(`${OTHER}/notices`).send({ scope: 'team', text: 'White jerseys' }).expect(201);
    await flush();
    expect(sent.map((s) => s.to.endpoint)).toEqual([devices.pat.endpoint]);
    expect(sent[0].payload.body).toBe('Al: White jerseys');
  });

  it('stops alerting a device after it is removed, and only the owner can remove it', async () => {
    const { service, sent } = fakePush();
    const { commish, bo, pat, devices } = await ready(service);
    // Someone else cannot remove Pat's device.
    await bo.post(`${OTHER}/push/unsubscribe`).send({ endpoint: devices.pat.endpoint }).expect(200);
    await commish.post(`${OTHER}/notices`).send({ scope: 'league', text: 'one' }).expect(201);
    await flush();
    expect(sent.map((s) => s.to.endpoint)).toContain(devices.pat.endpoint);
    sent.length = 0;
    await pat.post(`${OTHER}/push/unsubscribe`).send({ endpoint: devices.pat.endpoint }).expect(200);
    await commish.post(`${OTHER}/notices`).send({ scope: 'league', text: 'two' }).expect(201);
    await flush();
    expect(sent.map((s) => s.to.endpoint)).not.toContain(devices.pat.endpoint);
  });

  it('forgets devices the browser says are gone', async () => {
    const { service, sent } = fakePush('gone');
    const { commish } = await ready(service);
    await commish.post(`${OTHER}/notices`).send({ scope: 'league', text: 'first' }).expect(201);
    await flush();
    expect(sent.length).toBeGreaterThan(0);
    sent.length = 0;
    await commish.post(`${OTHER}/notices`).send({ scope: 'league', text: 'second' }).expect(201);
    await flush();
    expect(sent.length).toBe(0);
  });

  it('still posts the message when sending alerts fails', async () => {
    const broken: PushService = {
      publicKey: 'k',
      async send() {
        throw new Error('network down');
      },
    };
    const { commish, pat } = await ready(broken);
    expect((await commish.post(`${OTHER}/notices`).send({ scope: 'league', text: 'Still posts' }).expect(201)).body.text).toBe('Still posts');
    await flush();
    expect((await pat.get(`${OTHER}/notices`)).body.notices.map((n: { text: string }) => n.text)).toContain('Still posts');
  });

  it('keeps one league\'s devices out of another league\'s alerts', async () => {
    const { service, sent } = fakePush();
    const { app } = await setup(service);
    const commish = await login(app, league.adminEmail, league.adminPassword);
    const d = device();
    await commish.post(`${OTHER}/push/subscribe`).send(d).expect(201);
    // Oakdale's own commissioner messages Oakdale: nothing from the other league's table is used.
    const oak = request.agent(app);
    await oak.post('/api/auth/login').send({ email: 'admin@oakdale.local', password: 'oakdale-admin-pass' }).expect(200);
    await oak.post('/api/notices').send({ scope: 'league', text: 'Oakdale only' }).expect(201);
    await flush();
    expect(sent.length).toBe(0);
  });
});
