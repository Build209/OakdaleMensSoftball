import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import request from 'supertest';
import { createApp } from './app.js';
import { LeagueStore, SIM_EMAIL_DOMAIN } from './store.js';
import { seedDemoUsers } from './demoUsers.js';
import type { Mailer, MailMessage } from './mailer.js';

const TEAM_OWN = 'nothin-but-dingers';
const TEAM_OTHER = 'da-beers';
const TINY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const SEEDED_TEAM_NAMES = [
  'Nothin but Dingers',
  'Sig & Twisted',
  'Camp Boys',
  'Moonlighters',
  'Flying Demons',
  'Da Beers',
  'Here 4 Beer',
  'Whiskey Rebels',
];

function utcToday(): string {
  return new Date().toISOString().slice(0, 10);
}

function addUtcDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function makeApp() {
  const store = new LeagueStore(null);
  store.ensureAdmin('admin@oakdale.local', 'Commish', 'admin-password');
  const app = createApp(store, { sessionSecret: 'test-secret' });
  return { app, store };
}

/** Return a supertest agent logged in as the given credentials. */
async function loginAs(app: ReturnType<typeof createApp>, email: string, password: string) {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/login').send({ email, password });
  expect(res.status).toBe(200);
  return agent;
}

describe('Public read endpoints', () => {
  let app: ReturnType<typeof createApp>;
  beforeEach(() => {
    app = makeApp().app;
  });

  it('reports health', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });

  it('lists eight seeded teams without auth', async () => {
    const res = await request(app).get('/api/teams');
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(8);
    expect(res.body.map((t: { name: string }) => t.name).sort()).toEqual([...SEEDED_TEAM_NAMES].sort());
  });

  it('starts standings at all zeros until games are played', async () => {
    const res = await request(app).get('/api/standings');
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(8);
    for (const row of res.body) {
      expect(row.wins).toBe(0);
      expect(row.losses).toBe(0);
      expect(row.ties).toBe(0);
      expect(row.gamesPlayed).toBe(0);
      expect(row.runsFor).toBe(0);
      expect(row.runsAgainst).toBe(0);
      expect(row.beers).toBeUndefined();
    }
  });

  it('updates standings after an admin generates a schedule and reports a score', async () => {
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const gen = await admin.post('/api/schedule/generate').send({ startDate: '2026-05-02' });
    expect(gen.status).toBe(201);
    const game = gen.body[0];
    const result = await admin
      .post(`/api/games/${game.id}/result`)
      .send({ homeScore: 7, awayScore: 2 });
    expect(result.status).toBe(200);

    const standings = await request(app).get('/api/standings');
    expect(standings.status).toBe(200);
    const home = standings.body.find((r: { teamId: string }) => r.teamId === game.homeTeamId);
    const away = standings.body.find((r: { teamId: string }) => r.teamId === game.awayTeamId);
    expect(home.wins).toBe(1);
    expect(home.gamesPlayed).toBe(1);
    expect(away.losses).toBe(1);
    expect(away.gamesPlayed).toBe(1);
    expect(home.beers).toBeUndefined();
    expect(away.beers).toBeUndefined();
  });

  it('returns a roster sorted by number', async () => {
    const res = await request(app).get(`/api/teams/${TEAM_OWN}/roster`);
    expect(res.status).toBe(200);
    expect(res.body.team.id).toBe(TEAM_OWN);
    const numbers = res.body.roster.map((p: { number: number }) => p.number);
    expect(numbers).toEqual([...numbers].sort((a: number, b: number) => a - b));
    expect(Array.isArray(res.body.members)).toBe(true);
    expect(res.body.freeAgencyOpen).toBe(true);
  });

  it('lists the team board with lineup status and free agents', async () => {
    const { app, store } = makeApp();
    store.generateSchedule({ startDate: utcToday(), weeks: 1 });
    const free = store.registerUser({ email: 'fa@b.com', name: 'Free Agent Joe', password: 'longenough' });
    const player = store.registerUser({ email: 'p@b.com', name: 'Pat In', password: 'longenough' });
    store.setUserTeam(player.id, TEAM_OWN);
    const week = store.getCurrentWeek()!.week;
    store.setCheckIn(player.id, week, 'in');

    const res = await request(app).get('/api/team-board');
    expect(res.status).toBe(200);
    expect(res.body.fullLineupSize).toBe(10);
    expect(res.body.rosterSpots).toBe(15);
    expect(res.body.managerSpots).toBe(2);
    expect(res.body.freeAgencyOpen).toBe(true);
    expect(res.body.freeAgents[0]).toMatchObject({
      id: free.id,
      name: 'Free Agent Joe',
      waiverStatus: 'none',
    });
    const own = res.body.teams.find((t: { id: string }) => t.id === TEAM_OWN);
    expect(own.lineupStatus).toBe('need_guys');
    expect(own.checkedInCount).toBe(1);
    expect(own.memberCount).toBe(1);
    expect(own.rosterFilled).toBeGreaterThanOrEqual(1);
    expect(own.weekGame).toMatchObject({
      field: expect.any(String),
      time: expect.any(String),
      opponentName: expect.any(String),
    });
  });
});

describe('Player profiles, phone, waivers, and invites', () => {
  it('hides a player phone unless they share it with managers', async () => {
    const { app, store } = makeApp();
    const player = store.registerUser({ email: 'p@b.com', name: 'Pat', password: 'longenough' });
    store.updateProfile(player.id, { name: 'Pat', phone: '209-555-0100', sharePhone: false });
    store.registerUser({ email: 'mgr@b.com', name: 'Mgr', password: 'longenough' });
    store.setUserRole(store.getUserByEmail('mgr@b.com')!.id, 'manager', TEAM_OWN);
    const other = store.registerUser({ email: 'q@b.com', name: 'Quincy', password: 'longenough' });

    const guest = await request(app).get(`/api/players/${player.id}`);
    expect(guest.status).toBe(200);
    expect(guest.body.phone).toBeNull();
    expect(guest.body.canSeePhone).toBe(false);
    expect(guest.body.stats).toEqual({
      gamesPlayed: 0,
      hits: 0,
      atBats: 0,
      average: '.000',
      singles: 0,
      doubles: 0,
      triples: 0,
      homers: 0,
      strikeouts: 0,
      outs: 0,
    });

    const asOther = await loginAs(app, 'q@b.com', 'longenough');
    const hidden = await asOther.get(`/api/players/${player.id}`);
    expect(hidden.body.canSeePhone).toBe(false);
    expect(hidden.body.phone).toBeNull();

    const asMgr = await loginAs(app, 'mgr@b.com', 'longenough');
    const stillHidden = await asMgr.get(`/api/players/${player.id}`);
    expect(stillHidden.body.canSeePhone).toBe(false);

    store.updateProfile(player.id, { name: 'Pat', sharePhone: true });
    const shared = await asMgr.get(`/api/players/${player.id}`);
    expect(shared.body.canSeePhone).toBe(true);
    expect(shared.body.phone).toBe('209-555-0100');

    const asSelf = await loginAs(app, 'p@b.com', 'longenough');
    const mine = await asSelf.get(`/api/players/${player.id}`);
    expect(mine.body.phone).toBe('209-555-0100');
    void other;
  });

  it('lets a player upload a waiver and a manager approve it', async () => {
    const { app, store } = makeApp();
    const player = store.registerUser({ email: 'p@b.com', name: 'Pat', password: 'longenough' });
    store.registerUser({ email: 'mgr@b.com', name: 'Mgr', password: 'longenough' });
    store.setUserRole(store.getUserByEmail('mgr@b.com')!.id, 'manager', TEAM_OWN);

    const asPlayer = await loginAs(app, 'p@b.com', 'longenough');
    const uploaded = await asPlayer.put('/api/auth/profile').send({
      name: 'Pat',
      waiverUrl: TINY_PNG,
    });
    expect(uploaded.status).toBe(200);
    expect(uploaded.body.waiverStatus).toBe('pending');

    const asMgr = await loginAs(app, 'mgr@b.com', 'longenough');
    const pending = await asMgr.get('/api/waivers/pending');
    expect(pending.body.some((row: { id: string }) => row.id === player.id)).toBe(true);

    const approved = await asMgr.post(`/api/players/${player.id}/waiver`).send({ status: 'approved' });
    expect(approved.status).toBe(200);
    expect(approved.body.waiverStatus).toBe('approved');
  });

  it('lets a manager invite a free agent and the player accept', async () => {
    const { app, store } = makeApp();
    store.generateSchedule({ startDate: utcToday(), weeks: 1 });
    store.registerUser({ email: 'p@b.com', name: 'Pat', password: 'longenough' });
    store.registerUser({ email: 'mgr@b.com', name: 'Mgr', password: 'longenough' });
    store.setUserRole(store.getUserByEmail('mgr@b.com')!.id, 'manager', TEAM_OWN);

    const asMgr = await loginAs(app, 'mgr@b.com', 'longenough');
    const patId = store.getUserByEmail('p@b.com')!.id;
    const invite = await asMgr.post('/api/fa-invites').send({ userId: patId });
    expect(invite.status).toBe(201);
    expect(invite.body.status).toBe('pending');
    expect(invite.body.teamId).toBe(TEAM_OWN);

    const asPlayer = await loginAs(app, 'p@b.com', 'longenough');
    const inbox = await asPlayer.get('/api/fa-invites');
    expect(inbox.body[0].id).toBe(invite.body.id);

    const accept = await asPlayer.post(`/api/fa-invites/${invite.body.id}/respond`).send({ accept: true });
    expect(accept.status).toBe(200);
    expect(accept.body.status).toBe('accepted');
    expect(store.getUserByEmail('p@b.com')?.teamId).toBe(TEAM_OWN);
  });

  it('saves skill level on the public profile', async () => {
    const { app, store } = makeApp();
    store.registerUser({ email: 'p@b.com', name: 'Pat', password: 'longenough' });
    const asPlayer = await loginAs(app, 'p@b.com', 'longenough');
    const put = await asPlayer.put('/api/auth/profile').send({ name: 'Pat', skillLevel: 'competitive' });
    expect(put.status).toBe(200);
    expect(put.body.skillLevel).toBe('competitive');
    const view = await request(app).get(`/api/players/${store.getUserByEmail('p@b.com')!.id}`);
    expect(view.body.skillLevel).toBe('competitive');
  });
});

describe('Authentication', () => {
  let app: ReturnType<typeof createApp>;
  beforeEach(() => {
    app = makeApp().app;
  });

  it('registers a new player and returns them from /me', async () => {
    const agent = request.agent(app);
    const reg = await agent
      .post('/api/auth/register')
      .send({ email: 'Player1@example.com', name: 'Player One', password: 'supersecret' });
    expect(reg.status).toBe(201);
    expect(reg.body.role).toBe('player');
    expect(reg.body.email).toBe('player1@example.com');
    expect(reg.body.passwordHash).toBeUndefined();

    const me = await agent.get('/api/auth/me');
    expect(me.body.user.email).toBe('player1@example.com');
  });

  it('rejects weak passwords and duplicate emails', async () => {
    const weak = await request(app)
      .post('/api/auth/register')
      .send({ email: 'a@b.com', name: 'A', password: 'short' });
    expect(weak.status).toBe(400);

    await request(app).post('/api/auth/register').send({ email: 'dup@b.com', name: 'A', password: 'longenough' });
    const dup = await request(app)
      .post('/api/auth/register')
      .send({ email: 'dup@b.com', name: 'B', password: 'longenough' });
    expect(dup.status).toBe(400);
  });

  it('emails the player and commissioner after a real signup', async () => {
    const sent: MailMessage[] = [];
    const mailer: Mailer = {
      configured: true,
      transport: 'resend',
      from: 'League <noreply@test.dev>',
      async send(message) {
        sent.push(message);
      },
    };
    const store = new LeagueStore(null);
    store.ensureAdmin('admin@oakdale.local', 'Commish', 'admin-password');
    const app = createApp(store, {
      sessionSecret: 'test-secret',
      mailer,
      notifyEmail: 'david@example.com',
      publicAppUrl: 'https://oakdale-mens-softball.fly.dev',
    });

    const res = await request(app).post('/api/auth/register').send({
      email: 'Pat@example.com',
      name: 'Pat Shortstop',
      password: 'longenough',
    });
    expect(res.status).toBe(201);
    expect(sent).toHaveLength(2);
    expect(sent[0].to).toBe('pat@example.com');
    expect(sent[0].subject).toMatch(/welcome/i);
    expect(sent[1].to).toBe('david@example.com');
    expect(sent[1].subject).toBe('New player signup: Pat Shortstop');
    expect(sent[1].text).toContain('/admin');
  });

  it('still registers when signup email sending fails', async () => {
    const mailer: Mailer = {
      configured: true,
      transport: 'smtp',
      from: 'League <noreply@test.dev>',
      async send() {
        throw new Error('SMTP down');
      },
    };
    const store = new LeagueStore(null);
    store.ensureAdmin('admin@oakdale.local', 'Commish', 'admin-password');
    const app = createApp(store, { sessionSecret: 'test-secret', mailer, notifyEmail: 'david@example.com' });
    const res = await request(app)
      .post('/api/auth/register')
      .send({ email: 'ok@example.com', name: 'Ok Player', password: 'longenough' });
    expect(res.status).toBe(201);
    expect(store.getUserByEmail('ok@example.com')?.name).toBe('Ok Player');
  });

  it('lets an admin inspect mail status and send a test email', async () => {
    const sent: MailMessage[] = [];
    const mailer: Mailer = {
      configured: true,
      transport: 'resend',
      from: 'League <noreply@test.dev>',
      async send(message) {
        sent.push(message);
      },
    };
    const store = new LeagueStore(null);
    store.ensureAdmin('admin@oakdale.local', 'Commish', 'admin-password');
    const app = createApp(store, {
      sessionSecret: 'test-secret',
      mailer,
      notifyEmail: 'david@example.com',
      publicAppUrl: 'https://oakdale-mens-softball.fly.dev',
    });
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const status = await admin.get('/api/mail');
    expect(status.status).toBe(200);
    expect(status.body).toMatchObject({
      configured: true,
      transport: 'resend',
      from: 'League <noreply@test.dev>',
      notifyEmails: ['david@example.com'],
    });
    const test = await admin.post('/api/mail/test');
    expect(test.status).toBe(200);
    expect(test.body.to).toBe('david@example.com');
    expect(sent).toHaveLength(1);
    expect(sent[0].subject).toMatch(/mail test/i);

    const player = request.agent(app);
    await player.post('/api/auth/register').send({ email: 'p@example.com', name: 'P', password: 'longenough' });
    expect((await player.get('/api/mail')).status).toBe(403);
    expect((await player.post('/api/mail/test')).status).toBe(403);
  });

  it('rejects bad login credentials', async () => {
    const res = await request(app).post('/api/auth/login').send({ email: 'admin@oakdale.local', password: 'wrong' });
    expect(res.status).toBe(401);
  });

  it('logs the admin in', async () => {
    const agent = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const me = await agent.get('/api/auth/me');
    expect(me.body.user.role).toBe('admin');
  });
});

describe('Authorization', () => {
  it('blocks anonymous writes', async () => {
    const { app } = makeApp();
    const res = await request(app).post('/api/players').send({ teamId: TEAM_OWN, name: 'X', number: 1 });
    expect(res.status).toBe(401);
  });

  it('lets an admin add a player to any team', async () => {
    const { app } = makeApp();
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const res = await admin
      .post('/api/players')
      .send({ teamId: TEAM_OTHER, name: 'New Guy', number: 42, position: 'Outfield' });
    expect(res.status).toBe(201);
  });

  it('blocks a plain player from writing', async () => {
    const { app } = makeApp();
    const player = request.agent(app);
    await player.post('/api/auth/register').send({ email: 'm@b.com', name: 'M', password: 'longenough' });
    const res = await player.post('/api/players').send({ teamId: TEAM_OWN, name: 'X', number: 1 });
    expect(res.status).toBe(403);
  });

  it('lets a manager manage only their own team', async () => {
    const { app, store } = makeApp();
    store.registerUser({ email: 'mgr@b.com', name: 'Mgr', password: 'longenough' });
    const mgr = store.getUserByEmail('mgr@b.com')!;
    store.setUserRole(mgr.id, 'manager', TEAM_OWN);

    const manager = await loginAs(app, 'mgr@b.com', 'longenough');

    const own = await manager.post('/api/players').send({ teamId: TEAM_OWN, name: 'Rookie', number: 50 });
    expect(own.status).toBe(201);

    const other = await manager.post('/api/players').send({ teamId: TEAM_OTHER, name: 'Nope', number: 51 });
    expect(other.status).toBe(403);
  });

  it('only lets admins generate the schedule', async () => {
    const { app, store } = makeApp();
    store.registerUser({ email: 'mgr@b.com', name: 'Mgr', password: 'longenough' });
    store.setUserRole(store.getUserByEmail('mgr@b.com')!.id, 'manager', TEAM_OWN);

    const manager = await loginAs(app, 'mgr@b.com', 'longenough');
    const denied = await manager.post('/api/schedule/generate').send({ startDate: '2026-07-04' });
    expect(denied.status).toBe(403);

    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const ok = await admin.post('/api/schedule/generate').send({ startDate: '2026-07-08' });
    expect(ok.status).toBe(201);
    // 8 teams × 11 weeks, 4 games per Wednesday night.
    expect(ok.body).toHaveLength(44);
    for (const game of ok.body) {
      expect(game.field).toMatch(/^Field [123]$/);
      expect(['6:00 PM', '7:30 PM']).toContain(game.time);
      expect(game.location).toBe('Kerr Park');
      expect(game.week).toBeGreaterThanOrEqual(1);
      expect(game.week).toBeLessThanOrEqual(11);
      expect(game.homeTeamName).toBeTruthy();
      expect(game.awayTeamName).toBeTruthy();
    }
  });

  it('rejects an invalid weeks value when generating a schedule', async () => {
    const { app } = makeApp();
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const zero = await admin.post('/api/schedule/generate').send({ weeks: 0 });
    expect(zero.status).toBe(400);
    const tooMany = await admin.post('/api/schedule/generate').send({ weeks: 31 });
    expect(tooMany.status).toBe(400);
  });

  it('honors a weeks option when generating the schedule', async () => {
    const { app } = makeApp();
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const ok = await admin.post('/api/schedule/generate').send({ startDate: '2026-05-06', weeks: 2 });
    expect(ok.status).toBe(201);
    expect(ok.body).toHaveLength(8);
    expect(ok.body.every((g: { week: number }) => g.week === 1 || g.week === 2)).toBe(true);
  });

  it('lets a manager report only their own games', async () => {
    const { app, store } = makeApp();
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const gen = await admin.post('/api/schedule/generate').send({ startDate: '2026-05-02' });
    expect(gen.status).toBe(201);
    const games = gen.body as Array<{ id: string; homeTeamId: string; awayTeamId: string }>;
    const ownGame = games.find((g) => g.homeTeamId === TEAM_OWN || g.awayTeamId === TEAM_OWN)!;
    const otherGame = games.find(
      (g) => g.homeTeamId !== TEAM_OWN && g.awayTeamId !== TEAM_OWN,
    )!;
    expect(ownGame).toBeDefined();
    expect(otherGame).toBeDefined();

    store.registerUser({ email: 'mgr@b.com', name: 'Mgr', password: 'longenough' });
    store.setUserRole(store.getUserByEmail('mgr@b.com')!.id, 'manager', TEAM_OWN);
    const manager = await loginAs(app, 'mgr@b.com', 'longenough');

    const started = await admin.post(`/api/games/${ownGame.id}/scorelog/start`);
    expect(started.status).toBe(200);
    // the starter holds the scorebook; hand it off so the other scorer can take a turn
    await admin.post(`/api/games/${ownGame.id}/scorer/release`).expect(200);
    expect(started.body.scoring.canScore).toBe(true);

    const own = await manager.post(`/api/games/${ownGame.id}/result`).send({ homeScore: 3, awayScore: 9 });
    expect(own.status).toBe(200);
    expect(own.body.field).toBeTruthy();
    expect(own.body.time).toBeTruthy();
    expect(own.body.location).toBe('Kerr Park');
    expect(own.body.week).toBeGreaterThan(0);
    expect(own.body.played).toBe(true);

    const other = await manager.post(`/api/games/${otherGame.id}/result`).send({ homeScore: 1, awayScore: 2 });
    expect(other.status).toBe(403);
  });
});

describe('Live game log', () => {
  it('attaches a box score and scoring window to the public schedule', async () => {
    const { app } = makeApp();
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const gen = await admin.post('/api/schedule/generate').send({ startDate: '2027-05-05' });
    expect(gen.status).toBe(201);
    const game = gen.body[0];
    expect(game.box).toMatchObject({
      homeRuns: 0,
      awayRuns: 0,
      homeHits: 0,
      awayHits: 0,
      homeWalks: 0,
      awayWalks: 0,
      homeOuts: 0,
      awayOuts: 0,
      homeBeers: 0,
      awayBeers: 0,
      currentOuts: 0,
      currentInning: 1,
      currentHalf: 'top',
      batterUp: 'away',
    });
    expect(game.box.awayLine).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(game.box.homeLine).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(game.scoring.phase).toBe('upcoming');
    expect(game.scoring.canStart).toBe(true);
    expect(game.scoring.canScore).toBe(true);

    const anon = await request(app).get('/api/schedule');
    expect(anon.status).toBe(200);
    expect(anon.body[0].scoring.canStart).toBe(false);
    expect(anon.body[0].scoring.canScore).toBe(false);
  });

  it('rejects oversized scorekeeping input instead of grinding the server', async () => {
    const { app } = makeApp();
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const gen = await admin.post('/api/schedule/generate').send({ startDate: '2027-05-05' });
    const game = (gen.body as Array<{ id: string }>)[0];
    await admin.post(`/api/games/${game.id}/scorelog/start`);

    for (const [path, body] of [
      ['stat', { side: 'home', stat: 'hits', delta: 1000000 }],
      ['stat', { side: 'home', stat: 'runs', delta: -1000000 }],
      ['outs', { delta: 1000000 }],
      ['inning', { side: 'home', inning: 1, delta: 1000000 }],
      ['inning', { side: 'home', inning: 1000000000, delta: 1 }],
      ['inning', { side: 'home', inning: 0, delta: 1 }],
      ['inning', { side: 'home', inning: 2.5, delta: 1 }],
    ] as const) {
      const res = await admin.post(`/api/games/${game.id}/scorelog/${path}`).send(body);
      expect(res.status, `${path} ${JSON.stringify(body)}`).toBe(400);
    }
    const after = await admin.get(`/api/games/${game.id}`);
    expect(after.body.box.homeRuns).toBe(0);
    expect(after.body.box.awayRuns).toBe(0);
    expect(after.body.box.homeLine).toHaveLength(7);
    expect(after.body.plays).toHaveLength(0);
  });

  it('only accepts whole-number final scores from 0 to 99', async () => {
    const { app } = makeApp();
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const gen = await admin.post('/api/schedule/generate').send({ startDate: '2027-05-05' });
    const game = (gen.body as Array<{ id: string }>)[0];
    for (const bad of [
      { homeScore: 5.5, awayScore: 3 },
      { homeScore: 100, awayScore: 3 },
      { homeScore: -1, awayScore: 3 },
      { homeScore: 'abc', awayScore: 3 },
    ]) {
      const res = await admin.post(`/api/games/${game.id}/result`).send(bad);
      expect(res.status, JSON.stringify(bad)).toBe(400);
    }
    const ok = await admin.post(`/api/games/${game.id}/result`).send({ homeScore: 12, awayScore: 0 });
    expect(ok.status).toBe(200);
    expect(ok.body.homeScore).toBe(12);
  });

  it('takes a game back off the standings when the last run is removed', async () => {
    const { app } = makeApp();
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const gen = await admin.post('/api/schedule/generate').send({ startDate: '2027-05-05' });
    const game = (gen.body as Array<{ id: string }>)[0];
    await admin.post(`/api/games/${game.id}/scorelog/start`);
    const up = await admin.post(`/api/games/${game.id}/scorelog/stat`).send({ side: 'home', stat: 'runs', delta: 1 });
    expect(up.body.played).toBe(true);
    const down = await admin.post(`/api/games/${game.id}/scorelog/stat`).send({ side: 'home', stat: 'runs', delta: -1 });
    expect(down.status).toBe(200);
    expect(down.body.played).toBe(false);
    expect(down.body.homeScore).toBeNull();
    const standings = await request(app).get('/api/standings');
    for (const row of standings.body as Array<{ gamesPlayed?: number; gp?: number; ties?: number; t?: number }>) {
      expect(row.gamesPlayed ?? row.gp ?? 0).toBe(0);
      expect(row.ties ?? row.t ?? 0).toBe(0);
    }
  });

  it('lets a manager start and keep score only on their own game', async () => {
    const { app, store } = makeApp();
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const gen = await admin.post('/api/schedule/generate').send({ startDate: '2027-05-05' });
    const games = gen.body as Array<{ id: string; homeTeamId: string; awayTeamId: string }>;
    const ownGame = games.find((g) => g.homeTeamId === TEAM_OWN || g.awayTeamId === TEAM_OWN)!;
    const otherGame = games.find((g) => g.homeTeamId !== TEAM_OWN && g.awayTeamId !== TEAM_OWN)!;
    const ownSide = ownGame.homeTeamId === TEAM_OWN ? 'home' : 'away';

    store.registerUser({ email: 'score.mgr@b.com', name: 'Score Mgr', password: 'longenough' });
    store.setUserRole(store.getUserByEmail('score.mgr@b.com')!.id, 'manager', TEAM_OWN);
    const manager = await loginAs(app, 'score.mgr@b.com', 'longenough');

    const tooEarly = await manager.post(`/api/games/${ownGame.id}/scorelog/start`);
    expect(tooEarly.status).toBe(403);

    const started = await admin.post(`/api/games/${ownGame.id}/scorelog/start`);
    expect(started.status).toBe(200);
    // the starter holds the scorebook; hand it off so the other scorer can take a turn
    await admin.post(`/api/games/${ownGame.id}/scorer/release`).expect(200);
    expect(started.body.scoring.phase).toBe('live');
    expect(started.body.scoring.canStart).toBe(false);

    const forbiddenStart = await manager.post(`/api/games/${otherGame.id}/scorelog/start`);
    expect(forbiddenStart.status).toBe(403);

    const run = await manager
      .post(`/api/games/${ownGame.id}/scorelog/stat`)
      .send({ side: ownSide, stat: 'runs', delta: 1 });
    expect(run.status).toBe(200);
    expect(run.body.box[ownSide === 'home' ? 'homeRuns' : 'awayRuns']).toBe(1);
    expect(run.body.homeScore).toBe(ownSide === 'home' ? 1 : 0);
    expect(run.body.awayScore).toBe(ownSide === 'away' ? 1 : 0);
    expect(run.body.played).toBe(true);

    const hit = await manager
      .post(`/api/games/${ownGame.id}/scorelog/stat`)
      .send({ side: ownSide, stat: 'hits', delta: 2 });
    expect(hit.status).toBe(200);
    expect(hit.body.box[ownSide === 'home' ? 'homeHits' : 'awayHits']).toBe(2);

    const walk = await manager
      .post(`/api/games/${ownGame.id}/scorelog/stat`)
      .send({ side: ownSide, stat: 'walks', delta: 1 });
    expect(walk.body.box[ownSide === 'home' ? 'homeWalks' : 'awayWalks']).toBe(1);

    const teamOut = await manager
      .post(`/api/games/${ownGame.id}/scorelog/stat`)
      .send({ side: ownSide, stat: 'outs', delta: 1 });
    expect(teamOut.body.box[ownSide === 'home' ? 'homeOuts' : 'awayOuts']).toBe(1);

    const out1 = await manager.post(`/api/games/${ownGame.id}/scorelog/outs`).send({ delta: 1 });
    const out2 = await manager.post(`/api/games/${ownGame.id}/scorelog/outs`).send({ delta: 1 });
    const out3 = await manager.post(`/api/games/${ownGame.id}/scorelog/outs`).send({ delta: 1 });
    expect(out1.body.box.currentOuts).toBe(1);
    expect(out2.body.box.currentOuts).toBe(2);
    expect(out3.body.box.currentOuts).toBe(0);
    expect(out3.body.box.currentHalf).toBe('bottom');
    expect(out3.body.box.batterUp).toBe('home');
    expect(out3.body.box.currentInning).toBe(1);

    const extra = await manager
      .post(`/api/games/${ownGame.id}/scorelog/inning`)
      .send({ side: ownSide, inning: 8, delta: 1 });
    expect(extra.status).toBe(200);
    expect(extra.body.box.awayLine.length).toBeGreaterThanOrEqual(8);
    expect(extra.body.box.homeLine.length).toBeGreaterThanOrEqual(8);
    expect(extra.body.box[ownSide === 'home' ? 'homeRuns' : 'awayRuns']).toBe(2);

    const otherBump = await manager
      .post(`/api/games/${otherGame.id}/scorelog/stat`)
      .send({ side: 'home', stat: 'runs', delta: 1 });
    expect(otherBump.status).toBe(403);

    const player = request.agent(app);
    store.registerUser({ email: 'score.p@b.com', name: 'Score P', password: 'longenough' });
    store.setUserTeam(store.getUserByEmail('score.p@b.com')!.id, TEAM_OWN);
    const playerLogin = await player.post('/api/auth/login').send({ email: 'score.p@b.com', password: 'longenough' });
    expect(playerLogin.status).toBe(200);
    // a player who has not said they are coming cannot score, even once the manager hands off the book
    await manager.post(`/api/games/${ownGame.id}/scorer/release`).expect(200);
    const notComing = await player
      .post(`/api/games/${ownGame.id}/scorelog/stat`)
      .send({ side: ownSide, stat: 'runs', delta: 1 });
    expect(notComing.status).toBe(403);
    expect(notComing.body.error).toMatch(/said they are coming/i);
    store.setCheckIn(store.getUserByEmail('score.p@b.com')!.id, ownGame.week, 'in');
    const playerBump = await player
      .post(`/api/games/${ownGame.id}/scorelog/stat`)
      .send({ side: ownSide, stat: 'runs', delta: 1 });
    expect(playerBump.status).toBe(200);
    expect(playerBump.body.box[ownSide === 'home' ? 'homeRuns' : 'awayRuns']).toBe(3);
  });

  it('lets a player who is coming start and score, and shows the update to everyone', async () => {
    const { app, store } = makeApp();
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const gen = await admin.post('/api/schedule/generate').send({ startDate: utcToday() });
    const games = gen.body as Array<{ id: string; homeTeamId: string; awayTeamId: string; week: number }>;
    const ownGame = games.find((g) => g.homeTeamId === TEAM_OWN || g.awayTeamId === TEAM_OWN)!;
    const otherGame = games.find((g) => g.homeTeamId !== TEAM_OWN && g.awayTeamId !== TEAM_OWN)!;
    const ownSide = ownGame.homeTeamId === TEAM_OWN ? 'home' : 'away';

    store.registerUser({ email: 'live.p@b.com', name: 'Live Pat', password: 'longenough' });
    store.registerUser({ email: 'other.p@b.com', name: 'Other Quinn', password: 'longenough' });
    const pat = store.getUserByEmail('live.p@b.com')!;
    const quinn = store.getUserByEmail('other.p@b.com')!;
    store.setUserTeam(pat.id, TEAM_OWN);
    store.setUserTeam(quinn.id, TEAM_OTHER);

    store.setCheckIn(pat.id, ownGame.week, 'in');
    const player = await loginAs(app, 'live.p@b.com', 'longenough');
    const visitor = await loginAs(app, 'other.p@b.com', 'longenough');

    const otherTeam = await player
      .post(`/api/games/${otherGame.id}/scorelog/stat`)
      .send({ side: 'home', stat: 'runs', delta: 1 });
    expect(otherTeam.status).toBe(403);
    expect(otherTeam.body.error).toMatch(/own team/i);

    const started = await admin.post(`/api/games/${ownGame.id}/scorelog/start`);
    expect(started.status).toBe(200);
    // the starter holds the scorebook; hand it off so the other scorer can take a turn
    await admin.post(`/api/games/${ownGame.id}/scorer/release`).expect(200);
    const liveView = await player.get(`/api/games/${ownGame.id}`);
    expect(liveView.body.scoring.canScore).toBe(true);

    const scored = await player
      .post(`/api/games/${ownGame.id}/scorelog/stat`)
      .send({ side: ownSide, stat: 'runs', delta: 1 });
    expect(scored.status).toBe(200);
    expect(scored.body.box[ownSide === 'home' ? 'homeRuns' : 'awayRuns']).toBe(1);

    const blockedVisitor = await visitor
      .post(`/api/games/${ownGame.id}/scorelog/stat`)
      .send({ side: ownSide, stat: 'runs', delta: 1 });
    expect(blockedVisitor.status).toBe(403);
    expect(blockedVisitor.body.error).toMatch(/own team/i);

    const anon = await request(app).get(`/api/games/${ownGame.id}`);
    expect(anon.status).toBe(200);
    expect(anon.body.scoring.canScore).toBe(false);
    expect(anon.body.box[ownSide === 'home' ? 'homeRuns' : 'awayRuns']).toBe(1);
    expect(anon.body.scoring.phase).toBe('live');
  });

  it('rejects beer tally updates', async () => {
    const { app, store } = makeApp();
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const gen = await admin.post('/api/schedule/generate').send({ startDate: utcToday() });
    const games = gen.body as Array<{ id: string; homeTeamId: string; awayTeamId: string }>;
    const ownGame = games.find((g) => g.homeTeamId === TEAM_OWN || g.awayTeamId === TEAM_OWN)!;
    const ownSide = ownGame.homeTeamId === TEAM_OWN ? 'home' : 'away';

    store.registerUser({ email: 'pat@b.com', name: 'Pat', password: 'longenough' });
    const pat = store.getUserByEmail('pat@b.com')!;
    store.setUserTeam(pat.id, TEAM_OWN);
    store.setCheckIn(pat.id, ownGame.week, 'in');
    const player = await loginAs(app, 'pat@b.com', 'longenough');

    const started = await admin.post(`/api/games/${ownGame.id}/scorelog/start`);
    expect(started.status).toBe(200);
    // the starter holds the scorebook; hand it off so the other scorer can take a turn
    await admin.post(`/api/games/${ownGame.id}/scorer/release`).expect(200);

    const bump = await player
      .post(`/api/games/${ownGame.id}/scorelog/stat`)
      .send({ side: ownSide, stat: 'beers', delta: 1 });
    expect(bump.status).toBe(400);
    expect(bump.body.error).toMatch(/runs, hits, walks, or outs/i);

    const standings = await request(app).get('/api/standings');
    const ownRow = standings.body.find((r: { teamId: string }) => r.teamId === TEAM_OWN);
    expect(ownRow.beers).toBeUndefined();
  });

  it('blocks a manager from scoring a locked past game until an admin starts it', async () => {
    const { app, store } = makeApp();
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const gen = await admin.post('/api/schedule/generate').send({ startDate: '2026-05-02' });
    const games = gen.body as Array<{ id: string; homeTeamId: string; awayTeamId: string }>;
    const ownGame = games.find((g) => g.homeTeamId === TEAM_OWN || g.awayTeamId === TEAM_OWN)!;

    store.registerUser({ email: 'late.mgr@b.com', name: 'Late Mgr', password: 'longenough' });
    store.setUserRole(store.getUserByEmail('late.mgr@b.com')!.id, 'manager', TEAM_OWN);
    const manager = await loginAs(app, 'late.mgr@b.com', 'longenough');

    const locked = await manager
      .post(`/api/games/${ownGame.id}/scorelog/stat`)
      .send({ side: 'home', stat: 'runs', delta: 1 });
    expect(locked.status).toBe(403);

    const started = await admin.post(`/api/games/${ownGame.id}/scorelog/start`);
    expect(started.status).toBe(200);
    // the starter holds the scorebook; hand it off so the other scorer can take a turn
    await admin.post(`/api/games/${ownGame.id}/scorer/release`).expect(200);
    const live = await manager
      .post(`/api/games/${ownGame.id}/scorelog/stat`)
      .send({ side: 'home', stat: 'hits', delta: 1 });
    expect(live.status).toBe(200);
    expect(live.body.box.homeHits).toBe(1);
  });
});

describe('Admin user management', () => {
  it('lists users and assigns a manager role to a team', async () => {
    const { app, store } = makeApp();
    store.registerUser({ email: 'future.mgr@b.com', name: 'Future Mgr', password: 'longenough' });
    const target = store.getUserByEmail('future.mgr@b.com')!;

    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');

    const list = await admin.get('/api/users');
    expect(list.status).toBe(200);
    expect(list.body.length).toBeGreaterThanOrEqual(2);

    const assign = await admin
      .post(`/api/users/${target.id}/role`)
      .send({ role: 'manager', teamId: 'flying-demons' });
    expect(assign.status).toBe(200);
    expect(assign.body.role).toBe('manager');
    expect(assign.body.teamId).toBe('flying-demons');
    expect(assign.body.onRoster).toBe(true);

    const badTeam = await admin.post(`/api/users/${target.id}/role`).send({ role: 'manager' });
    expect(badTeam.status).toBe(400);
  });

  it('admins can create teams; players cannot', async () => {
    const { app } = makeApp();
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const created = await admin.post('/api/teams').send({ name: 'Eastside Eagles' });
    expect(created.status).toBe(201);
    expect(created.body.id).toBe('eastside-eagles');

    const anon = await request(app).post('/api/teams').send({ name: 'Nope FC' });
    expect(anon.status).toBe(401);
  });
});

describe('Team rename', () => {
  it('lets an admin rename a team and keeps the id stable', async () => {
    const { app } = makeApp();
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const put = await admin.put(`/api/teams/${TEAM_OWN}`).send({ name: '  Dingers United  ' });
    expect(put.status).toBe(200);
    expect(put.body.id).toBe(TEAM_OWN);
    expect(put.body.name).toBe('Dingers United');

    const list = await request(app).get('/api/teams');
    const renamed = list.body.find((t: { id: string }) => t.id === TEAM_OWN);
    expect(renamed.name).toBe('Dingers United');
  });

  it('lets a manager rename their own team', async () => {
    const { app, store } = makeApp();
    store.registerUser({ email: 'mgr@b.com', name: 'Mgr', password: 'longenough' });
    store.setUserRole(store.getUserByEmail('mgr@b.com')!.id, 'manager', TEAM_OWN);
    const manager = await loginAs(app, 'mgr@b.com', 'longenough');

    const put = await manager.put(`/api/teams/${TEAM_OWN}`).send({ name: 'Dingers FC' });
    expect(put.status).toBe(200);
    expect(put.body.id).toBe(TEAM_OWN);
    expect(put.body.name).toBe('Dingers FC');
  });

  it('blocks a manager from renaming another team', async () => {
    const { app, store } = makeApp();
    store.registerUser({ email: 'mgr@b.com', name: 'Mgr', password: 'longenough' });
    store.setUserRole(store.getUserByEmail('mgr@b.com')!.id, 'manager', TEAM_OWN);
    const manager = await loginAs(app, 'mgr@b.com', 'longenough');

    const res = await manager.put(`/api/teams/${TEAM_OTHER}`).send({ name: 'Stolen Name' });
    expect(res.status).toBe(403);
  });

  it('blocks anonymous team renames', async () => {
    const { app } = makeApp();
    const res = await request(app).put(`/api/teams/${TEAM_OWN}`).send({ name: 'Hacked' });
    expect(res.status).toBe(401);
  });

  it('blocks a plain player from renaming a team', async () => {
    const { app } = makeApp();
    const player = request.agent(app);
    await player.post('/api/auth/register').send({ email: 'm@b.com', name: 'M', password: 'longenough' });
    const res = await player.put(`/api/teams/${TEAM_OWN}`).send({ name: 'Nope' });
    expect(res.status).toBe(403);
  });

  it('returns 404 for an unknown team id', async () => {
    const { app } = makeApp();
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const res = await admin.put('/api/teams/no-such-team').send({ name: 'Ghosts' });
    expect(res.status).toBe(404);
  });

  it('returns 400 for an empty name', async () => {
    const { app } = makeApp();
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const res = await admin.put(`/api/teams/${TEAM_OWN}`).send({ name: '   ' });
    expect(res.status).toBe(400);
  });
});

describe('Team photo', () => {
  it('lets a manager set their own team photo and reflects it on GET', async () => {
    const { app, store } = makeApp();
    store.registerUser({ email: 'mgr@b.com', name: 'Mgr', password: 'longenough' });
    store.setUserRole(store.getUserByEmail('mgr@b.com')!.id, 'manager', TEAM_OWN);
    const manager = await loginAs(app, 'mgr@b.com', 'longenough');

    const put = await manager.put(`/api/teams/${TEAM_OWN}/photo`).send({ photoUrl: TINY_PNG });
    expect(put.status).toBe(200);
    expect(put.body.id).toBe(TEAM_OWN);
    expect(put.body.photoUrl).toBe(TINY_PNG);

    const list = await request(app).get('/api/teams');
    const team = list.body.find((t: { id: string }) => t.id === TEAM_OWN);
    expect(team.photoUrl).toBe(TINY_PNG);

    const roster = await request(app).get(`/api/teams/${TEAM_OWN}/roster`);
    expect(roster.body.team.photoUrl).toBe(TINY_PNG);
  });

  it('blocks a manager from setting another team photo', async () => {
    const { app, store } = makeApp();
    store.registerUser({ email: 'mgr@b.com', name: 'Mgr', password: 'longenough' });
    store.setUserRole(store.getUserByEmail('mgr@b.com')!.id, 'manager', TEAM_OWN);
    const manager = await loginAs(app, 'mgr@b.com', 'longenough');

    const res = await manager.put(`/api/teams/${TEAM_OTHER}/photo`).send({ photoUrl: TINY_PNG });
    expect(res.status).toBe(403);
  });

  it('rejects a non-data-url team photo', async () => {
    const { app, store } = makeApp();
    store.registerUser({ email: 'mgr@b.com', name: 'Mgr', password: 'longenough' });
    store.setUserRole(store.getUserByEmail('mgr@b.com')!.id, 'manager', TEAM_OWN);
    const manager = await loginAs(app, 'mgr@b.com', 'longenough');

    const res = await manager
      .put(`/api/teams/${TEAM_OWN}/photo`)
      .send({ photoUrl: 'https://example.com/logo.png' });
    expect(res.status).toBe(400);
  });

  it('rejects an oversized team photo', async () => {
    const { app, store } = makeApp();
    store.registerUser({ email: 'mgr@b.com', name: 'Mgr', password: 'longenough' });
    store.setUserRole(store.getUserByEmail('mgr@b.com')!.id, 'manager', TEAM_OWN);
    const manager = await loginAs(app, 'mgr@b.com', 'longenough');

    const res = await manager
      .put(`/api/teams/${TEAM_OWN}/photo`)
      .send({ photoUrl: `data:image/png;base64,${'A'.repeat(800000)}` });
    expect(res.status).toBe(400);
  });
});

describe('Player profile', () => {
  it('requires auth to update a profile', async () => {
    const { app } = makeApp();
    const res = await request(app).put('/api/auth/profile').send({ name: 'Nope' });
    expect(res.status).toBe(401);
  });

  it('rejects an empty name', async () => {
    const { app } = makeApp();
    const player = request.agent(app);
    await player.post('/api/auth/register').send({ email: 'p@b.com', name: 'Pat', password: 'longenough' });
    const res = await player.put('/api/auth/profile').send({ name: '   ' });
    expect(res.status).toBe(400);
  });

  it('updates name, position, number, and photo and reflects them on /me', async () => {
    const { app } = makeApp();
    const player = request.agent(app);
    await player.post('/api/auth/register').send({ email: 'p@b.com', name: 'Pat', password: 'longenough' });

    const put = await player.put('/api/auth/profile').send({
      name: 'Pat Shortstop',
      position: 'SS',
      number: 12,
      photoUrl: TINY_PNG,
    });
    expect(put.status).toBe(200);
    expect(put.body.name).toBe('Pat Shortstop');
    expect(put.body.position).toBe('SS');
    expect(put.body.number).toBe(12);
    expect(put.body.photoUrl).toBe(TINY_PNG);
    expect(put.body.passwordHash).toBeUndefined();
    expect('passwordHash' in put.body).toBe(false);

    const me = await player.get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.user.name).toBe('Pat Shortstop');
    expect(me.body.user.position).toBe('SS');
    expect(me.body.user.number).toBe(12);
    expect(me.body.user.photoUrl).toBe(TINY_PNG);
    expect(me.body.user.passwordHash).toBeUndefined();
  });

  it('rejects an invalid profile photo', async () => {
    const { app } = makeApp();
    const player = request.agent(app);
    await player.post('/api/auth/register').send({ email: 'p@b.com', name: 'Pat', password: 'longenough' });
    const res = await player.put('/api/auth/profile').send({
      name: 'Pat',
      photoUrl: 'not-a-data-url',
    });
    expect(res.status).toBe(400);
  });
});

describe('League rules', () => {
  it('returns rules as a string to anyone without auth', async () => {
    const { app } = makeApp();
    const res = await request(app).get('/api/rules');
    expect(res.status).toBe(200);
    expect(typeof res.body.rules).toBe('string');
    expect(res.body.rules.length).toBeGreaterThan(0);
    expect(res.body.rules).toMatch(/league rules/i);
    expect(res.body.rules).not.toMatch(/beer/i);
    expect(res.body.rules).not.toMatch(/cooler/i);
    expect(res.body.rules).not.toMatch(/keg/i);
  });

  it('blocks anonymous rule edits', async () => {
    const { app } = makeApp();
    const res = await request(app).put('/api/rules').send({ rules: 'Hacked rules' });
    expect(res.status).toBe(401);
  });

  it('blocks a plain player from editing rules', async () => {
    const { app } = makeApp();
    const player = request.agent(app);
    await player.post('/api/auth/register').send({ email: 'm@b.com', name: 'M', password: 'longenough' });
    const res = await player.put('/api/rules').send({ rules: 'Player rules' });
    expect(res.status).toBe(403);
  });

  it('lets an admin update the rules and reflects them on a subsequent read', async () => {
    const { app } = makeApp();
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const updated = 'Rule 1: Have fun.\nRule 2: Bring snacks.';
    const put = await admin.put('/api/rules').send({ rules: updated });
    expect(put.status).toBe(200);
    expect(put.body.rules).toBe(updated);

    const get = await request(app).get('/api/rules');
    expect(get.status).toBe(200);
    expect(get.body.rules).toBe(updated);
  });

  it('rejects non-string and oversized rule payloads from an admin', async () => {
    const { app } = makeApp();
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');

    const notString = await admin.put('/api/rules').send({ rules: 42 });
    expect(notString.status).toBe(400);

    const tooBig = await admin.put('/api/rules').send({ rules: 'x'.repeat(20001) });
    expect(tooBig.status).toBe(400);
  });
});

describe('Landing page', () => {
  it('returns default landing content to anyone without auth', async () => {
    const { app } = makeApp();
    const res = await request(app).get('/api/landing');
    expect(res.status).toBe(200);
    expect(res.body.headline).toBe('Oakdale Mens Softball');
    expect(res.body.body).toMatch(/kerr park/i);
    expect(res.body.body).not.toMatch(/beer/i);
    expect(res.body.imageUrl).toBeNull();
    expect(res.body.countdownLabel).toBe('Opening Day');
    expect(res.body.countdownTarget).toBeNull();
    expect(res.body.effectiveCountdownTarget).toBeNull();
  });

  it('derives effectiveCountdownTarget from the earliest scheduled game', async () => {
    const { app } = makeApp();
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const gen = await admin.post('/api/schedule/generate').send({ startDate: '2026-05-06' });
    expect(gen.status).toBe(201);
    const first = gen.body[0];
    expect(first.date).toBe('2026-05-06');
    expect(first.time).toBe('6:00 PM');

    const res = await request(app).get('/api/landing');
    expect(res.status).toBe(200);
    expect(res.body.countdownTarget).toBeNull();
    expect(res.body.effectiveCountdownTarget).toBe('2026-05-06T18:00:00');
  });

  it('blocks anonymous landing edits', async () => {
    const { app } = makeApp();
    const res = await request(app).put('/api/landing').send({ headline: 'Hacked' });
    expect(res.status).toBe(401);
  });

  it('blocks a plain player from editing the landing page', async () => {
    const { app } = makeApp();
    const player = request.agent(app);
    await player.post('/api/auth/register').send({ email: 'm@b.com', name: 'M', password: 'longenough' });
    const res = await player.put('/api/landing').send({ headline: 'Player headline' });
    expect(res.status).toBe(403);
  });

  it('lets an admin update landing fields and reflects them on a subsequent read', async () => {
    const { app } = makeApp();
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const put = await admin.put('/api/landing').send({
      headline: 'Season opener week',
      body: 'Bring your gloves.\nSee you at Kerr Park.',
      countdownLabel: 'First pitch',
      countdownTarget: '2026-09-23T18:00:00',
    });
    expect(put.status).toBe(200);
    expect(put.body.headline).toBe('Season opener week');
    expect(put.body.body).toBe('Bring your gloves.\nSee you at Kerr Park.');
    expect(put.body.countdownLabel).toBe('First pitch');
    expect(put.body.countdownTarget).toBe('2026-09-23T18:00:00');
    expect(put.body.effectiveCountdownTarget).toBe('2026-09-23T18:00:00');

    const get = await request(app).get('/api/landing');
    expect(get.status).toBe(200);
    expect(get.body.headline).toBe('Season opener week');
    expect(get.body.body).toBe('Bring your gloves.\nSee you at Kerr Park.');
    expect(get.body.countdownLabel).toBe('First pitch');
    expect(get.body.countdownTarget).toBe('2026-09-23T18:00:00');
    expect(get.body.effectiveCountdownTarget).toBe('2026-09-23T18:00:00');
  });

  it('rejects an invalid banner image or unparseable countdownTarget', async () => {
    const { app } = makeApp();
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');

    const badImage = await admin.put('/api/landing').send({ imageUrl: 'https://example.com/banner.png' });
    expect(badImage.status).toBe(400);

    const huge = await admin.put('/api/landing').send({
      imageUrl: `data:image/jpeg;base64,${'a'.repeat(800001)}`,
    });
    expect(huge.status).toBe(400);

    const badDate = await admin.put('/api/landing').send({ countdownTarget: 'not-a-date' });
    expect(badDate.status).toBe(400);
  });
});

describe('Color scheme', () => {
  it('returns the ballpark theme to anyone without auth', async () => {
    const { app } = makeApp();
    const res = await request(app).get('/api/theme');
    expect(res.status).toBe(200);
    expect(res.body.id).toBe('ballpark');
    expect(res.body.navy).toBe('#0e2a1c');
    expect(res.body.accent).toBe('#1f7a45');
    expect(res.body.onAccent).toBe('#ffffff');
    expect(res.body.presets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'ballpark', label: 'Ballpark' }),
        expect.objectContaining({ id: 'liberty', label: 'Navy and gold' }),
        expect.objectContaining({ id: 'night', label: 'Night game' }),
        expect.objectContaining({ id: 'grass', label: 'Grass field' }),
        expect.objectContaining({ id: 'clay', label: 'Infield clay' }),
      ]),
    );
  });

  it('blocks anonymous and player theme edits', async () => {
    const { app } = makeApp();
    const anon = await request(app).put('/api/theme').send({ id: 'night' });
    expect(anon.status).toBe(401);

    const player = request.agent(app);
    await player.post('/api/auth/register').send({ email: 'm@b.com', name: 'M', password: 'longenough' });
    const res = await player.put('/api/theme').send({ id: 'night' });
    expect(res.status).toBe(403);
  });

  it('lets an admin switch to a preset and reflects it on a subsequent public read', async () => {
    const { app } = makeApp();
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const put = await admin.put('/api/theme').send({ id: 'liberty' });
    expect(put.status).toBe(200);
    expect(put.body.id).toBe('liberty');
    expect(put.body.navy).toBe('#1d3557');

    const get = await request(app).get('/api/theme');
    expect(get.status).toBe(200);
    expect(get.body.id).toBe('liberty');
    expect(get.body.navy).toBe('#1d3557');
    expect(get.body.heading).toBe('#1d3557');
    expect(get.body.accent).toBe('#f2a900');
  });

  it('lets an admin save a custom primary and accent', async () => {
    const { app } = makeApp();
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const put = await admin.put('/api/theme').send({ id: 'custom', primary: '#112233', accent: '#ffcc00' });
    expect(put.status).toBe(200);
    expect(put.body.id).toBe('custom');
    expect(put.body.navy).toBe('#112233');
    expect(put.body.accent).toBe('#ffcc00');
    expect(put.body.primary).toBe('#112233');
  });

  it('rejects an unknown theme id or a custom theme without hex colors', async () => {
    const { app } = makeApp();
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');

    const badId = await admin.put('/api/theme').send({ id: 'neon' });
    expect(badId.status).toBe(400);

    const badCustom = await admin.put('/api/theme').send({ id: 'custom', primary: 'blue', accent: 'gold' });
    expect(badCustom.status).toBe(400);
  });
});

describe('LeagueStore role backfill and ensureUser', () => {
  it('maps legacy captain/member roles to manager/player when loading a data file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'oakdale-legacy-roles-'));
    const file = join(dir, 'league.json');
    writeFileSync(
      file,
      JSON.stringify({
        teams: [{ id: 'camp-boys', name: 'Camp Boys' }],
        players: [],
        games: [],
        users: [
          {
            id: 'u-cap',
            email: 'legacy.cap@oakdale.local',
            name: 'Old Captain',
            role: 'captain',
            teamId: 'camp-boys',
            passwordHash: 'scrypt$00$00',
            createdAt: '2026-01-01T00:00:00.000Z',
          },
          {
            id: 'u-mem',
            email: 'legacy.mem@oakdale.local',
            name: 'Old Member',
            role: 'member',
            teamId: null,
            passwordHash: 'scrypt$00$00',
            createdAt: '2026-01-01T00:00:00.000Z',
          },
          {
            id: 'u-adm',
            email: 'legacy.adm@oakdale.local',
            name: 'Old Admin',
            role: 'admin',
            teamId: null,
            passwordHash: 'scrypt$00$00',
            createdAt: '2026-01-01T00:00:00.000Z',
          },
        ],
        rules: 'legacy rules',
      }),
    );

    try {
      const store = new LeagueStore(file);
      expect(store.getUserByEmail('legacy.cap@oakdale.local')?.role).toBe('manager');
      expect(store.getUserByEmail('legacy.cap@oakdale.local')?.teamId).toBe('camp-boys');
      expect(store.getUserByEmail('legacy.mem@oakdale.local')?.role).toBe('player');
      expect(store.getUserByEmail('legacy.adm@oakdale.local')?.role).toBe('admin');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ensureUser creates a missing user and updates role/team on an existing one', () => {
    const store = new LeagueStore(null);
    const created = store.ensureUser({
      email: 'Mgr@B.com',
      name: 'Demo Manager',
      password: 'longenough',
      role: 'player',
      teamId: null,
    });
    expect(created.email).toBe('mgr@b.com');
    expect(created.role).toBe('player');
    expect(created.teamId).toBeNull();
    expect('passwordHash' in created).toBe(false);
    expect(store.getUserByEmail('mgr@b.com')?.passwordHash).toBeTruthy();

    const updated = store.ensureUser({
      email: 'mgr@b.com',
      name: 'Ignored Name',
      password: 'different-password-that-should-not-apply',
      role: 'manager',
      teamId: TEAM_OWN,
    });
    expect(updated.role).toBe('manager');
    expect(updated.teamId).toBe(TEAM_OWN);
    const stored = store.getUserByEmail('mgr@b.com')!;
    expect(stored.role).toBe('manager');
    expect(stored.teamId).toBe(TEAM_OWN);
    expect(stored.name).toBe('Demo Manager');
    expect(store.authenticate('mgr@b.com', 'longenough')).not.toBeNull();
    expect(store.authenticate('mgr@b.com', 'different-password-that-should-not-apply')).toBeNull();
  });
});

describe('seedDemoUsers create-only bootstrap', () => {
  const silentLog = { log: () => {}, warn: () => {} };
  const demoOpts = {
    managerEmail: 'manager@oakdale.local',
    managerName: 'Team Manager (demo)',
    managerPassword: 'ManagerTest2026',
    playerEmail: 'player@oakdale.local',
    playerName: 'Player (demo)',
    playerPassword: 'PlayerTest2026',
    log: silentLog,
  };

  it('creates a missing demo manager on the first team and a demo player with no team', () => {
    const store = new LeagueStore(null);
    const logs: string[] = [];
    const firstTeam = store.getTeams()[0];
    expect(firstTeam).toBeTruthy();

    const result = seedDemoUsers(store, {
      ...demoOpts,
      log: { log: (msg) => logs.push(String(msg)), warn: () => {} },
    });

    expect(result.managerCreated).toBe(true);
    expect(result.playerCreated).toBe(true);
    expect(logs.some((line) => line.includes(`Demo team manager assigned to ${firstTeam.name}`))).toBe(
      true,
    );

    const manager = store.getUserByEmail('manager@oakdale.local')!;
    expect(manager.role).toBe('manager');
    expect(manager.teamId).toBe(firstTeam.id);
    expect(manager.name).toBe('Team Manager (demo)');
    expect(store.authenticate('manager@oakdale.local', 'ManagerTest2026')).not.toBeNull();

    const player = store.getUserByEmail('player@oakdale.local')!;
    expect(player.role).toBe('player');
    expect(player.teamId).toBeNull();
    expect(player.name).toBe('Player (demo)');
    expect(store.authenticate('player@oakdale.local', 'PlayerTest2026')).not.toBeNull();
  });

  it('does not overwrite existing demo accounts on a second bootstrap (restart)', () => {
    const store = new LeagueStore(null);
    const firstTeam = store.getTeams()[0];
    const otherTeam = store.getTeams().find((t) => t.id !== firstTeam.id)!;
    expect(otherTeam).toBeTruthy();

    seedDemoUsers(store, demoOpts);

    const manager = store.getUserByEmail('manager@oakdale.local')!;
    store.setUserRole(manager.id, 'manager', otherTeam.id);
    store.updateProfile(manager.id, { name: 'Reassigned Manager' });

    const player = store.getUserByEmail('player@oakdale.local')!;
    store.setUserTeam(player.id, otherTeam.id);
    store.updateProfile(player.id, { name: 'Joined Player' });

    const assignmentLogs: string[] = [];
    const second = seedDemoUsers(store, {
      ...demoOpts,
      managerName: 'Would Clobber Manager Name',
      managerPassword: 'WouldClobberPassword',
      playerName: 'Would Clobber Player Name',
      playerPassword: 'WouldClobberPassword',
      log: { log: (msg) => assignmentLogs.push(String(msg)), warn: () => {} },
    });

    expect(second.managerCreated).toBe(false);
    expect(second.playerCreated).toBe(false);
    expect(assignmentLogs.some((line) => line.includes('Demo team manager assigned'))).toBe(false);

    const managerAfter = store.getUserByEmail('manager@oakdale.local')!;
    expect(managerAfter.role).toBe('manager');
    expect(managerAfter.teamId).toBe(otherTeam.id);
    expect(managerAfter.name).toBe('Reassigned Manager');
    expect(store.authenticate('manager@oakdale.local', 'ManagerTest2026')).not.toBeNull();
    expect(store.authenticate('manager@oakdale.local', 'WouldClobberPassword')).toBeNull();

    const playerAfter = store.getUserByEmail('player@oakdale.local')!;
    expect(playerAfter.role).toBe('player');
    expect(playerAfter.teamId).toBe(otherTeam.id);
    expect(playerAfter.name).toBe('Joined Player');
    expect(store.authenticate('player@oakdale.local', 'PlayerTest2026')).not.toBeNull();
    expect(store.authenticate('player@oakdale.local', 'WouldClobberPassword')).toBeNull();
  });

  it('creates only the missing demo account and leaves an existing one unchanged', () => {
    const store = new LeagueStore(null);
    store.registerUser({
      email: 'manager@oakdale.local',
      name: 'Existing Mgr',
      password: 'existing-password',
      role: 'player',
      teamId: null,
    });

    const result = seedDemoUsers(store, demoOpts);
    expect(result.managerCreated).toBe(false);
    expect(result.playerCreated).toBe(true);

    const manager = store.getUserByEmail('manager@oakdale.local')!;
    expect(manager.role).toBe('player');
    expect(manager.teamId).toBeNull();
    expect(manager.name).toBe('Existing Mgr');
    expect(store.authenticate('manager@oakdale.local', 'existing-password')).not.toBeNull();
    expect(store.authenticate('manager@oakdale.local', 'ManagerTest2026')).toBeNull();

    const player = store.getUserByEmail('player@oakdale.local')!;
    expect(player.role).toBe('player');
    expect(player.teamId).toBeNull();
  });
});

describe('LeagueStore SQLite persistence and JSON import', () => {
  it('persists data across LeagueStore instances on the same file DB', () => {
    const dir = mkdtempSync(join(tmpdir(), 'oakdale-sqlite-persist-'));
    try {
      const store = new LeagueStore(dir);
      const team = store.createTeam('Night Owls');
      store.addPlayer({ teamId: team.id, name: 'Sam', number: 9, position: 'P' });
      store.registerUser({ email: 'sam@oakdale.local', name: 'Sam', password: 'longenough' });
      store.setRules('Persisted rules');
      store.close();

      expect(existsSync(join(dir, 'league.db'))).toBe(true);

      const reopened = new LeagueStore(dir);
      expect(reopened.getTeam(team.id)?.name).toBe('Night Owls');
      expect(reopened.getRoster(team.id)).toEqual([
        expect.objectContaining({ name: 'Sam', number: 9, position: 'P' }),
      ]);
      expect(reopened.getUserByEmail('sam@oakdale.local')?.name).toBe('Sam');
      expect(reopened.getRules()).toBe('Persisted rules');
      expect(reopened.getTeams().map((t) => t.name)).toContain('Nothin but Dingers');
      reopened.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('upgrades leftover placeholder landing and rules to current league copy', () => {
    const dir = mkdtempSync(join(tmpdir(), 'oakdale-league-copy-'));
    try {
      const store = new LeagueStore(dir);
      store.setLanding({
        headline: 'Welcome to the Oakdale Mens Softball League',
        body: 'Season updates and announcements will appear here. TODO: add real content.',
      });
      store.setRules(
        "OAKDALE MEN'S SOFTBALL — OFFICIAL LEAGUE RULES (PLACEHOLDER)\n\n8. TODO: Replace this entire section with the real league rules before opening day.",
      );
      store.close();

      const reopened = new LeagueStore(dir);
      expect(reopened.getLanding().headline).toBe('Oakdale Mens Softball');
      expect(reopened.getLanding().body).toMatch(/kerr park/i);
      expect(reopened.getLanding().body).not.toMatch(/beer/i);
      expect(reopened.getRules()).toMatch(/league rules/i);
      expect(reopened.getRules()).not.toMatch(/beer/i);
      expect(reopened.getRules()).not.toMatch(/TODO: Replace this entire section/);
      reopened.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('replaces stored beer-league landing and rules with softball copy', () => {
    const dir = mkdtempSync(join(tmpdir(), 'oakdale-strip-beer-copy-'));
    try {
      const store = new LeagueStore(dir);
      store.setLanding({
        headline: 'Oakdale beer league softball',
        body: 'Wednesday nights at Kerr Park. Check in from Home, keep the live book if you are at the field, and tap beers for your dugout. Fifteen spots a team, two managers, one public scoreboard.',
      });
      store.setRules([
        "OAKDALE MEN'S SOFTBALL — BEER LEAGUE RULES",
        '',
        'We play rec softball. The record counts. So does the cooler.',
        '',
        '1. Ten in the field. Fifteen on the roster. Check in from Home if you are coming.',
        '2. First pitch is the listed time. Managers set the batting order the day before.',
        '3. Players on either team can keep the live book. One game, one scoreboard.',
        '4. Tap beers for the dugout that drank them. The tally is public and updates live.',
        '5. Home team brings a cooler. Visitors bring bats and a better excuse.',
        '6. Disputes stay at the field. If it is still unclear, the next batter hits.',
        '7. Rain, darkness, or an empty keg can end it after five if both managers agree.',
        '8. Free agency stays open until playoffs. Join a team from Home.',
        '9. Have fun, do not be a hero in the infield, and get your guy home.',
      ].join('\n'));
      store.close();

      const reopened = new LeagueStore(dir);
      expect(reopened.getLanding().headline).toBe('Oakdale Mens Softball');
      expect(reopened.getLanding().body).not.toMatch(/beer/i);
      expect(reopened.getRules()).not.toMatch(/beer/i);
      expect(reopened.getRules()).not.toMatch(/keg/i);
      reopened.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('imports a legacy league.json into SQLite and backfills captain/member roles', () => {
    const dir = mkdtempSync(join(tmpdir(), 'oakdale-sqlite-import-'));
    const jsonPath = join(dir, 'league.json');
    writeFileSync(
      jsonPath,
      JSON.stringify({
        teams: [{ id: 'legacy-squad', name: 'Legacy Squad' }],
        players: [{ id: 'p-1', teamId: 'legacy-squad', name: 'Imported Player', number: 3, position: 'SS' }],
        games: [
          {
            id: 'g-1',
            date: '2026-05-06',
            homeTeamId: 'legacy-squad',
            awayTeamId: 'legacy-squad',
            homeScore: 4,
            awayScore: 2,
            played: true,
            field: 'Field 1',
            time: '6:00 PM',
            location: 'Kerr Park',
            week: 1,
          },
        ],
        users: [
          {
            id: 'u-cap',
            email: 'legacy.cap@oakdale.local',
            name: 'Old Captain',
            role: 'captain',
            teamId: 'legacy-squad',
            passwordHash: 'scrypt$00$00',
            createdAt: '2026-01-01T00:00:00.000Z',
          },
          {
            id: 'u-mem',
            email: 'legacy.mem@oakdale.local',
            name: 'Old Member',
            role: 'member',
            teamId: null,
            passwordHash: 'scrypt$imported',
            createdAt: '2026-01-01T00:00:00.000Z',
          },
        ],
        rules: 'Imported league rules stay intact',
        pendingManagers: [{ email: 'soon@oakdale.local', teamId: 'legacy-squad' }],
      }),
    );

    try {
      const store = new LeagueStore(jsonPath);
      expect(store.getTeams()).toEqual([{ id: 'legacy-squad', name: 'Legacy Squad' }]);
      expect(store.getRoster('legacy-squad')[0]).toMatchObject({ name: 'Imported Player', number: 3 });
      expect(store.getUserByEmail('legacy.cap@oakdale.local')?.role).toBe('manager');
      expect(store.getUserByEmail('legacy.cap@oakdale.local')?.teamId).toBe('legacy-squad');
      expect(store.getUserByEmail('legacy.mem@oakdale.local')?.role).toBe('player');
      expect(store.getUserByEmail('legacy.mem@oakdale.local')?.passwordHash).toBe('scrypt$imported');
      expect(store.getRules()).toBe('Imported league rules stay intact');
      expect(store.listManagerAuthorizations()).toEqual([
        expect.objectContaining({
          email: 'legacy.cap@oakdale.local',
          teamId: 'legacy-squad',
          status: 'active',
        }),
      ]);
      expect(existsSync(join(dir, 'league.json.imported'))).toBe(true);
      expect(existsSync(jsonPath)).toBe(false);
      expect(existsSync(join(dir, 'league.db'))).toBe(true);
      store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Player team membership', () => {
  it('lets a player join with approval and leave; roster members are public-safe', async () => {
    const { app } = makeApp();
    const player = request.agent(app);
    const reg = await player
      .post('/api/auth/register')
      .send({ email: 'p@b.com', name: 'Pat', password: 'longenough' });
    expect(reg.status).toBe(201);

    await player.put('/api/auth/profile').send({
      name: 'Pat Shortstop',
      position: 'SS',
      number: 12,
      photoUrl: TINY_PNG,
    });

    const joinRequest = await player.post('/api/join-requests').send({ teamId: TEAM_OWN });
    expect(joinRequest.status).toBe(201);
    const commish = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const approved = await commish
      .post(`/api/join-requests/${joinRequest.body.id}/respond`)
      .send({ accept: true });
    expect(approved.status).toBe(200);
    const me = await player.get('/api/auth/me');
    const join = { body: me.body.user };
    expect(join.body.teamId).toBe(TEAM_OWN);
    expect(join.body.role).toBe('player');
    expect(join.body.passwordHash).toBeUndefined();

    const roster = await request(app).get(`/api/teams/${TEAM_OWN}/roster`);
    expect(roster.status).toBe(200);
    expect(Array.isArray(roster.body.roster)).toBe(true);
    expect(roster.body.members).toHaveLength(1);
    const member = roster.body.members[0];
    expect(member).toMatchObject({
      id: join.body.id,
      name: 'Pat Shortstop',
      number: 12,
      position: 'SS',
      photoUrl: TINY_PNG,
    });
    expect(member.email).toBeUndefined();
    expect(member.passwordHash).toBeUndefined();
    expect('email' in member).toBe(false);
    expect('passwordHash' in member).toBe(false);

    const leave = await player.put('/api/auth/team').send({ teamId: null });
    expect(leave.status).toBe(200);
    expect(leave.body.teamId).toBeNull();

    const after = await request(app).get(`/api/teams/${TEAM_OWN}/roster`);
    expect(after.body.members).toHaveLength(0);
  });

  it('rejects self-join from a manager or admin', async () => {
    const { app, store } = makeApp();
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const adminJoin = await admin.put('/api/auth/team').send({ teamId: TEAM_OWN });
    expect(adminJoin.status).toBe(400);
    expect(adminJoin.body.error).toMatch(/managed by the league/i);

    store.registerUser({ email: 'mgr@b.com', name: 'Mgr', password: 'longenough' });
    store.setUserRole(store.getUserByEmail('mgr@b.com')!.id, 'manager', TEAM_OWN);
    const manager = await loginAs(app, 'mgr@b.com', 'longenough');
    const mgrJoin = await manager.put('/api/auth/team').send({ teamId: TEAM_OTHER });
    expect(mgrJoin.status).toBe(400);
    expect(mgrJoin.body.error).toMatch(/play for the team they manage/i);
  });

  it('lets an admin assign a player to any team and clear it', async () => {
    const { app, store } = makeApp();
    store.registerUser({ email: 'p@b.com', name: 'Pat', password: 'longenough' });
    const playerId = store.getUserByEmail('p@b.com')!.id;
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');

    const assign = await admin.post(`/api/users/${playerId}/team`).send({ teamId: TEAM_OTHER });
    expect(assign.status).toBe(200);
    expect(assign.body.teamId).toBe(TEAM_OTHER);
    expect(assign.body.passwordHash).toBeUndefined();

    const roster = await request(app).get(`/api/teams/${TEAM_OTHER}/roster`);
    expect(roster.body.members.some((m: { id: string }) => m.id === playerId)).toBe(true);

    const other = await admin.post(`/api/users/${playerId}/team`).send({ teamId: TEAM_OWN });
    expect(other.status).toBe(200);
    expect(other.body.teamId).toBe(TEAM_OWN);

    const clear = await admin.post(`/api/users/${playerId}/team`).send({ teamId: null });
    expect(clear.status).toBe(200);
    expect(clear.body.teamId).toBeNull();
  });

  it('lets a manager assign and remove only on their own team', async () => {
    const { app, store } = makeApp();
    store.registerUser({ email: 'a@b.com', name: 'Amy', password: 'longenough' });
    store.registerUser({ email: 'b@b.com', name: 'Ben', password: 'longenough' });
    const amy = store.getUserByEmail('a@b.com')!;
    const ben = store.getUserByEmail('b@b.com')!;
    store.registerUser({ email: 'mgr@b.com', name: 'Mgr', password: 'longenough' });
    store.setUserRole(store.getUserByEmail('mgr@b.com')!.id, 'manager', TEAM_OWN);

    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    await admin.post(`/api/users/${ben.id}/team`).send({ teamId: TEAM_OTHER });

    const manager = await loginAs(app, 'mgr@b.com', 'longenough');

    const own = await manager.post(`/api/users/${amy.id}/team`).send({ teamId: TEAM_OWN });
    expect(own.status).toBe(200);
    expect(own.body.teamId).toBe(TEAM_OWN);

    const other = await manager.post(`/api/users/${amy.id}/team`).send({ teamId: TEAM_OTHER });
    expect(other.status).toBe(403);

    const removeOwn = await manager.post(`/api/users/${amy.id}/team`).send({ teamId: null });
    expect(removeOwn.status).toBe(200);
    expect(removeOwn.body.teamId).toBeNull();

    const removeOther = await manager.post(`/api/users/${ben.id}/team`).send({ teamId: null });
    expect(removeOther.status).toBe(403);

    const poach = await manager.post(`/api/users/${ben.id}/team`).send({ teamId: TEAM_OWN });
    expect(poach.status).toBe(403);
    expect(poach.body.error).toMatch(/free agents/i);
  });

  it('closes player join and manager free-agent pickup when playoffs begin', async () => {
    const { app, store } = makeApp();
    store.generateSchedule({ startDate: addUtcDays(utcToday(), -1), weeks: 1 });
    expect(store.isFreeAgencyOpen()).toBe(false);

    const player = request.agent(app);
    await player.post('/api/auth/register').send({ email: 'p@b.com', name: 'Pat', password: 'longenough' });
    const join = await player.post('/api/join-requests').send({ teamId: TEAM_OWN });
    expect(join.status).toBe(400);
    expect(join.body.error).toMatch(/playoffs/i);

    store.registerUser({ email: 'fa@b.com', name: 'Free', password: 'longenough' });
    const faId = store.getUserByEmail('fa@b.com')!.id;
    store.registerUser({ email: 'mgr@b.com', name: 'Mgr', password: 'longenough' });
    store.setUserRole(store.getUserByEmail('mgr@b.com')!.id, 'manager', TEAM_OWN);
    const manager = await loginAs(app, 'mgr@b.com', 'longenough');
    const pickup = await manager.post(`/api/users/${faId}/team`).send({ teamId: TEAM_OWN });
    expect(pickup.status).toBe(400);
    expect(pickup.body.error).toMatch(/playoffs/i);

    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const assign = await admin.post(`/api/users/${faId}/team`).send({ teamId: TEAM_OWN });
    expect(assign.status).toBe(200);
    expect(assign.body.teamId).toBe(TEAM_OWN);

    const patId = store.getUserByEmail('p@b.com')!.id;
    await admin.post(`/api/users/${patId}/team`).send({ teamId: TEAM_OWN });
    const leave = await player.put('/api/auth/team').send({ teamId: null });
    expect(leave.status).toBe(400);

    const remove = await manager.post(`/api/users/${faId}/team`).send({ teamId: null });
    expect(remove.status).toBe(200);
    expect(remove.body.teamId).toBeNull();
  });

  it('marks a team full lineup after 10 check-ins', () => {
    const { store } = makeApp();
    store.generateSchedule({ startDate: utcToday(), weeks: 1 });
    const week = store.getCurrentWeek()!.week;
    for (let i = 0; i < 10; i += 1) {
      const user = store.registerUser({
        email: `full${i}@b.com`,
        name: `Full ${i}`,
        password: 'longenough',
      });
      store.setUserTeam(user.id, TEAM_OWN);
      store.setCheckIn(user.id, week, 'in');
    }
    const row = store.getTeamBoard().teams.find((t) => t.id === TEAM_OWN);
    expect(row?.lineupStatus).toBe('full_lineup');
    expect(row?.checkedInCount).toBe(10);
  });

  it('rejects assigning a non-player and anonymous assignment', async () => {
    const { app, store } = makeApp();
    store.registerUser({ email: 'mgr@b.com', name: 'Mgr', password: 'longenough' });
    const managerId = store.setUserRole(store.getUserByEmail('mgr@b.com')!.id, 'manager', TEAM_OWN).id;
    const adminId = store.getUserByEmail('admin@oakdale.local')!.id;

    const anon = await request(app).post(`/api/users/${adminId}/team`).send({ teamId: TEAM_OWN });
    expect(anon.status).toBe(401);

    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const asAdmin = await admin.post(`/api/users/${adminId}/team`).send({ teamId: TEAM_OWN });
    expect([400, 403]).toContain(asAdmin.status);

    const asManager = await admin.post(`/api/users/${managerId}/team`).send({ teamId: TEAM_OWN });
    expect(asManager.status).toBe(400);
    expect(asManager.body.error).toMatch(/play for the team they manage/i);
  });

  it('lists player accounts for admin/manager and blocks players and anonymous callers', async () => {
    const { app, store } = makeApp();
    store.registerUser({ email: 'p@b.com', name: 'Pat Player', password: 'longenough' });
    store.registerUser({ email: 'mgr@b.com', name: 'Mgr', password: 'longenough' });
    store.setUserRole(store.getUserByEmail('mgr@b.com')!.id, 'manager', TEAM_OWN);

    const anon = await request(app).get('/api/members');
    expect(anon.status).toBe(401);

    const player = await loginAs(app, 'p@b.com', 'longenough');
    const playerList = await player.get('/api/members');
    expect(playerList.status).toBe(403);

    const manager = await loginAs(app, 'mgr@b.com', 'longenough');
    const managerList = await manager.get('/api/members');
    expect(managerList.status).toBe(200);
    expect(Array.isArray(managerList.body)).toBe(true);
    expect(managerList.body.some((m: { name: string }) => m.name === 'Pat Player')).toBe(true);
    for (const row of managerList.body) {
      expect(row).toHaveProperty('id');
      expect(row).toHaveProperty('name');
      expect(row).toHaveProperty('teamId');
      expect(row.email).toBeUndefined();
      expect('email' in row).toBe(false);
    }

    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const adminList = await admin.get('/api/members');
    expect(adminList.status).toBe(200);
  });
});

describe('Manager email authorizations', () => {
  it('keeps signup as a player even if that email was previously invited', async () => {
    const { app, store } = makeApp();
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');

    const post = await admin
      .post('/api/manager-emails')
      .send({ emails: 'NewMgr@oakdale.local', teamId: TEAM_OTHER });
    expect(post.status).toBe(200);
    expect(post.body.skipped).toEqual(['newmgr@oakdale.local']);
    expect(post.body.promoted).toEqual([]);
    expect(store.listManagerAuthorizations().some((r) => r.email === 'newmgr@oakdale.local')).toBe(false);

    const agent = request.agent(app);
    const reg = await agent.post('/api/auth/register').send({
      email: 'NewMgr@oakdale.local',
      name: 'New Manager',
      password: 'longenough',
    });
    expect(reg.status).toBe(201);
    expect(reg.body.role).toBe('player');
    expect(reg.body.teamId).toBeNull();

    const promote = await admin
      .post('/api/manager-emails')
      .send({ emails: 'NewMgr@oakdale.local', teamId: TEAM_OTHER });
    expect(promote.status).toBe(200);
    expect(promote.body.promoted).toEqual(['newmgr@oakdale.local']);
    expect(store.getUserByEmail('newmgr@oakdale.local')?.role).toBe('manager');
    expect(store.getUserByEmail('newmgr@oakdale.local')?.teamId).toBe(TEAM_OTHER);
  });

  it('promotes an existing player account to manager', async () => {
    const { app, store } = makeApp();
    store.registerUser({ email: 'already@oakdale.local', name: 'Already', password: 'longenough' });
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');

    const post = await admin
      .post('/api/manager-emails')
      .send({ emails: 'already@oakdale.local', teamId: TEAM_OWN });
    expect(post.status).toBe(200);
    expect(post.body.promoted).toEqual(['already@oakdale.local']);
    expect(post.body.skipped).toEqual([]);

    const user = store.getUserByEmail('already@oakdale.local')!;
    expect(user.role).toBe('manager');
    expect(user.teamId).toBe(TEAM_OWN);

    const listed = await admin.get('/api/manager-emails');
    const row = listed.body.find((r: { email: string }) => r.email === 'already@oakdale.local');
    expect(row).toMatchObject({ status: 'active', teamId: TEAM_OWN, teamName: 'Nothin but Dingers' });
  });

  it('skips unknown emails and only promotes existing players', async () => {
    const { app, store } = makeApp();
    store.registerUser({ email: 'one@oakdale.local', name: 'One', password: 'longenough' });
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');

    const post = await admin.post('/api/manager-emails').send({
      emails: 'one@oakdale.local, two@oakdale.local\nthree@oakdale.local',
      teamId: TEAM_OTHER,
    });
    expect(post.status).toBe(200);
    expect(post.body.promoted).toEqual(['one@oakdale.local']);
    expect(post.body.skipped.sort()).toEqual(['three@oakdale.local', 'two@oakdale.local']);

    const listed = await admin.get('/api/manager-emails');
    const emails = listed.body
      .filter((r: { email: string }) =>
        ['one@oakdale.local', 'two@oakdale.local', 'three@oakdale.local'].includes(r.email),
      )
      .map((r: { email: string; status: string }) => `${r.email}:${r.status}`)
      .sort();
    expect(emails).toEqual(['one@oakdale.local:active']);
  });

  it('refuses to promote anyone to admin', async () => {
    const { app, store } = makeApp();
    store.registerUser({ email: 'player.only@oakdale.local', name: 'Pat', password: 'longenough' });
    const playerId = store.getUserByEmail('player.only@oakdale.local')!.id;
    const adminUser = store.getUserByEmail('admin@oakdale.local')!;
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');

    const asAdmin = await admin.post(`/api/users/${playerId}/role`).send({ role: 'admin' });
    expect(asAdmin.status).toBe(400);
    expect(asAdmin.body.error).toMatch(/admin access cannot be granted/i);
    expect(store.getUserByEmail('player.only@oakdale.local')?.role).toBe('player');

    expect(() => store.setUserRole(playerId, 'admin')).toThrow(/admin access cannot be granted/i);
    expect(() => store.setUserRole(adminUser.id, 'manager', TEAM_OWN)).toThrow(
      /promoted from a player account/i,
    );
    expect(store.getUserByEmail('admin@oakdale.local')?.role).toBe('admin');
  });

  it('DELETE demotes an active manager while keeping teamId', async () => {
    const { app, store } = makeApp();
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');

    store.registerUser({ email: 'active.mgr@oakdale.local', name: 'Active', password: 'longenough' });
    await admin.post('/api/manager-emails').send({ emails: 'active.mgr@oakdale.local', teamId: TEAM_OWN });
    expect(store.getUserByEmail('active.mgr@oakdale.local')?.role).toBe('manager');
    expect(store.getUserByEmail('active.mgr@oakdale.local')?.teamId).toBe(TEAM_OWN);

    const dropActive = await admin.delete(`/api/manager-emails/${encodeURIComponent('active.mgr@oakdale.local')}`);
    expect(dropActive.status).toBe(200);
    const demoted = store.getUserByEmail('active.mgr@oakdale.local')!;
    expect(demoted.role).toBe('player');
    expect(demoted.teamId).toBe(TEAM_OWN);

    const afterActive = await admin.get('/api/manager-emails');
    expect(afterActive.body.some((r: { email: string }) => r.email === 'active.mgr@oakdale.local')).toBe(false);
  });

  it('restricts manager-emails endpoints to admins', async () => {
    const { app, store } = makeApp();
    store.registerUser({ email: 'mgr@b.com', name: 'Mgr', password: 'longenough' });
    store.setUserRole(store.getUserByEmail('mgr@b.com')!.id, 'manager', TEAM_OWN);

    const anonGet = await request(app).get('/api/manager-emails');
    expect(anonGet.status).toBe(401);
    const anonPost = await request(app).post('/api/manager-emails').send({ emails: 'x@y.com', teamId: TEAM_OWN });
    expect(anonPost.status).toBe(401);
    const anonDel = await request(app).delete('/api/manager-emails/x%40y.com');
    expect(anonDel.status).toBe(401);

    const player = request.agent(app);
    await player.post('/api/auth/register').send({ email: 'p@b.com', name: 'P', password: 'longenough' });
    expect((await player.get('/api/manager-emails')).status).toBe(403);
    expect((await player.post('/api/manager-emails').send({ emails: 'x@y.com', teamId: TEAM_OWN })).status).toBe(403);
    expect((await player.delete('/api/manager-emails/x%40y.com')).status).toBe(403);

    const manager = await loginAs(app, 'mgr@b.com', 'longenough');
    expect((await manager.get('/api/manager-emails')).status).toBe(403);
    expect((await manager.post('/api/manager-emails').send({ emails: 'x@y.com', teamId: TEAM_OWN })).status).toBe(403);
    expect((await manager.delete('/api/manager-emails/x%40y.com')).status).toBe(403);
  });

  it('includes the team manager on the roster with isManager true and no email', async () => {
    const { app, store } = makeApp();
    store.registerUser({ email: 'mgr@b.com', name: 'Mgr Player', password: 'longenough' });
    const mgr = store.getUserByEmail('mgr@b.com')!;
    store.setUserRole(mgr.id, 'manager', TEAM_OWN);
    store.updateProfile(mgr.id, { name: 'Mgr Player', position: 'P', number: 7 });

    store.registerUser({ email: 'p@b.com', name: 'Pat', password: 'longenough' });
    store.setUserTeam(store.getUserByEmail('p@b.com')!.id, TEAM_OWN);

    const roster = await request(app).get(`/api/teams/${TEAM_OWN}/roster`);
    expect(roster.status).toBe(200);
    expect(roster.body.manager).toEqual({ name: 'Mgr Player', onRoster: true });
    expect(roster.body.managers).toEqual([{ name: 'Mgr Player', onRoster: true }]);
    expect(roster.body.managerSpots).toBe(2);
    expect(roster.body.members).toHaveLength(2);
    const managerRow = roster.body.members[0];
    expect(managerRow).toMatchObject({
      id: mgr.id,
      name: 'Mgr Player',
      number: 7,
      position: 'P',
      isManager: true,
    });
    expect(managerRow.email).toBeUndefined();
    expect('email' in managerRow).toBe(false);
    expect(managerRow.passwordHash).toBeUndefined();
    expect(roster.body.members[1]).toMatchObject({ name: 'Pat', isManager: false });
  });

  it('keeps a manager-only account off the roster, attendance, and lineup', async () => {
    const { app, store } = makeApp();
    store.registerUser({ email: 'coach.only@b.com', name: 'Coach Only', password: 'longenough' });
    const coach = store.getUserByEmail('coach.only@b.com')!;
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const assign = await admin
      .post(`/api/users/${coach.id}/role`)
      .send({ role: 'manager', teamId: TEAM_OWN, onRoster: false });
    expect(assign.status).toBe(200);
    expect(assign.body.onRoster).toBe(false);

    store.registerUser({ email: 'p.only@b.com', name: 'Pat Plays', password: 'longenough' });
    store.setUserTeam(store.getUserByEmail('p.only@b.com')!.id, TEAM_OWN);

    const roster = await request(app).get(`/api/teams/${TEAM_OWN}/roster`);
    expect(roster.status).toBe(200);
    expect(roster.body.manager).toEqual({ name: 'Coach Only', onRoster: false });
    expect(roster.body.members.map((m: { name: string }) => m.name)).toEqual(['Pat Plays']);

    store.generateSchedule({ startDate: utcToday(), weeks: 2 });
    expect(store.getTeamAttendance(TEAM_OWN, 1)).toEqual({ in: 0, out: 0, none: 1, total: 1 });
    expect(store.listLineupCandidates(TEAM_OWN).map((p) => p.name)).toEqual(['Pat Plays']);

    const coachAgent = await loginAs(app, 'coach.only@b.com', 'longenough');
    const check = await coachAgent.post('/api/checkin').send({ week: 1, status: 'in' });
    expect(check.status).toBe(400);
    expect(check.body.error).toMatch(/not on the roster/i);
  });

  it('moves a playing manager onto the team they manage, not their previous player team', async () => {
    const { app, store } = makeApp();
    store.registerUser({ email: 'pat.mgr@b.com', name: 'Pat Moves', password: 'longenough' });
    const pat = store.getUserByEmail('pat.mgr@b.com')!;
    store.setUserTeam(pat.id, TEAM_OTHER);

    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const assign = await admin
      .post(`/api/users/${pat.id}/role`)
      .send({ role: 'manager', teamId: TEAM_OWN });
    expect(assign.status).toBe(200);
    expect(assign.body.role).toBe('manager');
    expect(assign.body.teamId).toBe(TEAM_OWN);
    expect(assign.body.onRoster).toBe(true);

    const own = await request(app).get(`/api/teams/${TEAM_OWN}/roster`);
    expect(own.body.members.map((m: { name: string }) => m.name)).toEqual(['Pat Moves']);
    expect(own.body.manager).toEqual({ name: 'Pat Moves', onRoster: true });

    const other = await request(app).get(`/api/teams/${TEAM_OTHER}/roster`);
    expect(other.body.members.map((m: { name: string }) => m.name)).toEqual([]);
    expect(other.body.manager).toBeNull();

    const steal = await admin.post(`/api/users/${pat.id}/team`).send({ teamId: TEAM_OTHER });
    expect(steal.status).toBe(400);
    expect(steal.body.error).toMatch(/play for the team they manage/i);
  });

  it('lets a team have two managers and both can keep score; a third is rejected', async () => {
    const { app, store } = makeApp();
    store.generateSchedule({ startDate: utcToday(), weeks: 1 });
    const games = store.getSchedule();
    const ownGame = games.find((g) => g.homeTeamId === TEAM_OWN || g.awayTeamId === TEAM_OWN)!;

    store.registerUser({ email: 'mgr1@b.com', name: 'First Mgr', password: 'longenough' });
    store.registerUser({ email: 'mgr2@b.com', name: 'Backup Mgr', password: 'longenough' });
    store.registerUser({ email: 'mgr3@b.com', name: 'Third Mgr', password: 'longenough' });
    store.setUserRole(store.getUserByEmail('mgr1@b.com')!.id, 'manager', TEAM_OWN);
    store.setUserRole(store.getUserByEmail('mgr2@b.com')!.id, 'manager', TEAM_OWN);
    expect(() => store.setUserRole(store.getUserByEmail('mgr3@b.com')!.id, 'manager', TEAM_OWN)).toThrow(
      /already has 2 managers/i,
    );

    const roster = await request(app).get(`/api/teams/${TEAM_OWN}/roster`);
    expect(roster.body.managers).toEqual([
      { name: 'First Mgr', onRoster: true },
      { name: 'Backup Mgr', onRoster: true },
    ]);
    expect(roster.body.managerSpots).toBe(2);

    const board = await request(app).get('/api/team-board');
    const own = board.body.teams.find((t: { id: string }) => t.id === TEAM_OWN);
    expect(own.managers).toHaveLength(2);
    expect(board.body.managerSpots).toBe(2);

    const backup = await loginAs(app, 'mgr2@b.com', 'longenough');
    const ownStart = await backup.post(`/api/games/${ownGame.id}/scorelog/start`);
    expect(ownStart.body.error ?? '').not.toMatch(/only keep score for your own games/i);
    const otherGame = games.find((g) => g.homeTeamId !== TEAM_OWN && g.awayTeamId !== TEAM_OWN);
    if (otherGame) {
      const otherStart = await backup.post(`/api/games/${otherGame.id}/scorelog/start`);
      expect(otherStart.status).toBe(403);
      expect(otherStart.body.error).toMatch(/own team/i);
    }

    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const overflow = await admin.post('/api/manager-emails').send({
      emails: 'mgr3@b.com',
      teamId: TEAM_OWN,
    });
    expect(overflow.status).toBe(200);
    expect(overflow.body.promoted).toEqual([]);
    expect(overflow.body.skipped).toEqual(['mgr3@b.com']);
  });
});

describe('Weekly check-in', () => {
  it('getCurrentWeek is week 1 before the season, that week on a game date, last week after, and null with no games', () => {
    const today = utcToday();

    const empty = makeApp().store;
    expect(empty.getCurrentWeek()).toBeNull();

    const before = makeApp().store;
    const opener = addUtcDays(today, 14);
    before.generateSchedule({ startDate: opener, weeks: 3 });
    expect(before.getCurrentWeek()).toEqual({ week: 1, date: opener });

    const onDate = makeApp().store;
    onDate.generateSchedule({ startDate: today, weeks: 3 });
    expect(onDate.getCurrentWeek()).toEqual({ week: 1, date: today });

    const mid = makeApp().store;
    mid.generateSchedule({ startDate: addUtcDays(today, -7), weeks: 3 });
    expect(mid.getCurrentWeek()).toEqual({ week: 2, date: today });

    const after = makeApp().store;
    after.generateSchedule({ startDate: addUtcDays(today, -28), weeks: 3 });
    const last = after.getCurrentWeek();
    expect(last?.week).toBe(3);
    expect(last?.date).toBe(addUtcDays(today, -14));
  });

  it('flips the current week Thursday at 12:01 AM Pacific so Wednesday night stays up', () => {
    const { store } = makeApp();
    store.generateSchedule({ startDate: '2026-05-06', weeks: 2 });
    expect(store.getCurrentWeek(new Date('2026-05-07T06:59:00.000Z'))).toEqual({
      week: 1,
      date: '2026-05-06',
    });
    expect(store.getCurrentWeek(new Date('2026-05-07T07:00:00.000Z'))).toEqual({
      week: 1,
      date: '2026-05-06',
    });
    expect(store.getCurrentWeek(new Date('2026-05-07T07:01:00.000Z'))).toEqual({
      week: 2,
      date: '2026-05-13',
    });
  });

  it('GET /api/current-week is public and returns the store result', async () => {
    const { app, store } = makeApp();
    const empty = await request(app).get('/api/current-week');
    expect(empty.status).toBe(200);
    expect(empty.body).toBeNull();

    store.generateSchedule({ startDate: utcToday(), weeks: 2 });
    const res = await request(app).get('/api/current-week');
    expect(res.status).toBe(200);
    expect(res.body).toEqual(store.getCurrentWeek());
  });

  it('lets a player on a team set in/out and clear a check-in', () => {
    const { store } = makeApp();
    store.generateSchedule({ startDate: utcToday(), weeks: 3 });
    const player = store.registerUser({ email: 'p@b.com', name: 'Pat', password: 'longenough' });
    store.setUserTeam(player.id, TEAM_OWN);

    expect(store.setCheckIn(player.id, 1, 'in')).toBe('in');
    expect(store.getCheckInsForWeek(1).get(player.id)).toBe('in');
    expect(store.setCheckIn(player.id, 1, 'out')).toBe('out');
    expect(store.getCheckInsForWeek(1).get(player.id)).toBe('out');
    expect(store.setCheckIn(player.id, 1, null)).toBeNull();
    expect(store.getCheckInsForWeek(1).has(player.id)).toBe(false);
  });

  it('rejects check-in from a user with no team and an invalid week', () => {
    const { store } = makeApp();
    store.generateSchedule({ startDate: utcToday(), weeks: 3 });
    const admin = store.getUserByEmail('admin@oakdale.local')!;
    expect(admin.teamId).toBeNull();
    expect(() => store.setCheckIn(admin.id, 1, 'in')).toThrow(/on a team/i);

    const player = store.registerUser({ email: 'p@b.com', name: 'Pat', password: 'longenough' });
    expect(() => store.setCheckIn(player.id, 1, 'in')).toThrow(/on a team/i);

    store.setUserTeam(player.id, TEAM_OWN);
    expect(() => store.setCheckIn(player.id, 99, 'in')).toThrow(/scheduled week/i);
    expect(() => store.setCheckIn('missing-user', 1, 'in')).toThrow(/unknown user/i);
  });

  it('POST /api/checkin is 401 unauthenticated, 400 without a team or for a bad week', async () => {
    const { app, store } = makeApp();
    store.generateSchedule({ startDate: utcToday(), weeks: 3 });
    const current = store.getCurrentWeek()!;

    const anon = await request(app).post('/api/checkin').send({ week: current.week, status: 'in' });
    expect(anon.status).toBe(401);

    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const adminPost = await admin.post('/api/checkin').send({ week: current.week, status: 'in' });
    expect(adminPost.status).toBe(400);
    expect(adminPost.body.error).toMatch(/on a team/i);

    const player = request.agent(app);
    await player.post('/api/auth/register').send({ email: 'p@b.com', name: 'Pat', password: 'longenough' });
    const noTeam = await player.post('/api/checkin').send({ week: current.week, status: 'in' });
    expect(noTeam.status).toBe(400);

    store.setUserTeam(store.getUserByEmail('p@b.com')!.id, TEAM_OWN);
    const badWeek = await player.post('/api/checkin').send({ week: 99, status: 'in' });
    expect(badWeek.status).toBe(400);

    const ok = await player.post('/api/checkin').send({ week: current.week, status: 'in' });
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ ok: true, week: current.week, status: 'in' });

    const gone = await player.post('/api/checkin').send({ week: current.week, status: null });
    expect(gone.status).toBe(200);
    expect(gone.body).toEqual({ ok: true, week: current.week, status: null });
  });

  it('roster members reflect the current-week check-in and not other weeks', async () => {
    const { app, store } = makeApp();
    store.generateSchedule({ startDate: utcToday(), weeks: 3 });
    const current = store.getCurrentWeek()!;
    expect(current.week).toBe(1);

    const player = request.agent(app);
    const reg = await player
      .post('/api/auth/register')
      .send({ email: 'p@b.com', name: 'Pat', password: 'longenough' });
    store.setUserTeam(store.getUserByEmail('p@b.com')!.id, TEAM_OWN);

    const otherWeek = current.week + 1;
    await player.post('/api/checkin').send({ week: otherWeek, status: 'out' });

    let roster = await player.get(`/api/teams/${TEAM_OWN}/roster`);
    expect(roster.status).toBe(200);
    expect(roster.body.currentWeek).toEqual(current);
    let member = roster.body.members.find((m: { id: string }) => m.id === reg.body.id);
    expect(member.checkIn).toBeNull();

    await player.post('/api/checkin').send({ week: current.week, status: 'in' });
    roster = await player.get(`/api/teams/${TEAM_OWN}/roster`);
    member = roster.body.members.find((m: { id: string }) => m.id === reg.body.id);
    expect(member.checkIn).toBe('in');

    // Visitors see the team but not who is coming.
    const visitor = await request(app).get(`/api/teams/${TEAM_OWN}/roster`);
    expect(visitor.body.members.find((m: { id: string }) => m.id === reg.body.id).checkIn).toBeNull();

    await player.post('/api/checkin').send({ week: current.week, status: null });
    roster = await player.get(`/api/teams/${TEAM_OWN}/roster`);
    member = roster.body.members.find((m: { id: string }) => m.id === reg.body.id);
    expect(member.checkIn).toBeNull();
  });

  it('GET /api/schedule includes per-week home/away attendance for account members', async () => {
    const { app, store } = makeApp();
    store.generateSchedule({ startDate: utcToday(), weeks: 3 });

    const emptyTeam = TEAM_OTHER;
    const emptyGame = store.getSchedule().find((g) => g.homeTeamId === emptyTeam || g.awayTeamId === emptyTeam)!;
    expect(emptyGame).toBeDefined();
    expect(store.getTeamAttendance(emptyTeam, emptyGame.week)).toEqual({ in: 0, out: 0, none: 0, total: 0 });

    const manager = store.registerUser({
      email: 'mgr-att@b.com',
      name: 'Mgr Att',
      password: 'longenough',
      role: 'manager',
      teamId: TEAM_OWN,
    });
    const player = store.registerUser({ email: 'p-att@b.com', name: 'Pat Att', password: 'longenough' });
    store.setUserTeam(player.id, TEAM_OWN);

    store.setCheckIn(player.id, 1, 'in');
    store.setCheckIn(manager.id, 1, 'out');

    expect(store.getTeamAttendance(TEAM_OWN, 1)).toEqual({ in: 1, out: 1, none: 0, total: 2 });
    expect(store.getTeamAttendance(TEAM_OWN, 2)).toEqual({ in: 0, out: 0, none: 2, total: 2 });

    const res = await request(app).get('/api/schedule');
    expect(res.status).toBe(200);
    expect(res.body.length).toBeGreaterThan(0);

    type AttGame = {
      week: number;
      homeTeamId: string;
      awayTeamId: string;
      homeAttendance: { in: number; out: number; none: number; total: number };
      awayAttendance: { in: number; out: number; none: number; total: number };
    };
    const games = res.body as AttGame[];

    const week1 = games.filter((g) => g.week === 1 && (g.homeTeamId === TEAM_OWN || g.awayTeamId === TEAM_OWN));
    expect(week1.length).toBeGreaterThan(0);
    for (const game of week1) {
      const mine = game.homeTeamId === TEAM_OWN ? game.homeAttendance : game.awayAttendance;
      expect(mine).toEqual({ in: 1, out: 1, none: 0, total: 2 });
    }

    const week2 = games.filter((g) => g.week === 2 && (g.homeTeamId === TEAM_OWN || g.awayTeamId === TEAM_OWN));
    expect(week2.length).toBeGreaterThan(0);
    for (const game of week2) {
      const mine = game.homeTeamId === TEAM_OWN ? game.homeAttendance : game.awayAttendance;
      expect(mine).toEqual({ in: 0, out: 0, none: 2, total: 2 });
    }

    const emptyOnSchedule = games.find((g) => g.homeTeamId === emptyTeam || g.awayTeamId === emptyTeam)!;
    const emptyAtt =
      emptyOnSchedule.homeTeamId === emptyTeam
        ? emptyOnSchedule.homeAttendance
        : emptyOnSchedule.awayAttendance;
    expect(emptyAtt.total).toBe(0);
  });

  it('POST /api/schedule/generate returns attendance fields and remains public to GET', async () => {
    const { app } = makeApp();
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const gen = await admin.post('/api/schedule/generate').send({ startDate: utcToday(), weeks: 2 });
    expect(gen.status).toBe(201);
    expect(gen.body.length).toBeGreaterThan(0);
    for (const game of gen.body) {
      expect(game.homeAttendance).toEqual({ in: 0, out: 0, none: 0, total: 0 });
      expect(game.awayAttendance).toEqual({ in: 0, out: 0, none: 0, total: 0 });
    }

    const anon = await request(app).get('/api/schedule');
    expect(anon.status).toBe(200);
    expect(anon.body).toHaveLength(gen.body.length);
    expect(anon.body[0].homeAttendance).toBeDefined();
    expect(anon.body[0].awayAttendance).toBeDefined();
  });
});

describe('Team group chat', () => {
  it('lets team members and admins post and read; blocks everyone else', async () => {
    const { app, store } = makeApp();

    store.registerUser({ email: 'own@b.com', name: 'Own Player', password: 'longenough' });
    store.setUserTeam(store.getUserByEmail('own@b.com')!.id, TEAM_OWN);
    store.registerUser({ email: 'other@b.com', name: 'Other Player', password: 'longenough' });
    store.setUserTeam(store.getUserByEmail('other@b.com')!.id, TEAM_OTHER);

    const anonGet = await request(app).get(`/api/teams/${TEAM_OWN}/messages`);
    expect(anonGet.status).toBe(401);
    const anonPost = await request(app).post(`/api/teams/${TEAM_OWN}/messages`).send({ text: 'hi' });
    expect(anonPost.status).toBe(401);

    const member = await loginAs(app, 'own@b.com', 'longenough');
    const empty = await member.post(`/api/teams/${TEAM_OWN}/messages`).send({ text: '   ' });
    expect(empty.status).toBe(400);

    const posted = await member.post(`/api/teams/${TEAM_OWN}/messages`).send({ text: '  See you at Kerr  ' });
    expect([200, 201]).toContain(posted.status);
    expect(posted.body.text).toBe('See you at Kerr');
    expect(posted.body.authorName).toBe('Own Player');
    expect(posted.body.userId).toBe(store.getUserByEmail('own@b.com')!.id);
    expect(posted.body.teamId).toBe(TEAM_OWN);

    const listed = await member.get(`/api/teams/${TEAM_OWN}/messages`);
    expect(listed.status).toBe(200);
    expect(listed.body).toHaveLength(1);
    expect(listed.body[0].text).toBe('See you at Kerr');
    expect(listed.body[0].authorName).toBe('Own Player');

    const outsider = await loginAs(app, 'other@b.com', 'longenough');
    const outsiderGet = await outsider.get(`/api/teams/${TEAM_OWN}/messages`);
    expect(outsiderGet.status).toBe(403);
    const outsiderPost = await outsider.post(`/api/teams/${TEAM_OWN}/messages`).send({ text: 'intruder' });
    expect(outsiderPost.status).toBe(403);

    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const adminGet = await admin.get(`/api/teams/${TEAM_OWN}/messages`);
    expect(adminGet.status).toBe(200);
    expect(adminGet.body).toHaveLength(1);
    const adminPost = await admin.post(`/api/teams/${TEAM_OTHER}/messages`).send({ text: 'Commissioner note' });
    expect([200, 201]).toContain(adminPost.status);
    expect(adminPost.body.authorName).toBe('Commish');
    const otherTeam = await admin.get(`/api/teams/${TEAM_OTHER}/messages`);
    expect(otherTeam.status).toBe(200);
    expect(otherTeam.body.map((m: { text: string }) => m.text)).toEqual(['Commissioner note']);

    const missing = await admin.get('/api/teams/no-such-team/messages');
    expect(missing.status).toBe(404);
    const missingPost = await admin.post('/api/teams/no-such-team/messages').send({ text: 'ghost' });
    expect(missingPost.status).toBe(404);
  });
});

describe('Admin test data simulation', () => {
  it('generateTestData seeds 15-man rosters, free agents, an 11-week season, and wipes only sim data', () => {
    const store = new LeagueStore(null);
    store.ensureAdmin('admin@oakdale.local', 'Commish', 'admin-password');
    seedDemoUsers(store);
    store.generateSchedule({ startDate: '2026-05-06' });
    const rulesBefore = store.getRules();
    const landingBefore = store.getLanding();
    const teamIds = store.getTeams().map((t) => t.id);

    const first = store.generateTestData();
    expect(first.alreadySeeded).toBe(false);
    expect(first.guestsCreated).toBe(127);
    expect(first.rosteredPlayers).toBe(119);
    expect(first.freeAgents).toBe(8);
    expect(first.checkIns).toBe(1309);
    expect(first.messages).toBeGreaterThanOrEqual(32);
    expect(first.messages).toBeLessThanOrEqual(56);
    expect(first.gamesPlayed).toBe(44);
    expect(first.invites).toBe(8);

    const guests = store
      .listUsers()
      .filter((u) => u.email.endsWith(SIM_EMAIL_DOMAIN))
      .sort((a, b) => Number(a.email.replace(/\D/g, '')) - Number(b.email.replace(/\D/g, '')));
    expect(guests).toHaveLength(127);
    expect(guests.every((u) => u.role === 'player')).toBe(true);
    expect(guests.map((u) => u.email)).toEqual(
      Array.from({ length: 127 }, (_, i) => `guest${i + 1}${SIM_EMAIL_DOMAIN}`),
    );
    expect(new Set(guests.map((u) => u.name)).size).toBe(127);
    expect(guests.every((u) => u.position && u.number && u.skillLevel)).toBe(true);
    expect(guests.some((u) => u.sharePhone && u.phone)).toBe(true);
    expect(guests.some((u) => u.waiverStatus === 'pending')).toBe(true);
    expect(guests.some((u) => u.waiverStatus === 'approved')).toBe(true);
    expect(guests.some((u) => u.waiverStatus === 'rejected')).toBe(true);
    expect(guests.filter((u) => !u.teamId)).toHaveLength(8);

    const teams = store.getTeams();
    expect(teams).toHaveLength(8);
    for (let i = 0; i < teams.length; i++) {
      const members = store.getTeamMembers(teams[i].id);
      const guestMembers = members.filter((m) => m.id.startsWith('u-sim-guest-'));
      expect(members.length).toBe(15);
      expect(guestMembers.length + (members.length - guestMembers.length)).toBe(15);
      expect(guestMembers.every((m) => m.checkIn === 'in' || m.checkIn === 'out')).toBe(true);
      expect(guestMembers.filter((m) => m.checkIn === 'in')).toHaveLength(10);
      expect(guestMembers.filter((m) => m.checkIn === 'out')).toHaveLength(guestMembers.length - 10);
      const messages = store.getTeamMessages(teams[i].id);
      expect(messages.length).toBeGreaterThanOrEqual(4);
      expect(messages.length).toBeLessThanOrEqual(7);
    }

    const current = store.getCurrentWeek();
    expect(current).not.toBeNull();
    const checkIns = store.getCheckInsForWeek(current!.week);
    let inn = 0;
    let out = 0;
    for (const guest of guests.filter((g) => g.teamId)) {
      const status = checkIns.get(guest.id);
      if (status === 'in') inn += 1;
      else if (status === 'out') out += 1;
    }
    expect(inn).toBe(80);
    expect(out).toBe(39);

    const schedule = store.getSchedule();
    expect(schedule).toHaveLength(44);
    expect(new Set(schedule.map((g) => g.week)).size).toBe(11);
    expect(schedule.every((g) => g.played && g.homeScore !== null && g.awayScore !== null)).toBe(true);
    const sample = schedule[0];
    const homeLineup = store.getLineupSlots(sample.id, sample.homeTeamId);
    expect(homeLineup.saved).toBe(true);
    expect(homeLineup.slots).toHaveLength(10);
    const plays = store.listGamePlays(sample.id);
    expect(plays.length).toBeGreaterThan(20);
    expect(plays.some((p) => p.result === 'single' || p.result === 'double' || p.result === 'homer')).toBe(true);
    expect(plays.some((p) => p.result === 'out' || p.result === 'strikeout')).toBe(true);
    expect(plays.every((p) => p.inning && p.half)).toBe(true);

    const standings = store.getStandings();
    expect(standings.every((row) => row.gamesPlayed === 11)).toBe(true);
    const guestStats = store.getPlayerStats(guests[0].id);
    expect(guestStats.gamesPlayed).toBeGreaterThan(0);
    expect(guestStats.atBats).toBeGreaterThan(0);
    expect(guestStats.average).toMatch(/^\.?\d{3}$|^1\.000$/);
    expect(standings.some((row) => row.wins > 0)).toBe(true);
    expect(standings.some((row) => row.losses > 0)).toBe(true);
    const winCounts = new Set(standings.map((row) => row.wins));
    expect(winCounts.size).toBeGreaterThan(1);

    const admin = store.getUserByEmail('admin@oakdale.local')!;
    expect(store.listFaInvites(admin).length).toBe(8);
    expect(store.getFreeAgents().filter((fa) => fa.id.startsWith('u-sim-guest-'))).toHaveLength(8);

    const again = store.generateTestData();
    expect(again.alreadySeeded).toBe(true);
    expect(again.guestsCreated).toBe(0);
    expect(store.listUsers().filter((u) => u.email.endsWith(SIM_EMAIL_DOMAIN))).toHaveLength(127);

    const cleared = store.clearTestData();
    expect(cleared.guestsRemoved).toBe(127);
    expect(cleared.checkInsRemoved).toBe(1309);
    expect(cleared.messagesRemoved).toBe(first.messages);
    expect(cleared.gamesReset).toBe(first.gamesPlayed);

    expect(store.listUsers().filter((u) => u.email.endsWith(SIM_EMAIL_DOMAIN))).toHaveLength(0);
    expect(store.getUserByEmail('admin@oakdale.local')?.role).toBe('admin');
    expect(store.getUserByEmail('manager@oakdale.local')?.role).toBe('manager');
    expect(store.getUserByEmail('player@oakdale.local')?.role).toBe('player');
    expect(store.getTeams().map((t) => t.id)).toEqual(teamIds);
    expect(store.getRules()).toBe(rulesBefore);
    expect(store.getLanding().headline).toBe(landingBefore.headline);
    for (const team of store.getTeams()) {
      expect(store.getTeamMessages(team.id)).toHaveLength(0);
    }
    for (const row of store.getStandings()) {
      expect(row.wins).toBe(0);
      expect(row.losses).toBe(0);
      expect(row.ties).toBe(0);
      expect(row.gamesPlayed).toBe(0);
    }
    expect(store.getSchedule().every((g) => g.played === false && g.homeScore === null && g.awayScore === null)).toBe(
      true,
    );
  });

  it('restricts test-data endpoints to admins (player/manager 403, anon 401)', async () => {
    const { app, store } = makeApp();
    seedDemoUsers(store);
    store.generateSchedule({ startDate: '2026-05-06' });
    store.registerUser({ email: 'mgr@b.com', name: 'Mgr', password: 'longenough' });
    store.setUserRole(store.getUserByEmail('mgr@b.com')!.id, 'manager', TEAM_OWN);
    store.registerUser({ email: 'p@b.com', name: 'P', password: 'longenough' });
    store.setUserTeam(store.getUserByEmail('p@b.com')!.id, TEAM_OWN);

    const anonGen = await request(app).post('/api/admin/test-data/generate');
    expect(anonGen.status).toBe(401);
    const anonClear = await request(app).post('/api/admin/test-data/clear');
    expect(anonClear.status).toBe(401);

    const player = await loginAs(app, 'p@b.com', 'longenough');
    expect((await player.post('/api/admin/test-data/generate')).status).toBe(403);
    expect((await player.post('/api/admin/test-data/clear')).status).toBe(403);

    const manager = await loginAs(app, 'mgr@b.com', 'longenough');
    expect((await manager.post('/api/admin/test-data/generate')).status).toBe(403);
    expect((await manager.post('/api/admin/test-data/clear')).status).toBe(403);

    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const generated = await admin.post('/api/admin/test-data/generate');
    expect(generated.status).toBe(200);
    expect(generated.body.guestsCreated).toBeGreaterThanOrEqual(120);
    expect(generated.body.rosteredPlayers + generated.body.freeAgents).toBe(generated.body.guestsCreated);
    expect(generated.body.freeAgents).toBe(8);
    expect(generated.body.gamesPlayed).toBe(44);

    const dup = await admin.post('/api/admin/test-data/generate');
    expect(dup.status).toBe(409);
    expect(dup.body.alreadySeeded).toBe(true);

    const roster = await request(app).get(`/api/teams/${store.getTeams()[0].id}/roster`);
    expect(roster.status).toBe(200);
    expect(roster.body.members).toHaveLength(15);
    expect(roster.body.members.filter((m: { id: string }) => m.id.startsWith('u-sim-guest-')).length).toBeGreaterThanOrEqual(14);

    const standings = await request(app).get('/api/standings');
    expect(standings.body.some((row: { gamesPlayed: number }) => row.gamesPlayed > 0)).toBe(true);

    const cleared = await admin.post('/api/admin/test-data/clear');
    expect(cleared.status).toBe(200);
    expect(cleared.body.guestsRemoved).toBe(generated.body.guestsCreated);
    const after = await request(app).get('/api/standings');
    expect(after.body.every((row: { gamesPlayed: number }) => row.gamesPlayed === 0)).toBe(true);
  });
});

describe('Game lineups', () => {
  it('lets a manager set their lineup on a future game and blocks the other team', async () => {
    const { app, store } = makeApp();
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const gen = await admin.post('/api/schedule/generate').send({ startDate: '2027-05-05' });
    const games = gen.body as Array<{ id: string; homeTeamId: string; awayTeamId: string }>;
    const ownGame = games.find((g) => g.homeTeamId === TEAM_OWN || g.awayTeamId === TEAM_OWN)!;
    store.registerUser({ email: 'lu.mgr@b.com', name: 'Lu Mgr', password: 'longenough' });
    store.setUserRole(store.getUserByEmail('lu.mgr@b.com')!.id, 'manager', TEAM_OWN);
    store.registerUser({ email: 'lu.p@b.com', name: 'Lead Off', password: 'longenough' });
    const lead = store.getUserByEmail('lu.p@b.com')!;
    store.setUserTeam(lead.id, TEAM_OWN);
    const bench = store.addPlayer({ teamId: TEAM_OWN, name: 'Bench Guy', number: 99, position: 'RF' });
    const manager = await loginAs(app, 'lu.mgr@b.com', 'longenough');
    const mgrId = store.getUserByEmail('lu.mgr@b.com')!.id;

    const saved = await manager
      .put(`/api/games/${ownGame.id}/lineups/${TEAM_OWN}`)
      .send({ playerIds: [lead.id, mgrId, bench.id] });
    expect(saved.status).toBe(200);
    const side = ownGame.homeTeamId === TEAM_OWN ? 'home' : 'away';
    expect(saved.body.lineups[side].saved).toBe(true);
    expect(saved.body.lineups[side].atBat.name).toBe('Lead Off');
    expect(saved.body.lineups[side].onDeck.name).toBe('Lu Mgr');
    expect(saved.body.lineups[side].canEdit).toBe(true);

    const otherTeam = ownGame.homeTeamId === TEAM_OWN ? ownGame.awayTeamId : ownGame.homeTeamId;
    const wrong = await manager.put(`/api/games/${ownGame.id}/lineups/${otherTeam}`).send({ playerIds: [lead.id] });
    expect(wrong.status).toBe(403);
  });

  it('locks manager lineup edits inside 24 hours of first pitch', async () => {
    const { app, store } = makeApp();
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const gen = await admin.post('/api/schedule/generate').send({ startDate: '2020-05-06' });
    const games = gen.body as Array<{ id: string; homeTeamId: string; awayTeamId: string }>;
    const ownGame = games.find((g) => g.homeTeamId === TEAM_OWN || g.awayTeamId === TEAM_OWN)!;
    store.registerUser({ email: 'lock.mgr@b.com', name: 'Lock Mgr', password: 'longenough' });
    store.setUserRole(store.getUserByEmail('lock.mgr@b.com')!.id, 'manager', TEAM_OWN);
    store.registerUser({ email: 'lock.p@b.com', name: 'Locked Player', password: 'longenough' });
    const player = store.getUserByEmail('lock.p@b.com')!;
    store.setUserTeam(player.id, TEAM_OWN);
    const manager = await loginAs(app, 'lock.mgr@b.com', 'longenough');

    const locked = await manager.put(`/api/games/${ownGame.id}/lineups/${TEAM_OWN}`).send({ playerIds: [player.id] });
    expect(locked.status).toBe(403);
    const asAdmin = await admin.put(`/api/games/${ownGame.id}/lineups/${TEAM_OWN}`).send({ playerIds: [player.id] });
    expect(asAdmin.status).toBe(200);
    expect(asAdmin.body.lineups[ownGame.homeTeamId === TEAM_OWN ? 'home' : 'away'].atBat.name).toBe('Locked Player');
  });

  it('advances batter up and on deck after an out', async () => {
    const { app, store } = makeApp();
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const gen = await admin.post('/api/schedule/generate').send({ startDate: '2027-05-05' });
    const games = gen.body as Array<{ id: string; homeTeamId: string; awayTeamId: string }>;
    const ownGame = games.find((g) => g.awayTeamId === TEAM_OWN || g.homeTeamId === TEAM_OWN)!;
    store.registerUser({ email: 'bat.mgr@b.com', name: 'Bat Mgr', password: 'longenough' });
    store.setUserRole(store.getUserByEmail('bat.mgr@b.com')!.id, 'manager', TEAM_OWN);
    store.registerUser({ email: 'bat.1@b.com', name: 'First Bat', password: 'longenough' });
    store.registerUser({ email: 'bat.2@b.com', name: 'Second Bat', password: 'longenough' });
    const first = store.getUserByEmail('bat.1@b.com')!;
    const second = store.getUserByEmail('bat.2@b.com')!;
    store.setUserTeam(first.id, TEAM_OWN);
    store.setUserTeam(second.id, TEAM_OWN);
    await admin.put(`/api/games/${ownGame.id}/lineups/${TEAM_OWN}`).send({ playerIds: [first.id, second.id] });
    await admin.post(`/api/games/${ownGame.id}/scorelog/start`);
    const side = ownGame.awayTeamId === TEAM_OWN ? 'away' : 'home';
    if (side === 'home') {
      await admin.post(`/api/games/${ownGame.id}/scorelog/outs`).send({ delta: 3 });
    }
    const before = await admin.get(`/api/games/${ownGame.id}`);
    expect(before.body.lineups[side].atBat.name).toBe('First Bat');
    expect(before.body.lineups[side].onDeck.name).toBe('Second Bat');
    const afterOut = await admin.post(`/api/games/${ownGame.id}/scorelog/outs`).send({ delta: 1 });
    expect(afterOut.body.lineups[side].atBat.name).toBe('Second Bat');
    expect(afterOut.body.lineups[side].onDeck.name).toBe('First Bat');
  });

  it('credits hits, outs, and walks to the batter up for profile stats', async () => {
    const { app, store } = makeApp();
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const gen = await admin.post('/api/schedule/generate').send({ startDate: '2027-05-05' });
    const games = gen.body as Array<{ id: string; homeTeamId: string; awayTeamId: string }>;
    const ownGame = games.find((g) => g.awayTeamId === TEAM_OWN || g.homeTeamId === TEAM_OWN)!;
    store.registerUser({ email: 'stat.1@b.com', name: 'Pat Bat', password: 'longenough' });
    store.registerUser({ email: 'stat.2@b.com', name: 'Chris Bat', password: 'longenough' });
    const pat = store.getUserByEmail('stat.1@b.com')!;
    const chris = store.getUserByEmail('stat.2@b.com')!;
    store.setUserTeam(pat.id, TEAM_OWN);
    store.setUserTeam(chris.id, TEAM_OWN);
    await admin.put(`/api/games/${ownGame.id}/lineups/${TEAM_OWN}`).send({ playerIds: [pat.id, chris.id] });
    await admin.post(`/api/games/${ownGame.id}/scorelog/start`);
    const side = ownGame.awayTeamId === TEAM_OWN ? 'away' : 'home';
    if (side === 'home') {
      await admin.post(`/api/games/${ownGame.id}/scorelog/outs`).send({ delta: 3 });
    }
    await admin.post(`/api/games/${ownGame.id}/scorelog/stat`).send({ side, stat: 'hits', delta: 1 });
    await admin.post(`/api/games/${ownGame.id}/scorelog/outs`).send({ delta: 1 });
    await admin.post(`/api/games/${ownGame.id}/scorelog/stat`).send({ side, stat: 'hits', delta: 1 });
    await admin.post(`/api/games/${ownGame.id}/scorelog/stat`).send({ side, stat: 'walks', delta: 1 });

    const patStats = (await admin.get(`/api/players/${pat.id}`)).body.stats;
    const chrisStats = (await admin.get(`/api/players/${chris.id}`)).body.stats;
    expect(patStats).toEqual({
      gamesPlayed: 1,
      hits: 2,
      atBats: 2,
      average: '1.000',
      singles: 2,
      doubles: 0,
      triples: 0,
      homers: 0,
      strikeouts: 0,
      outs: 0,
    });
    expect(chrisStats).toEqual({
      gamesPlayed: 1,
      hits: 0,
      atBats: 1,
      average: '.000',
      singles: 0,
      doubles: 0,
      triples: 0,
      homers: 0,
      strikeouts: 0,
      outs: 1,
    });

    await admin.post(`/api/games/${ownGame.id}/scorelog/stat`).send({ side, stat: 'hits', delta: -1 });
    const afterUndo = (await admin.get(`/api/players/${pat.id}`)).body.stats;
    expect(afterUndo).toEqual({
      gamesPlayed: 1,
      hits: 1,
      atBats: 1,
      average: '1.000',
      singles: 1,
      doubles: 0,
      triples: 0,
      homers: 0,
      strikeouts: 0,
      outs: 0,
    });
  });

  it('records each play type, undoes the last play, and updates lineup stat lines', async () => {
    const { app, store } = makeApp();
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const gen = await admin.post('/api/schedule/generate').send({ startDate: '2027-05-05' });
    const games = gen.body as Array<{ id: string; homeTeamId: string; awayTeamId: string }>;
    const ownGame = games.find((g) => g.awayTeamId === TEAM_OWN || g.homeTeamId === TEAM_OWN)!;
    store.registerUser({ email: 'log.1@b.com', name: 'Ada Lead', password: 'longenough' });
    store.registerUser({ email: 'log.2@b.com', name: 'Beau Deck', password: 'longenough' });
    const ada = store.getUserByEmail('log.1@b.com')!;
    const beau = store.getUserByEmail('log.2@b.com')!;
    store.setUserTeam(ada.id, TEAM_OWN);
    store.setUserTeam(beau.id, TEAM_OWN);
    await admin.put(`/api/games/${ownGame.id}/lineups/${TEAM_OWN}`).send({ playerIds: [ada.id, beau.id] });
    await admin.post(`/api/games/${ownGame.id}/scorelog/start`);
    const side = ownGame.awayTeamId === TEAM_OWN ? 'away' : 'home';
    if (side === 'home') {
      await admin.post(`/api/games/${ownGame.id}/scorelog/outs`).send({ delta: 3 });
    }

    const results = ['single', 'double', 'triple', 'homer', 'out', 'strikeout'] as const;
    let last = await admin.get(`/api/games/${ownGame.id}`);
    for (const result of results) {
      last = await admin.post(`/api/games/${ownGame.id}/scorelog/play`).send({ result });
      expect(last.status).toBe(200);
    }

    const scored = last.body.plays.filter((play: { side: string }) => play.side === side);
    expect(scored).toHaveLength(6);
    expect(scored.map((play: { result: string }) => play.result)).toEqual([...results]);
    expect(scored[0]).toMatchObject({
      playerId: ada.id,
      name: 'Ada Lead',
      result: 'single',
      side,
    });
    expect(scored[0].inning).toBeGreaterThanOrEqual(1);
    expect(scored[0].half).toMatch(/top|bottom/);

    const boxHits = side === 'home' ? last.body.box.homeHits : last.body.box.awayHits;
    expect(boxHits).toBe(4);
    expect(last.body.lineups[side].atBat.name).toBe('Ada Lead');

    const adaLine = last.body.lineups[side].slots.find((slot: { id: string }) => slot.id === ada.id).stats;
    const beauLine = last.body.lineups[side].slots.find((slot: { id: string }) => slot.id === beau.id).stats;
    expect(adaLine).toMatchObject({
      gamesPlayed: 1,
      hits: 2,
      atBats: 3,
      average: '.667',
      singles: 1,
      doubles: 0,
      triples: 1,
      homers: 0,
      outs: 1,
    });
    expect(beauLine).toMatchObject({
      gamesPlayed: 1,
      hits: 2,
      atBats: 3,
      average: '.667',
      doubles: 1,
      homers: 1,
      strikeouts: 1,
    });

    const profile = (await admin.get(`/api/players/${ada.id}`)).body.stats;
    expect(profile).toMatchObject({ gamesPlayed: 1, hits: 2, atBats: 3, average: '.667', singles: 1, triples: 1, outs: 1 });

    const undone = await admin.post(`/api/games/${ownGame.id}/scorelog/play/undo`);
    expect(undone.status).toBe(200);
    expect(undone.body.plays.filter((play: { side: string }) => play.side === side)).toHaveLength(5);
    expect(undone.body.lineups[side].atBat.name).toBe('Beau Deck');
    const beauAfter = undone.body.lineups[side].slots.find((slot: { id: string }) => slot.id === beau.id).stats;
    expect(beauAfter).toMatchObject({ hits: 2, atBats: 2, average: '1.000', strikeouts: 0, homers: 1 });
    const afterUndoHits = side === 'home' ? undone.body.box.homeHits : undone.body.box.awayHits;
    expect(afterUndoHits).toBe(4);

    const bad = await admin.post(`/api/games/${ownGame.id}/scorelog/play`).send({ result: 'walk' });
    expect(bad.status).toBe(400);
  });
});

describe('Admin player stats Google Sheet export', () => {
  it('blocks anonymous and player callers from the sheet endpoints', async () => {
    const { app, store } = makeApp();
    store.registerUser({ email: 'p@b.com', name: 'Pat', password: 'longenough' });
    const anon = await request(app).get('/api/admin/player-stats-sheet');
    expect(anon.status).toBe(401);
    const player = await loginAs(app, 'p@b.com', 'longenough');
    const denied = await player.get('/api/admin/player-stats-sheet');
    expect(denied.status).toBe(403);
  });

  it('groups attached players by team, keeps free agents, and dry-runs the payload', async () => {
    const { app, store } = makeApp();
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    store.registerUser({ email: 'pat@b.com', name: 'Pat Dinger', password: 'longenough' });
    store.registerUser({ email: 'ada@b.com', name: 'Ada Beer', password: 'longenough' });
    store.registerUser({ email: 'fa@b.com', name: 'Free Agent Joe', password: 'longenough' });
    store.registerUser({ email: 'mgronly@b.com', name: 'Clip Manager', password: 'longenough' });
    const pat = store.getUserByEmail('pat@b.com')!;
    const ada = store.getUserByEmail('ada@b.com')!;
    store.setUserTeam(pat.id, TEAM_OWN);
    store.setUserTeam(ada.id, TEAM_OTHER);
    store.setUserRole(store.getUserByEmail('mgronly@b.com')!.id, 'manager', TEAM_OWN, false);
    store.addPlayer({ teamId: TEAM_OWN, name: 'Legacy Guy', number: 44, position: 'OF' });
    store.updateProfile(pat.id, { name: 'Pat Dinger', number: 12, position: 'SS' });

    const gen = await admin.post('/api/schedule/generate').send({ startDate: '2027-05-05' });
    const games = gen.body as Array<{ id: string; homeTeamId: string; awayTeamId: string }>;
    const ownGame = games.find((g) => g.awayTeamId === TEAM_OWN || g.homeTeamId === TEAM_OWN)!;
    await admin.put(`/api/games/${ownGame.id}/lineups/${TEAM_OWN}`).send({ playerIds: [pat.id] });
    await admin.post(`/api/games/${ownGame.id}/scorelog/start`);
    const side = ownGame.awayTeamId === TEAM_OWN ? 'away' : 'home';
    if (side === 'home') {
      await admin.post(`/api/games/${ownGame.id}/scorelog/outs`).send({ delta: 3 });
    }
    await admin.post(`/api/games/${ownGame.id}/scorelog/play`).send({ result: 'double' });
    await admin.post(`/api/games/${ownGame.id}/scorelog/play`).send({ result: 'out' });

    const status = await admin.get('/api/admin/player-stats-sheet');
    expect(status.status).toBe(200);
    expect(status.body.spreadsheetId).toBe('1LwMlsDCZBEqCQqb2qW0lhpTlWNNa-OpcGOPQnbqj1wc');
    expect(status.body.tab).toBe('Player Stats');
    expect(status.body.configured).toBe(false);
    expect(status.body.teamCount).toBe(8);
    expect(status.body.playerCount).toBeGreaterThanOrEqual(4);
    expect(status.body.freeAgentCount).toBe(1);
    expect(store.getSheetsSettings().spreadsheetId).toBe('1LwMlsDCZBEqCQqb2qW0lhpTlWNNa-OpcGOPQnbqj1wc');

    const sync = await admin.post('/api/admin/player-stats-sheet/sync').send({ dryRun: true });
    expect(sync.status).toBe(200);
    expect(sync.body.dryRun).toBe(true);
    expect(sync.body.wrote).toBe(false);
    expect(sync.body.sections).toHaveLength(9);
    const dingers = sync.body.sections.find((s: { teamId: string }) => s.teamId === TEAM_OWN);
    const beers = sync.body.sections.find((s: { teamId: string }) => s.teamId === TEAM_OTHER);
    const fa = sync.body.sections.find((s: { teamId: string | null }) => s.teamId === null);
    expect(dingers.players.map((p: { player: string }) => p.player)).toEqual(
      expect.arrayContaining(['Pat Dinger', 'Legacy Guy']),
    );
    expect(dingers.players.map((p: { player: string }) => p.player)).not.toContain('Clip Manager');
    expect(dingers.players.map((p: { player: string }) => p.player)).not.toContain('Commish');
    expect(beers.players.map((p: { player: string }) => p.player)).toContain('Ada Beer');
    expect(fa.players.map((p: { player: string }) => p.player)).toEqual(['Free Agent Joe']);
    const patRow = dingers.players.find((p: { player: string }) => p.player === 'Pat Dinger');
    expect(patRow).toMatchObject({ gp: 1, hits: 1, ab: 2, avg: '.500', doubles: 1, outs: 1 });

    const csv = await admin.get('/api/admin/player-stats-sheet.csv');
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text).toContain('Nothin but Dingers');
    expect(csv.text).toContain('Pat Dinger,12,SS,1,1,2,.500,0,1,0,0,0,1');
    expect(csv.text).toContain('Free Agents (unattached)');
    expect(csv.text).toContain('Da Beers');
  });
});

describe('Maintenance mode', () => {
  it('starts off on a freshly seeded league', () => {
    const store = new LeagueStore(null);
    expect(store.isMaintenance()).toBe(false);
    store.close();
  });

  it('turns an existing league DB without the setting down on reopen', () => {
    const dir = mkdtempSync(join(tmpdir(), 'oakdale-maint-'));
    try {
      const store = new LeagueStore(dir);
      expect(store.isMaintenance()).toBe(false);
      store.close();

      const db = new Database(join(dir, 'league.db'));
      db.prepare("DELETE FROM settings WHERE key = 'maintenance'").run();
      db.close();

      const reopened = new LeagueStore(dir);
      expect(reopened.isMaintenance()).toBe(true);
      reopened.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('blocks public league reads and signups while health stays up', async () => {
    const { app, store } = makeApp();
    store.setMaintenance(true);

    const health = await request(app).get('/api/health');
    expect(health.status).toBe(200);
    expect(health.body.status).toBe('ok');

    const flag = await request(app).get('/api/maintenance');
    expect(flag.status).toBe(200);
    expect(flag.body.maintenance).toBe(true);

    const theme = await request(app).get('/api/theme');
    expect(theme.status).toBe(200);

    const teams = await request(app).get('/api/teams');
    expect(teams.status).toBe(503);
    expect(teams.body.maintenance).toBe(true);

    const signup = await request(app).post('/api/auth/register').send({
      email: 'new@oakdale.local',
      name: 'New Guy',
      password: 'longenough',
    });
    expect(signup.status).toBe(503);

    const player = store.registerUser({
      email: 'pat-maint@oakdale.local',
      name: 'Pat',
      password: 'longenough',
    });
    store.setUserRole(player.id, 'player', TEAM_OWN);
    const asPlayer = await loginAs(app, 'pat-maint@oakdale.local', 'longenough');
    const me = await asPlayer.get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe('pat-maint@oakdale.local');
    const playerTeams = await asPlayer.get('/api/teams');
    expect(playerTeams.status).toBe(503);
  });

  it('lets an admin toggle the site back on', async () => {
    const { app, store } = makeApp();
    store.setMaintenance(true);
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');

    const during = await admin.get('/api/teams');
    expect(during.status).toBe(200);

    const bad = await admin.put('/api/maintenance').send({ on: 'yes' });
    expect(bad.status).toBe(400);

    const off = await admin.put('/api/maintenance').send({ on: false });
    expect(off.status).toBe(200);
    expect(off.body.maintenance).toBe(false);
    expect(store.isMaintenance()).toBe(false);

    const publicTeams = await request(app).get('/api/teams');
    expect(publicTeams.status).toBe(200);
    expect(publicTeams.body).toHaveLength(8);
  });
});

describe('Team join requests', () => {
  async function registerPlayer(app: ReturnType<typeof createApp>, email: string, name = 'Pat') {
    const agent = request.agent(app);
    const res = await agent.post('/api/auth/register').send({ email, name, password: 'longenough' });
    expect(res.status).toBe(201);
    return { agent, id: res.body.id as string };
  }

  async function makeManager(
    app: ReturnType<typeof createApp>,
    store: LeagueStore,
    email: string,
    teamId: string,
  ) {
    store.registerUser({ email, name: 'Mgr', password: 'longenough' });
    store.setUserRole(store.getUserByEmail(email)!.id, 'manager', teamId);
    return loginAs(app, email, 'longenough');
  }

  it('no longer lets a player put themselves on a team directly, but leaving still works', async () => {
    const { app, store } = makeApp();
    const { agent, id } = await registerPlayer(app, 'p@b.com');

    const direct = await agent.put('/api/auth/team').send({ teamId: TEAM_OWN });
    expect(direct.status).toBe(403);
    expect(store.getUserById(id)!.teamId).toBeNull();

    store.setUserTeam(id, TEAM_OWN);
    const leave = await agent.put('/api/auth/team').send({ teamId: null });
    expect(leave.status).toBe(200);
    expect(leave.body.teamId).toBeNull();
  });

  it('keeps an unapproved stranger out of team chat', async () => {
    const { app } = makeApp();
    const { agent } = await registerPlayer(app, 'stranger@b.com');
    await agent.post('/api/join-requests').send({ teamId: TEAM_OWN });
    const read = await agent.get(`/api/teams/${TEAM_OWN}/messages`);
    expect(read.status).toBe(403);
    const write = await agent.post(`/api/teams/${TEAM_OWN}/messages`).send({ text: 'hi' });
    expect(write.status).toBe(403);
  });

  it('requires sign-in and a real team, and only players can ask', async () => {
    const { app, store } = makeApp();
    const anon = await request(app).post('/api/join-requests').send({ teamId: TEAM_OWN });
    expect(anon.status).toBe(401);
    expect((await request(app).get('/api/join-requests')).status).toBe(401);

    const { agent } = await registerPlayer(app, 'p@b.com');
    const bogus = await agent.post('/api/join-requests').send({ teamId: 'no-such-team' });
    expect(bogus.status).toBe(400);
    const missing = await agent.post('/api/join-requests').send({});
    expect(missing.status).toBe(400);

    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    expect((await admin.post('/api/join-requests').send({ teamId: TEAM_OWN })).status).toBe(400);
    const manager = await makeManager(app, store, 'mgr@b.com', TEAM_OWN);
    expect((await manager.post('/api/join-requests').send({ teamId: TEAM_OTHER })).status).toBe(400);
  });

  it('lets the team manager approve; other teams managers cannot see or answer it', async () => {
    const { app, store } = makeApp();
    const { agent, id } = await registerPlayer(app, 'p@b.com');
    const ask = await agent.post('/api/join-requests').send({ teamId: TEAM_OWN });
    expect(ask.status).toBe(201);
    expect(ask.body).toMatchObject({ userId: id, teamId: TEAM_OWN, status: 'pending' });

    const ownMgr = await makeManager(app, store, 'own@b.com', TEAM_OWN);
    const otherMgr = await makeManager(app, store, 'other@b.com', TEAM_OTHER);

    const ownList = await ownMgr.get('/api/join-requests');
    expect(ownList.body.map((r: { id: string }) => r.id)).toEqual([ask.body.id]);
    const otherList = await otherMgr.get('/api/join-requests');
    expect(otherList.body).toEqual([]);
    const mine = await agent.get('/api/join-requests');
    expect(mine.body.map((r: { id: string }) => r.id)).toEqual([ask.body.id]);

    const wrong = await otherMgr.post(`/api/join-requests/${ask.body.id}/respond`).send({ accept: true });
    expect(wrong.status).toBe(403);
    expect(store.getUserById(id)!.teamId).toBeNull();
    const playerSelf = await agent.post(`/api/join-requests/${ask.body.id}/respond`).send({ accept: true });
    expect(playerSelf.status).toBe(403);
    expect(store.getUserById(id)!.teamId).toBeNull();

    const bad = await ownMgr.post(`/api/join-requests/${ask.body.id}/respond`).send({ accept: 'yes' });
    expect(bad.status).toBe(400);
    const ok = await ownMgr.post(`/api/join-requests/${ask.body.id}/respond`).send({ accept: true });
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe('accepted');
    expect(store.getUserById(id)!.teamId).toBe(TEAM_OWN);
    expect((await ownMgr.get('/api/join-requests')).body).toEqual([]);

    const again = await ownMgr.post(`/api/join-requests/${ask.body.id}/respond`).send({ accept: true });
    expect(again.status).toBe(400);
  });

  it('declining leaves the player a free agent who can ask another team', async () => {
    const { app, store } = makeApp();
    const { agent, id } = await registerPlayer(app, 'p@b.com');
    const ask = await agent.post('/api/join-requests').send({ teamId: TEAM_OWN });
    const mgr = await makeManager(app, store, 'own@b.com', TEAM_OWN);
    const declined = await mgr.post(`/api/join-requests/${ask.body.id}/respond`).send({ accept: false });
    expect(declined.status).toBe(200);
    expect(declined.body.status).toBe('declined');
    expect(store.getUserById(id)!.teamId).toBeNull();
    const second = await agent.post('/api/join-requests').send({ teamId: TEAM_OTHER });
    expect(second.status).toBe(201);
  });

  it('keeps one open request per player and lets only that player withdraw it', async () => {
    const { app, store } = makeApp();
    const { agent } = await registerPlayer(app, 'p@b.com');
    const { agent: rival } = await registerPlayer(app, 'q@b.com', 'Quinn');
    const first = await agent.post('/api/join-requests').send({ teamId: TEAM_OWN });
    const second = await agent.post('/api/join-requests').send({ teamId: TEAM_OTHER });
    expect(second.status).toBe(201);
    const open = await agent.get('/api/join-requests');
    expect(open.body.map((r: { id: string }) => r.id)).toEqual([second.body.id]);

    const stranger = await rival.delete(`/api/join-requests/${second.body.id}`);
    expect(stranger.status).toBe(403);
    const staleMgr = await makeManager(app, store, 'own@b.com', TEAM_OWN);
    const stale = await staleMgr.post(`/api/join-requests/${first.body.id}/respond`).send({ accept: true });
    expect(stale.status).toBe(400);

    const withdrawn = await agent.delete(`/api/join-requests/${second.body.id}`);
    expect(withdrawn.status).toBe(200);
    expect(withdrawn.body.status).toBe('cancelled');
    expect((await agent.get('/api/join-requests')).body).toEqual([]);
  });

  it('refuses a request from someone already on a team, and approval once free agency closes', async () => {
    const { app, store } = makeApp();
    const { agent, id } = await registerPlayer(app, 'p@b.com');
    const ask = await agent.post('/api/join-requests').send({ teamId: TEAM_OWN });
    const mgr = await makeManager(app, store, 'own@b.com', TEAM_OWN);

    store.generateSchedule({ startDate: addUtcDays(utcToday(), -1), weeks: 1 });
    expect(store.isFreeAgencyOpen()).toBe(false);
    const late = await mgr.post(`/api/join-requests/${ask.body.id}/respond`).send({ accept: true });
    expect(late.status).toBe(400);
    expect(late.body.error).toMatch(/playoffs/i);
    expect(store.getUserById(id)!.teamId).toBeNull();

    const { app: app2, store: store2 } = makeApp();
    const p2 = await registerPlayer(app2, 'z@b.com');
    store2.setUserTeam(p2.id, TEAM_OTHER);
    const onTeam = await p2.agent.post('/api/join-requests').send({ teamId: TEAM_OWN });
    expect(onTeam.status).toBe(400);
  });

  it('clears other pending requests once a player is placed on a team', async () => {
    const { app, store } = makeApp();
    const { agent, id } = await registerPlayer(app, 'p@b.com');
    const ask = await agent.post('/api/join-requests').send({ teamId: TEAM_OWN });
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    expect((await admin.post(`/api/join-requests/${ask.body.id}/respond`).send({ accept: true })).status).toBe(200);
    expect(store.getUserById(id)!.teamId).toBe(TEAM_OWN);
    expect((await agent.get('/api/join-requests')).body).toEqual([]);
  });
});

describe('Login attempt limit', () => {
  function limitedApp(max = 3) {
    const store = new LeagueStore(null);
    store.ensureAdmin('admin@oakdale.local', 'Commish', 'admin-password');
    const app = createApp(store, { sessionSecret: 'test-secret', loginMaxFailures: max });
    return app;
  }

  it('blocks further tries after repeated failures, even with the right password', async () => {
    const app = limitedApp(3);
    for (let i = 0; i < 3; i++) {
      const bad = await request(app).post('/api/auth/login').send({ email: 'admin@oakdale.local', password: 'nope' });
      expect(bad.status).toBe(401);
    }
    const blocked = await request(app)
      .post('/api/auth/login')
      .send({ email: 'admin@oakdale.local', password: 'admin-password' });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('only blocks the account being guessed, and a good login resets the count', async () => {
    const app = limitedApp(3);
    for (let i = 0; i < 3; i++) {
      await request(app).post('/api/auth/login').send({ email: 'admin@oakdale.local', password: 'nope' });
    }
    const other = await request(app).post('/api/auth/login').send({ email: 'someone@b.com', password: 'nope' });
    expect(other.status).toBe(401);

    const fresh = limitedApp(3);
    for (let round = 0; round < 3; round++) {
      await request(fresh).post('/api/auth/login').send({ email: 'admin@oakdale.local', password: 'nope' });
      await request(fresh).post('/api/auth/login').send({ email: 'admin@oakdale.local', password: 'nope' });
      const good = await request(fresh)
        .post('/api/auth/login')
        .send({ email: 'admin@oakdale.local', password: 'admin-password' });
      expect(good.status).toBe(200);
    }
  });
});

describe('Replacing a known-public password', () => {
  it('replaces only a password that still matches the known one', () => {
    const store = new LeagueStore(null);
    store.ensureAdmin('admin@oakdale.local', 'Commish', 'changeme-admin');
    expect(store.authenticate('admin@oakdale.local', 'changeme-admin')).not.toBeNull();

    expect(store.replacePasswordIfMatches('admin@oakdale.local', 'changeme-admin', 'a-strong-new-pass')).toBe(true);
    expect(store.authenticate('admin@oakdale.local', 'changeme-admin')).toBeNull();
    expect(store.authenticate('admin@oakdale.local', 'a-strong-new-pass')).not.toBeNull();

    // A second run, or an account with a different password, is left alone.
    expect(store.replacePasswordIfMatches('admin@oakdale.local', 'changeme-admin', 'another-pass-123')).toBe(false);
    expect(store.authenticate('admin@oakdale.local', 'a-strong-new-pass')).not.toBeNull();
    expect(store.replacePasswordIfMatches('nobody@oakdale.local', 'changeme-admin', 'another-pass-123')).toBe(false);
  });
});

describe('Admin password recovery', () => {
  it('sets a new password for an existing account and rejects short ones', () => {
    const store = new LeagueStore(null);
    store.ensureAdmin('admin@oakdale.local', 'Commish', 'forgotten-old-pass');
    expect(store.setPasswordByEmail('admin@oakdale.local', 'brand-new-pass-1')).toBe(true);
    expect(store.authenticate('admin@oakdale.local', 'forgotten-old-pass')).toBeNull();
    expect(store.authenticate('admin@oakdale.local', 'brand-new-pass-1')).not.toBeNull();
    expect(() => store.setPasswordByEmail('admin@oakdale.local', 'short')).toThrow();
    expect(store.setPasswordByEmail('nobody@oakdale.local', 'brand-new-pass-1')).toBe(false);
  });
});
