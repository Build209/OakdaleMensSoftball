import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { runBackup } from './backup.js';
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

function setup(prepare?: (store: LeagueStore) => void, ownerEmail = '') {
  const dir = mkdtempSync(join(tmpdir(), 'oakdale-shared-'));
  const store = new LeagueStore(dir);
  store.ensureAdmin('admin@oakdale.local', 'Commish', 'oakdale-admin-pass');
  prepare?.(store);
  const registry = new LeagueRegistry(dir, store);
  open.push(registry);
  const app = createPlatformApp(registry, {
    sessionSecret: 'test-master-secret',
    allowLeagueSignup: true,
    notifyEmail: '',
    adminEmail: ownerEmail,
  });
  return { dir, store, registry, app };
}

const league = {
  name: 'Tuesday Night Slowpitch',
  adminEmail: 'boss@example.com',
  adminName: 'The Boss',
  adminPassword: 'boss-password-1',
  city: 'Modesto',
  fieldAddress: '100 Park Rd',
  state: 'CA',
};
const SLUG = 'tuesday-night-slowpitch';
const OAKDALE = '/api';
const OTHER = `/api/l/${SLUG}`;

const post = (app: ReturnType<typeof setup>['app'], path: string, body: object) => request(app).post(path).send(body);

describe('One login across leagues', () => {
  it('lets a player use the same email and password in a second league', async () => {
    const { app } = setup();
    await post(app, '/api/leagues', league).expect(201);

    await post(app, `${OAKDALE}/auth/register`, {
      email: 'pat@example.com',
      name: 'Pat',
      password: 'pat-password-1',
    }).expect(201);

    // Right password, but no account in the other league yet: told how to join, not "invalid".
    const notYet = await post(app, `${OTHER}/auth/login`, {
      email: 'pat@example.com',
      password: 'pat-password-1',
    });
    expect(notYet.status).toBe(403);
    expect(notYet.body.needsJoin).toBe(true);

    const joined = await post(app, `${OTHER}/auth/register`, {
      email: 'pat@example.com',
      name: 'Pat J',
      password: 'pat-password-1',
    });
    expect(joined.status).toBe(201);
    expect(joined.body.role).toBe('player');
    expect(joined.body.name).toBe('Pat J');

    for (const base of [OAKDALE, OTHER]) {
      const login = await post(app, `${base}/auth/login`, {
        email: 'pat@example.com',
        password: 'pat-password-1',
      });
      expect(login.status).toBe(200);
      expect(login.body.role).toBe('player');
    }
  });

  it("keeps each league's roles separate", async () => {
    const { app } = setup();
    await post(app, '/api/leagues', league).expect(201);
    await post(app, `${OAKDALE}/auth/register`, {
      email: 'boss@example.com',
      name: 'The Boss',
      password: league.adminPassword,
    }).expect(201);
    const oakdale = await post(app, `${OAKDALE}/auth/login`, {
      email: 'boss@example.com',
      password: league.adminPassword,
    });
    const other = await post(app, `${OTHER}/auth/login`, {
      email: 'boss@example.com',
      password: league.adminPassword,
    });
    expect(oakdale.body.role).toBe('player');
    expect(other.body.role).toBe('admin');
  });

  it("does not let a stranger join with someone else's email, or sign in as them", async () => {
    const { app } = setup();
    await post(app, '/api/leagues', league).expect(201);

    // The Oakdale admin email already has a login, so registering it elsewhere needs its password.
    const grab = await post(app, `${OTHER}/auth/register`, {
      email: 'admin@oakdale.local',
      name: 'Mallory',
      password: 'mallory-password',
    });
    expect(grab.status).toBe(400);
    const intoOakdale = await post(app, `${OAKDALE}/auth/login`, {
      email: 'admin@oakdale.local',
      password: 'mallory-password',
    });
    expect(intoOakdale.status).toBe(401);
    const intoOther = await post(app, `${OTHER}/auth/login`, {
      email: 'admin@oakdale.local',
      password: 'mallory-password',
    });
    expect(intoOther.status).toBe(401);
    // And nothing was added to the other league.
    const members = await request(app).get(`${OTHER}/auth/me`);
    expect(members.body.user).toBeNull();
  });

  it('closes the same hole for a player made through any route before the shared login', async () => {
    const { app } = setup((store) => {
      store.registerUser({
        email: 'old@example.com',
        name: 'Old Timer',
        password: 'old-password-1',
      });
    });
    await post(app, '/api/leagues', league).expect(201);
    const grab = await post(app, `${OTHER}/auth/register`, {
      email: 'old@example.com',
      name: 'Mallory',
      password: 'mallory-password',
    });
    expect(grab.status).toBe(400);
    await post(app, `${OAKDALE}/auth/login`, {
      email: 'old@example.com',
      password: 'old-password-1',
    }).expect(200);
    const join = await post(app, `${OTHER}/auth/register`, {
      email: 'old@example.com',
      name: 'Old Timer',
      password: 'old-password-1',
    });
    expect(join.status).toBe(201);
  });

  it('links an account created without the shared login the first time it signs in', async () => {
    const { app, store, registry } = setup();
    store.registerUser({
      email: 'late@example.com',
      name: 'Late',
      password: 'late-password-1',
    });
    expect(registry.identities.find('late@example.com')).toBeUndefined();
    await post(app, `${OAKDALE}/auth/login`, {
      email: 'late@example.com',
      password: 'late-password-1',
    }).expect(200);
    expect(registry.identities.find('late@example.com')).toBeDefined();
  });

  it('makes the shared password the one that counts', async () => {
    const { app, store, registry } = setup();
    await post(app, `${OAKDALE}/auth/register`, {
      email: 'pat@example.com',
      name: 'Pat',
      password: 'pat-password-1',
    }).expect(201);
    const hash = store.getPasswordHash('admin@oakdale.local')!;
    registry.identities.setHash('pat@example.com', 'Pat', hash);
    // Pat's login is now the admin's password; the old one no longer works in this league.
    await post(app, `${OAKDALE}/auth/login`, {
      email: 'pat@example.com',
      password: 'pat-password-1',
    }).expect(401);
    await post(app, `${OAKDALE}/auth/login`, {
      email: 'pat@example.com',
      password: 'oakdale-admin-pass',
    }).expect(200);
  });

  it('shares one sign-in lockout across leagues', async () => {
    const { app } = setup();
    await post(app, '/api/leagues', league).expect(201);
    await post(app, `${OAKDALE}/auth/register`, {
      email: 'pat@example.com',
      name: 'Pat',
      password: 'pat-password-1',
    }).expect(201);
    await post(app, `${OTHER}/auth/register`, {
      email: 'pat@example.com',
      name: 'Pat',
      password: 'pat-password-1',
    }).expect(201);
    for (let i = 0; i < 4; i++) {
      await post(app, `${OAKDALE}/auth/login`, {
        email: 'pat@example.com',
        password: 'wrong-guess-1',
      }).expect(401);
      await post(app, `${OTHER}/auth/login`, {
        email: 'pat@example.com',
        password: 'wrong-guess-2',
      }).expect(401);
    }
    // Eight misses in total, spread over two leagues: the right password is now refused too.
    await post(app, `${OAKDALE}/auth/login`, {
      email: 'pat@example.com',
      password: 'pat-password-1',
    }).expect(429);
    await post(app, `${OTHER}/auth/login`, {
      email: 'pat@example.com',
      password: 'pat-password-1',
    }).expect(429);
  });

  it('limits password guessing through the join form too', async () => {
    const { app } = setup();
    await post(app, '/api/leagues', league).expect(201);
    await post(app, `${OAKDALE}/auth/register`, {
      email: 'pat@example.com',
      name: 'Pat',
      password: 'pat-password-1',
    }).expect(201);
    for (let i = 0; i < 8; i++) {
      await post(app, `${OTHER}/auth/register`, {
        email: 'pat@example.com',
        name: 'Pat',
        password: `wrong-guess-${i}`,
      }).expect(400);
    }
    await post(app, `${OTHER}/auth/register`, {
      email: 'pat@example.com',
      name: 'Pat',
      password: 'pat-password-1',
    }).expect(429);
  });

  it('requires the existing password to start a league with an email that already has a login', async () => {
    const { app } = setup();
    await post(app, `${OAKDALE}/auth/register`, {
      email: 'pat@example.com',
      name: 'Pat',
      password: 'pat-password-1',
    }).expect(201);
    const wrong = await post(app, '/api/leagues', {
      ...league,
      adminEmail: 'pat@example.com',
    });
    expect(wrong.status).toBe(403);
    const ok = await post(app, '/api/leagues', {
      ...league,
      adminEmail: 'pat@example.com',
      adminPassword: 'pat-password-1',
    });
    expect(ok.status).toBe(201);
    const login = await post(app, `${OTHER}/auth/login`, {
      email: 'pat@example.com',
      password: 'pat-password-1',
    });
    expect(login.status).toBe(200);
    expect(login.body.role).toBe('admin');
  });

  it('backs up the shared logins with the rest of the data', async () => {
    const { registry } = setup();
    const file = await runBackup(registry.directorySource, {
      dir: join(mkdtempSync(join(tmpdir(), 'oakdale-dirbk-')), 'x'),
      keep: 3,
    });
    const raw = new Database(file, { readonly: true });
    const row = raw.prepare('SELECT email FROM identities WHERE email = ?').get('admin@oakdale.local');
    raw.close();
    expect(row).toBeTruthy();
  });
});

describe('League list and search', () => {
  it('lists leagues A to Z and narrows by name, city, state or description', async () => {
    const { app } = setup();
    await post(app, '/api/leagues', league).expect(201);
    await post(app, '/api/leagues', {
      ...league,
      name: 'Alpha Co-ed League',
      adminEmail: 'alpha@example.com',
      city: 'Reno',
      fieldAddress: '100 Park Rd',
      state: 'Nevada',
      description: 'Sunday co-ed slowpitch',
    }).expect(201);

    const all = (await request(app).get('/api/leagues')).body;
    expect(all.map((l: { name: string }) => l.name)).toEqual([
      'Alpha Co-ed League',
      "Oakdale Men's Softball",
      'Tuesday Night Slowpitch',
    ]);
    expect(all[0]).toEqual({
      slug: 'alpha-co-ed-league',
      name: 'Alpha Co-ed League',
      city: 'Reno',
      fieldAddress: '100 Park Rd',
      state: 'NV',
      description: 'Sunday co-ed slowpitch',
      lat: expect.any(Number), // Reno, NV is on the map
      lng: expect.any(Number),
      logoUrl: null, // no logo uploaded: the app shows the first letter
    });

    const names = async (q: string) =>
      (await request(app).get(`/api/leagues?q=${encodeURIComponent(q)}`)).body.map((l: { name: string }) => l.name);
    expect(await names('tuesday')).toEqual(['Tuesday Night Slowpitch']);
    expect(await names('SLOWPITCH')).toEqual(['Alpha Co-ed League', 'Tuesday Night Slowpitch']);
    expect(await names('modesto')).toEqual(['Tuesday Night Slowpitch']);
    expect(await names('oakdale')).toEqual(["Oakdale Men's Softball"]);
    expect(await names('california')).toEqual(["Oakdale Men's Softball", 'Tuesday Night Slowpitch']);
    expect(await names('CA')).toEqual(["Oakdale Men's Softball", 'Tuesday Night Slowpitch']);
    expect(await names('nv')).toEqual(['Alpha Co-ed League']);
    expect(await names('sunday')).toEqual(['Alpha Co-ed League']);
    // Every word has to match something.
    expect(await names('modesto nevada')).toEqual([]);
    expect(await names('oakdale ca')).toEqual(["Oakdale Men's Softball"]);
    expect(await names('zzzz')).toEqual([]);
    expect(await names('')).toHaveLength(3);
    expect(JSON.stringify(all)).not.toMatch(/@|ownerEmail/);
  });

  it('asks for the city and state when a league is created', async () => {
    const { app } = setup();
    expect((await post(app, '/api/leagues', { ...league, city: '' })).status).toBe(400);
    expect((await post(app, '/api/leagues', { ...league, state: 'Narnia' })).status).toBe(400);
    expect((await post(app, '/api/leagues', { ...league, description: 'x'.repeat(121) })).status).toBe(400);
    const ok = await post(app, '/api/leagues', { ...league, state: 'california' });
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ city: 'Modesto', state: 'CA' });
  });
});

describe('Upgrading an existing league directory', () => {
  it('adds the league details to an older directory and fills in Oakdale', () => {
    const dir = mkdtempSync(join(tmpdir(), 'oakdale-upgrade-'));
    const old = new Database(join(dir, 'leagues.db'));
    old.exec(
      `CREATE TABLE leagues (slug TEXT PRIMARY KEY, name TEXT NOT NULL, ownerEmail TEXT, createdAt TEXT NOT NULL)`,
    );
    old.prepare("INSERT INTO leagues VALUES ('oakdale', 'Oakdale Men''s Softball', NULL, '2026-01-01')").run();
    old.close();
    const registry = new LeagueRegistry(dir, new LeagueStore(dir));
    open.push(registry);
    expect(registry.get('oakdale')).toMatchObject({ city: 'Oakdale', state: 'CA' });
    expect(registry.search('oakdale ca')).toHaveLength(1);
  });
});

describe('Front-page welcome message', () => {
  const OWNER = 'admin@oakdale.local';
  const ownerLogin = async (app: ReturnType<typeof setup>['app']) => {
    const res = await post(app, `${OAKDALE}/auth/login`, { email: OWNER, password: 'oakdale-admin-pass' }).expect(200);
    return res.headers['set-cookie'] as unknown as string[];
  };

  it('shows a standard welcome to everyone and lets only the platform owner change it', async () => {
    const { app } = setup(undefined, OWNER);
    const first = await request(app).get('/api/platform');
    expect(first.body.owner).toBe(false);
    expect(first.body.welcome).toMatch(/Welcome to Softball Leagues/);

    // Not signed in, a plain player, and a different league's commissioner all get refused.
    await request(app).put('/api/platform/welcome').send({ text: 'Hijacked' }).expect(403);
    const player = await post(app, `${OAKDALE}/auth/register`, { email: 'pat@example.com', name: 'Pat', password: 'pat-password-1' });
    await request(app).put('/api/platform/welcome').set('Cookie', player.headers['set-cookie']).send({ text: 'Hijacked' }).expect(403);
    await post(app, '/api/leagues', league).expect(201);
    const boss = await post(app, `${OTHER}/auth/login`, { email: 'boss@example.com', password: league.adminPassword });
    await request(app).put('/api/platform/welcome').set('Cookie', boss.headers['set-cookie']).send({ text: 'Hijacked' }).expect(403);
    expect((await request(app).get('/api/platform')).body.welcome).not.toBe('Hijacked');

    const cookie = await ownerLogin(app);
    expect((await request(app).get('/api/platform').set('Cookie', cookie)).body.owner).toBe(true);
    const saved = await request(app).put('/api/platform/welcome').set('Cookie', cookie).send({ text: '  Welcome, ballplayers!  ' });
    expect(saved.status).toBe(200);
    expect((await request(app).get('/api/platform')).body.welcome).toBe('Welcome, ballplayers!');
  });

  it('limits the length, and an empty message brings back the standard welcome', async () => {
    const { app } = setup(undefined, OWNER);
    const cookie = await ownerLogin(app);
    await request(app).put('/api/platform/welcome').set('Cookie', cookie).send({ text: 'x'.repeat(601) }).expect(400);
    await request(app).put('/api/platform/welcome').set('Cookie', cookie).send({ text: 42 }).expect(400);
    await request(app).put('/api/platform/welcome').set('Cookie', cookie).send({ text: 'Custom' }).expect(200);
    await request(app).put('/api/platform/welcome').set('Cookie', cookie).send({ text: '   ' }).expect(200);
    expect((await request(app).get('/api/platform')).body.welcome).toMatch(/Welcome to Softball Leagues/);
  });

  it('has no owner at all when no owner email is configured', async () => {
    const { app } = setup();
    const res = await post(app, `${OAKDALE}/auth/login`, { email: OWNER, password: 'oakdale-admin-pass' });
    const cookie = res.headers['set-cookie'] as unknown as string[];
    expect((await request(app).get('/api/platform').set('Cookie', cookie)).body.owner).toBe(false);
    await request(app).put('/api/platform/welcome').set('Cookie', cookie).send({ text: 'Nope' }).expect(403);
  });
});

describe('Map positions', () => {
  it('places leagues by city and state and leaves unknown cities off the map', async () => {
    const { app } = setup();
    await post(app, '/api/leagues', league).expect(201);
    await post(app, '/api/leagues', {
      ...league,
      name: 'Nowhere Ballclub',
      adminEmail: 'other@example.com',
      city: 'Zzyzxville',
      fieldAddress: '100 Park Rd',
    }).expect(201);
    const list = (await request(app).get('/api/leagues')).body as Array<{ slug: string; lat: number | null; lng: number | null }>;
    const by = (slug: string) => list.find((l) => l.slug === slug)!;
    expect(by('oakdale').lat).toBeCloseTo(37.77, 1);
    expect(by('oakdale').lng).toBeCloseTo(-120.85, 1);
    expect(by(SLUG).lat).toBeCloseTo(37.64, 1); // Modesto, CA
    expect(by('nowhere-ballclub').lat).toBeNull();
    const one = (await request(app).get(`/api/leagues/${SLUG}`)).body;
    expect(one.lat).toBeCloseTo(37.64, 1);
    expect(JSON.stringify(list)).not.toContain('@'); // still no emails
  });

  it('matches city names the way people type them', async () => {
    const { cityCoordinates } = await import('./geo.js');
    expect(cityCoordinates('modesto', 'ca')).not.toBeNull();
    expect(cityCoordinates('  Modesto, CA ', 'CA')).not.toBeNull();
    expect(cityCoordinates('Saint Louis', 'MO')).toEqual(cityCoordinates('St. Louis', 'MO'));
    expect(cityCoordinates('Modesto', 'TX')).toBeNull();
    expect(cityCoordinates('Modesto', 'ZZ')).toBeNull();
    expect(cityCoordinates('', 'CA')).toBeNull();
  });
});
