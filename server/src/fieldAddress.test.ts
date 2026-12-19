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
    expect('fieldAddress' in ok.body).toBe(false);
    const stored = await login(app, '/api/l/another-league', 'other@example.com', league.adminPassword);
    expect((await stored.get('/api/l/another-league/field-address')).body.fieldAddress).toBe('1200 Beard Brook Park Rd, Modesto, CA');
  });

  it('is never in the public league list or league page', async () => {
    const { app } = await setup();
    const list = await request(app).get('/api/leagues').expect(200);
    expect(JSON.stringify(list.body)).not.toContain('100 Park Rd');
    for (const l of list.body as Array<Record<string, unknown>>) expect('fieldAddress' in l).toBe(false);
    const one = await request(app).get('/api/leagues/tuesday-night-slowpitch').expect(200);
    expect('fieldAddress' in one.body).toBe(false);
  });

  it('is shared only with the commissioner and people placed on a team in that league', async () => {
    const { app } = await setup();
    const commish = await boss(app);
    const address = () => `${OTHER}/field-address`;

    // Visitors and signed-in people who are not on a team cannot read it.
    await request(app).get(address()).expect(401);
    const pat = await signUp(app, OTHER, 'pat@example.com', 'Pat');
    const patAgent = await login(app, OTHER, 'pat@example.com', 'password-123');
    const freeAgent = await patAgent.get(address());
    expect(freeAgent.status).toBe(403);
    expect(JSON.stringify(freeAgent.body)).not.toContain('100 Park Rd');

    // Once a team is set up and the player is placed on it, they can.
    const team = await commish
      .post(`${OTHER}/team-signups`)
      .send({ teamName: 'Blue Jays', managerName: 'Mo Manager', managerEmail: 'mo@example.com' });
    await commish.post(`${OTHER}/users/${pat.id}/team`).send({ teamId: team.body.team.id }).expect(200);
    expect((await patAgent.get(address()).expect(200)).body).toEqual({ fieldAddress: '100 Park Rd' });

    // A manager approved by the commissioner can read it; the commissioner always can.
    await signUp(app, OTHER, 'mo@example.com', 'Mo Manager');
    const mo = await login(app, OTHER, 'mo@example.com', 'password-123');
    expect((await mo.get(address()).expect(200)).body.fieldAddress).toBe('100 Park Rd');
    expect((await commish.get(address()).expect(200)).body.fieldAddress).toBe('100 Park Rd');
  });

  it('is not readable with another league\'s login', async () => {
    const { app } = await setup();
    const oakdaleAdmin = await login(app, OAKDALE, 'admin@oakdale.local', 'oakdale-admin-pass');
    await oakdaleAdmin.get(`${OTHER}/field-address`).expect(401);
    await request(app)
      .get(`${OTHER}/field-address`)
      .set('Cookie', 'oakdale_session_tuesday-night-slowpitch=forged')
      .expect(401);
  });

  it('lets the commissioner change it but never empty it', async () => {
    const { app } = await setup();
    const commish = await boss(app);
    await commish.put(`${OTHER}/field-address`).send({ fieldAddress: '55 Diamond Way, Modesto, CA' }).expect(200);
    expect((await commish.get(`${OTHER}/field-address`).expect(200)).body.fieldAddress).toBe('55 Diamond Way, Modesto, CA');
    for (const bad of ['', '  ', 'abc', null]) {
      await commish.put(`${OTHER}/field-address`).send({ fieldAddress: bad }).expect(400);
    }
    expect((await commish.get(`${OTHER}/field-address`)).body.fieldAddress).toBe('55 Diamond Way, Modesto, CA');
  });

  it('refuses everyone except that league\'s commissioner', async () => {
    const { app } = await setup();
    const commish = await boss(app);
    await request(app).put(`${OTHER}/field-address`).send({ fieldAddress: '1 Hacker St, Nowhere' }).expect(401);
    await signUp(app, OTHER, 'pat@example.com', 'Pat');
    const pat = await login(app, OTHER, 'pat@example.com', 'password-123');
    await pat.put(`${OTHER}/field-address`).send({ fieldAddress: '1 Hacker St, Nowhere' }).expect(403);
    const oakdaleAdmin = await login(app, OAKDALE, 'admin@oakdale.local', 'oakdale-admin-pass');
    await oakdaleAdmin.put(`${OTHER}/field-address`).send({ fieldAddress: '1 Hacker St, Nowhere' }).expect(401);
    expect((await commish.get(`${OTHER}/field-address`)).body.fieldAddress).toBe('100 Park Rd');
  });

  it('lets the Oakdale admin fill in Oakdale\'s address without touching other leagues', async () => {
    const { app } = await setup();
    const oakdaleAdmin = await login(app, OAKDALE, 'admin@oakdale.local', 'oakdale-admin-pass');
    await oakdaleAdmin.put(`${OAKDALE}/field-address`).send({ fieldAddress: 'Beard Brook Park, Oakdale, CA' }).expect(200);
    expect((await oakdaleAdmin.get(`${OAKDALE}/field-address`)).body.fieldAddress).toBe('Beard Brook Park, Oakdale, CA');
    expect((await (await boss(app)).get(`${OTHER}/field-address`)).body.fieldAddress).toBe('100 Park Rd');
  });
});
