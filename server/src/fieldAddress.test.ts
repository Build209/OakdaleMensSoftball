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

describe('Field address (required, kept by the commissioner)', () => {
  it('is required when a league is created', async () => {
    const { app } = await setup();
    for (const bad of [undefined, '', '   ', 'abc', 'x'.repeat(161), 42]) {
      const res = await request(app)
        .post('/api/leagues')
        .send({ ...league, name: 'Another League', fieldAddress: bad });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/address of the field/i);
    }
    const ok = await request(app)
      .post('/api/leagues')
      .send({ ...league, name: 'Another League', adminEmail: 'other@example.com', fieldAddress: '  1200  Beard   Brook Park Rd, Modesto, CA ' })
      .expect(201);
    expect(ok.body.fieldAddress).toBe('1200 Beard Brook Park Rd, Modesto, CA');
  });

  it('is public on the league, and an older league starts without one', async () => {
    const { app } = await setup();
    const list = (await request(app).get('/api/leagues').expect(200)).body as Array<{ slug: string; fieldAddress: string | null }>;
    expect(list.find((l) => l.slug === 'tuesday-night-slowpitch')!.fieldAddress).toBe('100 Park Rd');
    expect(list.find((l) => l.slug === 'oakdale')!.fieldAddress).toBeNull();
  });

  it('lets the commissioner change it but never empty it', async () => {
    const { app } = await setup();
    const commish = await boss(app);
    await commish.put(`${OTHER}/field-address`).send({ fieldAddress: '55 Diamond Way, Modesto, CA' }).expect(200);
    const one = await request(app).get('/api/leagues/tuesday-night-slowpitch').expect(200);
    expect(one.body.fieldAddress).toBe('55 Diamond Way, Modesto, CA');
    for (const bad of ['', '  ', 'abc', null]) {
      await commish.put(`${OTHER}/field-address`).send({ fieldAddress: bad }).expect(400);
    }
    expect((await request(app).get('/api/leagues/tuesday-night-slowpitch')).body.fieldAddress).toBe('55 Diamond Way, Modesto, CA');
  });

  it('refuses everyone except that league\'s commissioner', async () => {
    const { app } = await setup();
    await request(app).put(`${OTHER}/field-address`).send({ fieldAddress: '1 Hacker St, Nowhere' }).expect(401);
    await signUp(app, OTHER, 'pat@example.com', 'Pat');
    const pat = await login(app, OTHER, 'pat@example.com', 'password-123');
    await pat.put(`${OTHER}/field-address`).send({ fieldAddress: '1 Hacker St, Nowhere' }).expect(403);
    const oakdaleAdmin = await login(app, OAKDALE, 'admin@oakdale.local', 'oakdale-admin-pass');
    await oakdaleAdmin.put(`${OTHER}/field-address`).send({ fieldAddress: '1 Hacker St, Nowhere' }).expect(401);
    expect((await request(app).get('/api/leagues/tuesday-night-slowpitch')).body.fieldAddress).toBe('100 Park Rd');
  });

  it('lets the Oakdale admin fill in Oakdale\'s address without touching other leagues', async () => {
    const { app } = await setup();
    const oakdaleAdmin = await login(app, OAKDALE, 'admin@oakdale.local', 'oakdale-admin-pass');
    await oakdaleAdmin.put(`${OAKDALE}/field-address`).send({ fieldAddress: 'Beard Brook Park, Oakdale, CA' }).expect(200);
    expect((await request(app).get('/api/leagues/oakdale')).body.fieldAddress).toBe('Beard Brook Park, Oakdale, CA');
    expect((await request(app).get('/api/leagues/tuesday-night-slowpitch')).body.fieldAddress).toBe('100 Park Rd');
  });
});
