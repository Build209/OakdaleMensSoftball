import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { LeagueRegistry } from './leagues.js';
import { createPlatformApp } from './platform.js';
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
const OAKDALE = '/api';
const OTHER = '/api/l/tuesday-night-slowpitch';

type App = ReturnType<typeof createPlatformApp>;

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'oakdale-commish-'));
  const store = new LeagueStore(dir);
  store.ensureAdmin('admin@oakdale.local', 'Commish', 'oakdale-admin-pass');
  const registry = new LeagueRegistry(dir, store);
  open.push(registry);
  const app = createPlatformApp(registry, {
    sessionSecret: 'test-master-secret',
    allowLeagueSignup: true,
    notifyEmail: '',
    adminEmail: '',
  });
  await request(app).post('/api/leagues').send(league).expect(201);
  return { app, store, registry };
}

async function login(app: App, base: string, email: string, password: string) {
  const agent = request.agent(app);
  const res = await agent.post(`${base}/auth/login`).send({ email, password });
  expect(res.status).toBe(200);
  return agent;
}

async function signUp(app: App, base: string, email: string, name: string, password = 'password-123') {
  const res = await request(app).post(`${base}/auth/register`).send({ email, name, password });
  expect(res.status).toBe(201);
  return res.body as { id: string; role: string; teamId: string | null };
}

const boss = (app: App) => login(app, OTHER, league.adminEmail, league.adminPassword);

// A 1x1 transparent PNG.
const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

describe('Optional league logo', () => {
  it('has no logo until one is set, so the app shows the first letter', async () => {
    const { app } = await setup();
    const list = await request(app).get('/api/leagues').expect(200);
    for (const l of list.body as Array<{ logoUrl: string | null }>) expect(l.logoUrl).toBeNull();
    await request(app).get('/api/leagues/tuesday-night-slowpitch/logo').expect(404);
  });

  it('lets the commissioner set and clear a logo, served as a locked-down picture', async () => {
    const { app } = await setup();
    const commish = await boss(app);
    await commish.put(`${OTHER}/logo`).send({ logo: PNG }).expect(200);

    const list = await request(app).get('/api/leagues').expect(200);
    const mine = (list.body as Array<{ slug: string; logoUrl: string | null }>).find(
      (l) => l.slug === 'tuesday-night-slowpitch',
    )!;
    expect(mine.logoUrl).toMatch(/^\/api\/leagues\/tuesday-night-slowpitch\/logo\?v=/);
    // Other leagues are untouched.
    const oak = (list.body as Array<{ slug: string; logoUrl: string | null }>).find((l) => l.slug === 'oakdale')!;
    expect(oak.logoUrl).toBeNull();

    const img = await request(app).get(mine.logoUrl!).expect(200);
    expect(img.headers['content-type']).toMatch(/image\/png/);
    expect(img.headers['x-content-type-options']).toBe('nosniff');
    expect(img.headers['content-security-policy']).toContain("default-src 'none'");
    expect(img.body.length).toBeGreaterThan(20);

    await commish.put(`${OTHER}/logo`).send({ logo: null }).expect(200);
    await request(app).get('/api/leagues/tuesday-night-slowpitch/logo').expect(404);
  });

  it('refuses anyone but the league commissioner', async () => {
    const { app } = await setup();
    await request(app).put(`${OTHER}/logo`).send({ logo: PNG }).expect(401);
    await signUp(app, OTHER, 'pat@example.com', 'Pat');
    const pat = await login(app, OTHER, 'pat@example.com', 'password-123');
    await pat.put(`${OTHER}/logo`).send({ logo: PNG }).expect(403);
    // Another league's commissioner cannot reach this league's logo, even with a forged cookie.
    const oakdaleAdmin = await login(app, OAKDALE, 'admin@oakdale.local', 'oakdale-admin-pass');
    await oakdaleAdmin.put(`${OTHER}/logo`).send({ logo: PNG }).expect(401);
    await request(app)
      .put(`${OTHER}/logo`)
      .set('Cookie', 'oakdale_session_tuesday-night-slowpitch=forged')
      .send({ logo: PNG })
      .expect(401);
    await request(app).get('/api/leagues/tuesday-night-slowpitch/logo').expect(404);
  });

  it('lets the Oakdale admin set only Oakdale\'s logo', async () => {
    const { app } = await setup();
    const oakdaleAdmin = await login(app, OAKDALE, 'admin@oakdale.local', 'oakdale-admin-pass');
    await oakdaleAdmin.put(`${OAKDALE}/logo`).send({ logo: PNG }).expect(200);
    await request(app).get('/api/leagues/oakdale/logo').expect(200);
    await request(app).get('/api/leagues/tuesday-night-slowpitch/logo').expect(404);
  });

  it('rejects anything that is not a small PNG, JPEG, WebP or GIF picture', async () => {
    const { app } = await setup();
    const commish = await boss(app);
    for (const bad of [
      'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciPjwvc3ZnPg==',
      'data:text/html;base64,PGgxPmhpPC9oMT4=',
      'https://example.com/logo.png',
      'data:image/png;base64,@@@not-base64@@@',
      `data:image/png;base64,${'A'.repeat(310_000)}`,
      12345,
    ]) {
      const res = await commish.put(`${OTHER}/logo`).send({ logo: bad });
      expect(res.status).toBe(400);
    }
    await request(app).get('/api/leagues/tuesday-night-slowpitch/logo').expect(404);
  });
});
