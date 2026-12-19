import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LeagueRegistry, slugify, validateSlug } from './leagues.js';
import { createPlatformApp } from './platform.js';
import { syncPlayerStatsSheet } from './playerStatsSheetApi.js';
import { LeagueStore } from './store.js';
import type { Mailer, MailMessage } from './mailer.js';

const open: LeagueRegistry[] = [];
afterEach(() => {
  while (open.length) {
    const r = open.pop()!;
    try {
      r.close();
    } catch {
      /* already closed */
    }
  }
});

function setup(opts: { signup?: boolean; maxOpen?: number; dir?: string; mailer?: Mailer } = {}) {
  const dir = opts.dir ?? mkdtempSync(join(tmpdir(), 'oakdale-platform-'));
  const store = new LeagueStore(dir);
  store.ensureAdmin('admin@oakdale.local', 'Commish', 'oakdale-admin-pass');
  const registry = new LeagueRegistry(dir, store, { maxOpen: opts.maxOpen });
  open.push(registry);
  const app = createPlatformApp(registry, {
    sessionSecret: 'test-master-secret',
    allowLeagueSignup: opts.signup ?? true,
    mailer: opts.mailer,
    notifyEmail: 'oakdale-notify@oakdale.example',
    adminEmail: 'oakdale-admin@oakdale.example',
  });
  return { dir, store, registry, app };
}

const newLeague = {
  name: 'Tuesday Night Slowpitch',
  adminEmail: 'boss@example.com',
  adminName: 'The Boss',
  adminPassword: 'boss-password-1',
  city: 'Modesto',
  fieldAddress: '100 Park Rd',
  state: 'CA',
};

describe('slugs', () => {
  it('builds and validates web addresses', () => {
    expect(slugify("  Tuesday Night's Slowpitch! ")).toBe('tuesday-night-s-slowpitch');
    expect(validateSlug('tuesday-night')).toBeNull();
    expect(validateSlug('ab')).not.toBeNull();
    expect(validateSlug('API')).not.toBeNull();
    expect(validateSlug('api')).not.toBeNull();
    expect(validateSlug('-bad')).not.toBeNull();
    expect(validateSlug('a'.repeat(41))).not.toBeNull();
  });
});

describe('Many leagues on one server', () => {
  it('keeps the original league working exactly as before', async () => {
    const { app } = setup();
    const health = await request(app).get('/api/health');
    expect(health.status).toBe(200);
    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: 'admin@oakdale.local', password: 'oakdale-admin-pass' });
    expect(login.status).toBe(200);
    expect(String(login.headers['set-cookie'])).toContain('oakdale_session=');
    const teams = await request(app).get('/api/teams');
    expect(teams.body).toHaveLength(8);
  });

  it('closes league sign-up unless it is turned on', async () => {
    const { app } = setup({ signup: false });
    const res = await request(app).post('/api/leagues').send(newLeague);
    expect(res.status).toBe(403);
  });

  it('creates an empty league with its own commissioner and no Oakdale data', async () => {
    const { app } = setup();
    const created = await request(app).post('/api/leagues').send(newLeague);
    expect(created.status).toBe(201);
    expect(created.body.slug).toBe('tuesday-night-slowpitch');

    const info = await request(app).get('/api/leagues/tuesday-night-slowpitch');
    expect(info.body.name).toBe('Tuesday Night Slowpitch');

    const base = '/api/l/tuesday-night-slowpitch';
    expect((await request(app).get(`${base}/teams`)).body).toEqual([]);
    const landing = await request(app).get(`${base}/landing`);
    expect(landing.body.headline).toBe('Tuesday Night Slowpitch');
    expect(JSON.stringify(landing.body)).not.toMatch(/Oakdale|Kerr Park/);

    const login = await request(app)
      .post(`${base}/auth/login`)
      .send({ email: 'boss@example.com', password: 'boss-password-1' });
    expect(login.status).toBe(200);
    expect(login.body.role).toBe('admin');
    expect(String(login.headers['set-cookie'])).toContain('oakdale_session_tuesday-night-slowpitch=');

    // The Oakdale league still has its own 8 teams and does not know this commissioner.
    expect((await request(app).get('/api/teams')).body).toHaveLength(8);
    const cross = await request(app)
      .post('/api/auth/login')
      .send({ email: 'boss@example.com', password: 'boss-password-1' });
    // The shared login knows the email, so the answer is "join this league", and no session is granted.
    expect(cross.status).toBe(403);
    expect(cross.body.needsJoin).toBe(true);
    expect(String(cross.headers['set-cookie'] ?? '')).not.toContain('oakdale_session');
  });

  it('never lets a login from one league work in another', async () => {
    const { app } = setup();
    await request(app).post('/api/leagues').send(newLeague);
    await request(app)
      .post('/api/leagues')
      .send({ ...newLeague, name: 'Sunday Funday', adminEmail: 'other@example.com' });

    const agent = request.agent(app);
    await agent.post('/api/l/tuesday-night-slowpitch/auth/login').send({
      email: 'boss@example.com',
      password: 'boss-password-1',
    });
    const mine = await agent.get('/api/l/tuesday-night-slowpitch/auth/me');
    expect(mine.body.user?.role).toBe('admin');
    expect((await agent.get('/api/l/sunday-funday/auth/me')).body.user).toBeNull();
    expect((await agent.get('/api/auth/me')).body.user).toBeNull();
  });

  it('signs each league with a different key', async () => {
    const { app } = setup();
    await request(app).post('/api/leagues').send(newLeague);
    await request(app)
      .post('/api/leagues')
      .send({ ...newLeague, name: 'Sunday Funday', adminEmail: 'boss@example.com' });
    const login = await request(app)
      .post('/api/l/tuesday-night-slowpitch/auth/login')
      .send({ email: 'boss@example.com', password: 'boss-password-1' });
    const token = String(login.headers['set-cookie']).match(/oakdale_session_tuesday-night-slowpitch=([^;]+)/)![1];
    const replay = await request(app)
      .get('/api/l/sunday-funday/auth/me')
      .set('Cookie', `oakdale_session_sunday-funday=${token}`);
    expect(replay.body.user).toBeNull();
    const replayDefault = await request(app).get('/api/auth/me').set('Cookie', `oakdale_session=${token}`);
    expect(replayDefault.body.user).toBeNull();
  });

  it('rejects duplicate, reserved and invalid sign-ups', async () => {
    const { app } = setup();
    expect((await request(app).post('/api/leagues').send(newLeague)).status).toBe(201);
    const dup = await request(app).post('/api/leagues').send(newLeague);
    expect(dup.status).toBe(409);
    const reserved = await request(app).post('/api/leagues').send({ ...newLeague, slug: 'admin' });
    expect(reserved.status).toBe(400);
    const oakdale = await request(app).post('/api/leagues').send({ ...newLeague, name: 'Mine', slug: 'oakdale' });
    expect(oakdale.status).toBe(409);
    const badEmail = await request(app)
      .post('/api/leagues')
      .send({ ...newLeague, name: 'Another One', adminEmail: 'nope' });
    expect(badEmail.status).toBe(400);
    const shortPw = await request(app)
      .post('/api/leagues')
      .send({ ...newLeague, name: 'Another Two', adminPassword: 'short' });
    expect(shortPw.status).toBe(400);
    // Failed attempts leave nothing behind: the name can still be used.
    const ok = await request(app).post('/api/leagues').send({ ...newLeague, name: 'Another Two' });
    expect(ok.status).toBe(201);
  });

  it('limits how many leagues one connection can create per hour', async () => {
    const { app } = setup();
    for (let i = 0; i < 5; i++) {
      const res = await request(app)
        .post('/api/leagues')
        .send({ ...newLeague, name: `League number ${i}`, adminEmail: `a${i}@example.com` });
      expect(res.status).toBe(201);
    }
    const sixth = await request(app)
      .post('/api/leagues')
      .send({ ...newLeague, name: 'League number 6', adminEmail: 'a6@example.com' });
    expect(sixth.status).toBe(429);
    expect(sixth.headers['retry-after']).toBeTruthy();
  });

  it('answers 404 for a league that does not exist', async () => {
    const { app } = setup();
    expect((await request(app).get('/api/l/nope-league/teams')).status).toBe(404);
    expect((await request(app).get('/api/leagues/nope-league')).status).toBe(404);
  });

  it('keeps a new league blank and unchanged after a restart, even with "beer" in its name', async () => {
    const first = setup();
    await request(first.app)
      .post('/api/leagues')
      .send({ ...newLeague, name: 'Beer Garden Softball', adminEmail: 'beer@example.com' });
    first.registry.close();
    first.store.close();

    const second = setup({ dir: first.dir });
    const base = '/api/l/beer-garden-softball';
    expect((await request(second.app).get(`${base}/teams`)).body).toEqual([]);
    expect((await request(second.app).get(`${base}/landing`)).body.headline).toBe('Beer Garden Softball');
    const login = await request(second.app)
      .post(`${base}/auth/login`)
      .send({ email: 'beer@example.com', password: 'boss-password-1' });
    expect(login.status).toBe(200);
    expect((await request(second.app).get('/api/teams')).body).toHaveLength(8);
  });

  it('closes idle league databases when too many are open and reopens them on demand', async () => {
    const { app, registry } = setup({ maxOpen: 3 });
    for (let i = 0; i < 5; i++) {
      await request(app)
        .post('/api/leagues')
        .send({ ...newLeague, name: `Busy League ${i}`, adminEmail: `b${i}@example.com` });
    }
    expect(registry.openSlugs().length).toBeLessThanOrEqual(3);
    const res = await request(app).post('/api/l/busy-league-0/auth/login').send({
      email: 'b0@example.com',
      password: 'boss-password-1',
    });
    expect(res.status).toBe(200);
    expect(registry.openSlugs()).toContain('oakdale');
  });

  it('reports whether sign-up is open and serves a per-league install manifest', async () => {
    const closed = setup({ signup: false });
    expect((await request(closed.app).get('/api/platform')).body).toMatchObject({ signupOpen: false, owner: false });
    const { app } = setup();
    expect((await request(app).get('/api/platform')).body).toMatchObject({ signupOpen: true, owner: false });
    await request(app).post('/api/leagues').send(newLeague);
    const manifest = await request(app).get('/api/l/tuesday-night-slowpitch/manifest.webmanifest');
    expect(manifest.status).toBe(200);
    expect(manifest.body.name).toBe('Tuesday Night Slowpitch');
    expect(manifest.body.start_url).toBe('/l/tuesday-night-slowpitch/');
    expect(manifest.body.scope).toBe('/l/tuesday-night-slowpitch/');
    expect((await request(app).get('/api/l/nope-league/manifest.webmanifest')).status).toBe(404);
  });

  it('keeps another league\'s emails and schedule defaults free of Oakdale', async () => {
    const sent: MailMessage[] = [];
    const mailer: Mailer = {
      configured: true,
      transport: 'resend',
      from: "Oakdale Men's Softball <noreply@test.dev>",
      async send(m) {
        sent.push(m);
      },
    };
    const { app, registry } = setup({ mailer });
    await request(app).post('/api/leagues').send(newLeague);

    // A player joins the new league: they get a welcome, and only that league's commissioner is told.
    const reg = await request(app)
      .post('/api/l/tuesday-night-slowpitch/auth/register')
      .send({ email: 'pat@example.com', name: 'Pat Lee', password: 'player-pass-123' });
    expect(reg.status).toBe(201);
    expect(sent.map((m) => m.to).sort()).toEqual(['boss@example.com', 'pat@example.com']);
    for (const m of sent) {
      expect(m.fromName).toBe('Tuesday Night Slowpitch');
      expect(m.text + m.html + m.subject).not.toMatch(/Oakdale|Kerr Park/);
    }
    expect(sent.find((m) => m.to === 'pat@example.com')!.text).toContain('/l/tuesday-night-slowpitch');

    // The same signup in Oakdale still behaves as before.
    sent.length = 0;
    await request(app)
      .post('/api/auth/register')
      .send({ email: 'sam@example.com', name: 'Sam Roe', password: 'player-pass-123' });
    const welcome = sent.find((m) => m.to === 'sam@example.com')!;
    expect(welcome.subject).toBe("Welcome to Oakdale Men's Softball");
    expect(welcome.text).toContain('Kerr Park');
    expect(sent.map((m) => m.to)).toContain('oakdale-notify@oakdale.example');

    // A generated schedule in the new league has no Kerr Park.
    const store = registry.getStore('tuesday-night-slowpitch')!;
    store.createTeam('Aces');
    store.createTeam('Bombers');
    const games = store.generateSchedule();
    expect(games.length).toBeGreaterThan(0);
    expect(new Set(games.map((g) => g.location))).toEqual(new Set(['TBD']));
    expect(registry.getStore('oakdale')!.defaultLocation()).toBe('Kerr Park');
  });

  it('never writes another league\'s data to the Oakdale spreadsheet', async () => {
    const prevId = process.env.SPREADSHEET_ID;
    const prevCreds = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
    process.env.SPREADSHEET_ID = 'OAKDALE-SHEET-ID';
    process.env.GOOGLE_SERVICE_ACCOUNT_JSON = JSON.stringify({
      client_email: 'svc@test.iam.gserviceaccount.com',
      private_key: '-----BEGIN PRIVATE KEY-----\nnot-a-real-key\n-----END PRIVATE KEY-----',
    });
    const fetchSpy = vi.fn(async () => {
      throw new Error('network must not be used');
    });
    vi.stubGlobal('fetch', fetchSpy);
    try {
      const { app, registry } = setup();
      await request(app).post('/api/leagues').send(newLeague);
      const store = registry.getStore('tuesday-night-slowpitch')!;
      expect(store.getSheetsSettings().spreadsheetId).toBe('');
      expect(store.setSheetsSettings({ spreadsheetId: '' }).spreadsheetId).toBe('');
      const result = await syncPlayerStatsSheet(store, { dryRun: false });
      expect(result.wrote).toBe(false);
      expect(result.configured).toBe(false);
      expect(JSON.stringify(result)).not.toContain('OAKDALE-SHEET-ID');
      expect(fetchSpy).not.toHaveBeenCalled();
      // The original league still gets the env spreadsheet.
      expect(registry.getStore('oakdale')!.getSheetsSettings().spreadsheetId).toBe('OAKDALE-SHEET-ID');
    } finally {
      vi.unstubAllGlobals();
      if (prevId === undefined) delete process.env.SPREADSHEET_ID;
      else process.env.SPREADSHEET_ID = prevId;
      if (prevCreds === undefined) delete process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
      else process.env.GOOGLE_SERVICE_ACCOUNT_JSON = prevCreds;
    }
  });
});

