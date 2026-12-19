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

describe('Team and manager sign-up', () => {
  it('creates the team and holds the manager spot until that email signs up', async () => {
    const { app } = await setup();
    const commish = await boss(app);
    const res = await commish
      .post(`${OTHER}/team-signups`)
      .send({ teamName: 'Blue Jays', managerName: 'Mo Manager', managerEmail: 'Mo@Example.com' });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('invited');
    const teamId = res.body.team.id;

    const list = await commish.get(`${OTHER}/manager-emails`);
    expect(list.body).toEqual([
      expect.objectContaining({ email: 'mo@example.com', status: 'pending', name: 'Mo Manager', teamId }),
    ]);

    const mo = await signUp(app, OTHER, 'mo@example.com', 'Mo');
    expect(mo.role).toBe('manager');
    expect(mo.teamId).toBe(teamId);
    const after = await commish.get(`${OTHER}/manager-emails`);
    expect(after.body).toEqual([expect.objectContaining({ email: 'mo@example.com', status: 'active' })]);
  });

  it('promotes someone who already has an account in the league', async () => {
    const { app } = await setup();
    await signUp(app, OTHER, 'sam@example.com', 'Sam');
    const commish = await boss(app);
    const res = await commish
      .post(`${OTHER}/team-signups`)
      .send({ teamName: 'Red Sox', managerName: 'Sam', managerEmail: 'sam@example.com', onRoster: false });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('promoted');
    const me = await login(app, OTHER, 'sam@example.com', 'password-123');
    const profile = { body: (await me.get(`${OTHER}/auth/me`)).body.user };
    expect(profile.body.role).toBe('manager');
    expect(profile.body.teamId).toBe(res.body.team.id);
    expect(profile.body.onRoster).toBe(false);
  });

  it('validates input and does not leave a half-made team behind', async () => {
    const { app } = await setup();
    const commish = await boss(app);
    const bad = [
      { teamName: 'X', managerName: '', managerEmail: 'a@example.com' },
      { teamName: 'X', managerName: 'A', managerEmail: 'not-an-email' },
      { teamName: '  ', managerName: 'A', managerEmail: 'a@example.com' },
      { teamName: 'X', managerName: 'The Boss', managerEmail: league.adminEmail },
    ];
    for (const body of bad) {
      const res = await commish.post(`${OTHER}/team-signups`).send(body);
      expect(res.status).toBe(400);
    }
    const teams = await request(app).get(`${OTHER}/teams`);
    expect(teams.body).toHaveLength(0);
    // A taken team name is refused and keeps the earlier team.
    await commish
      .post(`${OTHER}/team-signups`)
      .send({ teamName: 'Cubs', managerName: 'A', managerEmail: 'a@example.com' })
      .expect(201);
    const dup = await commish
      .post(`${OTHER}/team-signups`)
      .send({ teamName: 'Cubs', managerName: 'B', managerEmail: 'b@example.com' });
    expect(dup.status).toBe(400);
    expect((await request(app).get(`${OTHER}/teams`)).body).toHaveLength(1);
  });

  it('is for the commissioner only', async () => {
    const { app } = await setup();
    await signUp(app, OTHER, 'pat@example.com', 'Pat');
    const pat = await login(app, OTHER, 'pat@example.com', 'password-123');
    const body = { teamName: 'Cubs', managerName: 'A', managerEmail: 'a@example.com' };
    expect((await pat.post(`${OTHER}/team-signups`).send(body)).status).toBe(403);
    expect((await request(app).post(`${OTHER}/team-signups`).send(body)).status).toBe(401);
  });
});

describe('How many teams the league has', () => {
  it('stops sign-ups at the number the commissioner chose and lets them raise it', async () => {
    const { app } = await setup();
    const commish = await boss(app);
    expect((await request(app).get(`${OTHER}/team-limit`)).body).toEqual({ limit: null, count: 0 });
    expect((await commish.put(`${OTHER}/team-limit`).send({ limit: 2 })).status).toBe(200);
    await commish.post(`${OTHER}/team-signups`).send({ teamName: 'A', managerName: 'A', managerEmail: 'a@example.com' }).expect(201);
    await commish.post(`${OTHER}/teams`).send({ name: 'B' }).expect(201);
    const over = await commish.post(`${OTHER}/team-signups`).send({ teamName: 'C', managerName: 'C', managerEmail: 'c@example.com' });
    expect(over.status).toBe(400);
    expect(over.body.error).toMatch(/set to 2 teams/);
    expect((await request(app).get(`${OTHER}/teams`)).body).toHaveLength(2);
    // A refused sign-up leaves no reserved manager spot behind.
    expect((await commish.get(`${OTHER}/manager-emails`)).body.map((m: { email: string }) => m.email)).toEqual(['a@example.com']);

    expect((await commish.put(`${OTHER}/team-limit`).send({ limit: 1 })).status).toBe(400);
    expect((await commish.put(`${OTHER}/team-limit`).send({ limit: 'many' })).status).toBe(400);
    expect((await commish.put(`${OTHER}/team-limit`).send({ limit: 65 })).status).toBe(400);
    await commish.put(`${OTHER}/team-limit`).send({ limit: 3 }).expect(200);
    await commish.post(`${OTHER}/teams`).send({ name: 'C' }).expect(201);
    expect((await request(app).get(`${OTHER}/team-limit`)).body).toEqual({ limit: 3, count: 3 });
  });

  it('is changed by the commissioner only, and leaves Oakdale alone', async () => {
    const { app } = await setup();
    await signUp(app, OTHER, 'pat@example.com', 'Pat');
    const pat = await login(app, OTHER, 'pat@example.com', 'password-123');
    expect((await pat.put(`${OTHER}/team-limit`).send({ limit: 4 })).status).toBe(403);
    const commish = await boss(app);
    expect((await commish.put(`${OAKDALE}/team-limit`).send({ limit: 4 })).status).toBe(401);
    expect((await request(app).get(`${OAKDALE}/team-limit`)).body.limit).toBeNull();
  });
});

describe('Deleting a team', () => {
  async function leagueWithTeams(app: App) {
    const commish = await boss(app);
    const a = (
      await commish
        .post(`${OTHER}/team-signups`)
        .send({ teamName: 'Alpha', managerName: 'Al', managerEmail: 'al@example.com' })
    ).body.team.id;
    const b = (
      await commish
        .post(`${OTHER}/team-signups`)
        .send({ teamName: 'Bravo', managerName: 'Bo', managerEmail: 'bo@example.com' })
    ).body.team.id;
    const c = (await commish.post(`${OTHER}/teams`).send({ name: 'Charlie' })).body.id;
    return { commish, a, b, c };
  }

  it('removes the team, its roster and games, and frees its people', async () => {
    const { app } = await setup();
    await signUp(app, OTHER, 'al@example.com', 'Al');
    const { commish, a, b, c } = await leagueWithTeams(app);
    const before = (await (await login(app, OTHER, 'al@example.com', 'password-123')).get(`${OTHER}/auth/me`)).body.user;
    expect(before.role).toBe('manager');
    await commish.post(`${OTHER}/players`).send({ teamId: a, name: 'Rosterman', number: 4, position: 'SS' }).expect(201);
    await commish.post(`${OTHER}/schedule/generate`).send({ startDate: '2027-04-06', weeks: 3 }).expect(201);

    const res = await commish.delete(`${OTHER}/teams/${a}`);
    expect(res.status).toBe(200);

    const teams = (await request(app).get(`${OTHER}/teams`)).body.map((t: { id: string }) => t.id);
    expect(teams.sort()).toEqual([b, c].sort());
    const games = (await request(app).get(`${OTHER}/schedule`)).body as Array<{ homeTeamId: string; awayTeamId: string }>;
    expect(games.every((g) => g.homeTeamId !== a && g.awayTeamId !== a)).toBe(true);
    // The manager keeps their account as a player with no team.
    const me = await login(app, OTHER, 'al@example.com', 'password-123');
    const profile = (await me.get(`${OTHER}/auth/me`)).body.user;
    expect(profile.role).toBe('player');
    expect(profile.teamId).toBeNull();
    expect((await commish.get(`${OTHER}/manager-emails`)).body.map((m: { teamId: string }) => m.teamId)).toEqual([b]);
  });

  it('asks for confirmation when the team has finished games', async () => {
    const { app } = await setup();
    const { commish, a } = await leagueWithTeams(app);
    await commish.post(`${OTHER}/schedule/generate`).send({ startDate: '2027-04-06', weeks: 2 }).expect(201);
    const game = ((await request(app).get(`${OTHER}/schedule`)).body as Array<{ id: string; homeTeamId: string; awayTeamId: string }>).find(
      (g) => g.homeTeamId === a || g.awayTeamId === a,
    )!;
    await commish.post(`${OTHER}/games/${game.id}/result`).send({ homeScore: 5, awayScore: 3 }).expect(200);

    const refused = await commish.delete(`${OTHER}/teams/${a}`);
    expect(refused.status).toBe(409);
    expect(refused.body.playedGames).toBe(1);
    expect((await request(app).get(`${OTHER}/teams`)).body).toHaveLength(3);

    await commish.delete(`${OTHER}/teams/${a}`).send({ force: true }).expect(200);
    expect((await request(app).get(`${OTHER}/teams`)).body).toHaveLength(2);
    const standings = (await request(app).get(`${OTHER}/standings`)).body as Array<{ wins: number; losses: number }>;
    expect(standings.every((r) => r.wins === 0 && r.losses === 0)).toBe(true);
  });

  it('is for the commissioner only, and 404s on an unknown team', async () => {
    const { app } = await setup();
    const { commish, a } = await leagueWithTeams(app);
    await signUp(app, OTHER, 'pat@example.com', 'Pat');
    const pat = await login(app, OTHER, 'pat@example.com', 'password-123');
    expect((await pat.delete(`${OTHER}/teams/${a}`)).status).toBe(403);
    const manager = await signUp(app, OTHER, 'bo@example.com', 'Bo');
    expect(manager.role).toBe('manager');
    const bo = await login(app, OTHER, 'bo@example.com', 'password-123');
    expect((await bo.delete(`${OTHER}/teams/${a}`)).status).toBe(403);
    expect((await commish.delete(`${OTHER}/teams/nope`)).status).toBe(404);
    expect((await request(app).get(`${OTHER}/teams`)).body).toHaveLength(3);
  });
});

describe('Editing the schedule', () => {
  it('asks before replacing a season that already has scores', async () => {
    const { app } = await setup();
    const commish = await boss(app);
    await commish.post(`${OTHER}/teams`).send({ name: 'One' });
    await commish.post(`${OTHER}/teams`).send({ name: 'Two' });
    const first = (await commish.post(`${OTHER}/schedule/generate`).send({ startDate: '2027-05-04', weeks: 2 })).body[0];
    await commish.post(`${OTHER}/games/${first.id}/result`).send({ homeScore: 4, awayScore: 2 }).expect(200);
    const refused = await commish.post(`${OTHER}/schedule/generate`).send({ startDate: '2027-06-01', weeks: 2 });
    expect(refused.status).toBe(409);
    expect(refused.body.playedGames).toBe(1);
    expect((await request(app).get(`${OTHER}/standings`)).body.some((r: { wins: number }) => r.wins === 1)).toBe(true);
    await commish.post(`${OTHER}/schedule/generate`).send({ startDate: '2027-06-01', weeks: 2, confirmReplace: true }).expect(201);
    expect((await request(app).get(`${OTHER}/standings`)).body.every((r: { wins: number }) => r.wins === 0)).toBe(true);
  });

  it('builds a schedule from the commissioner’s own fields, times and start date', async () => {
    const { app } = await setup();
    const commish = await boss(app);
    for (const name of ['One', 'Two', 'Three', 'Four']) await commish.post(`${OTHER}/teams`).send({ name }).expect(201);
    const res = await commish.post(`${OTHER}/schedule/generate`).send({
      startDate: '2027-05-04',
      weeks: 4,
      location: 'Beard Brook Park',
      fields: ['North', 'South'],
      earlyTime: '7:00 PM',
      lateTime: '8:30 PM',
    });
    expect(res.status).toBe(201);
    const games = res.body as Array<{ date: string; field: string; time: string; location: string; week: number }>;
    expect(games).toHaveLength(8);
    expect(new Set(games.map((g) => g.location))).toEqual(new Set(['Beard Brook Park']));
    expect(new Set(games.map((g) => g.field))).toEqual(new Set(['North', 'South']));
    expect(new Set(games.map((g) => g.time))).toEqual(new Set(['7:00 PM']));
    expect(games[0].date).toBe('2027-05-04'); // a Tuesday: the start date decides the weekday
    expect(Math.max(...games.map((g) => g.week))).toBe(4);
  });

  it('rejects bad schedule settings', async () => {
    const { app } = await setup();
    const commish = await boss(app);
    await commish.post(`${OTHER}/teams`).send({ name: 'One' });
    await commish.post(`${OTHER}/teams`).send({ name: 'Two' });
    for (const body of [
      { startDate: '2027-13-45' },
      { startDate: 'soon' },
      { weeks: 0 },
      { fields: 'North' },
      { fields: ['x'.repeat(61)] },
      { location: 'y'.repeat(61) },
    ]) {
      expect((await commish.post(`${OTHER}/schedule/generate`).send(body)).status).toBe(400);
    }
  });

  it('adds, edits and removes single games', async () => {
    const { app } = await setup();
    const commish = await boss(app);
    const a = (await commish.post(`${OTHER}/teams`).send({ name: 'One' })).body.id;
    const b = (await commish.post(`${OTHER}/teams`).send({ name: 'Two' })).body.id;
    const c = (await commish.post(`${OTHER}/teams`).send({ name: 'Three' })).body.id;

    const added = await commish
      .post(`${OTHER}/games`)
      .send({ date: '2027-05-04', time: '6:00 PM', field: 'North', homeTeamId: a, awayTeamId: b, week: 1 });
    expect(added.status).toBe(201);
    const id = added.body.id;

    const moved = await commish.put(`${OTHER}/games/${id}`).send({ date: '2027-05-05', time: '7:15 PM', awayTeamId: c });
    expect(moved.status).toBe(200);
    expect(moved.body).toMatchObject({ date: '2027-05-05', time: '7:15 PM', awayTeamId: c, homeTeamId: a });

    expect((await commish.put(`${OTHER}/games/${id}`).send({ date: '2027-02-31x' })).status).toBe(400);
    expect((await commish.put(`${OTHER}/games/${id}`).send({ homeTeamId: c })).status).toBe(400);
    expect((await commish.post(`${OTHER}/games`).send({ date: '2027-05-04', time: '6 PM', field: 'N', homeTeamId: a, awayTeamId: a })).status).toBe(400);
    expect((await commish.put(`${OTHER}/games/nope`).send({ time: '6 PM' })).status).toBe(404);

    await commish.post(`${OTHER}/games/${id}/result`).send({ homeScore: 2, awayScore: 1 }).expect(200);
    const locked = await commish.put(`${OTHER}/games/${id}`).send({ awayTeamId: b });
    expect(locked.status).toBe(400);
    // Time and field can still change after the game is played.
    expect((await commish.put(`${OTHER}/games/${id}`).send({ field: 'South' })).status).toBe(200);

    expect((await commish.delete(`${OTHER}/games/${id}`)).status).toBe(200);
    expect((await request(app).get(`${OTHER}/schedule`)).body).toHaveLength(0);
    expect((await commish.delete(`${OTHER}/games/${id}`)).status).toBe(404);
  });

  it('keeps game edits to the commissioner', async () => {
    const { app } = await setup();
    const commish = await boss(app);
    const a = (await commish.post(`${OTHER}/teams`).send({ name: 'One' })).body.id;
    const b = (await commish.post(`${OTHER}/teams`).send({ name: 'Two' })).body.id;
    const game = (
      await commish.post(`${OTHER}/games`).send({ date: '2027-05-04', time: '6:00 PM', field: 'N', homeTeamId: a, awayTeamId: b })
    ).body;
    await signUp(app, OTHER, 'pat@example.com', 'Pat');
    const pat = await login(app, OTHER, 'pat@example.com', 'password-123');
    expect((await pat.post(`${OTHER}/games`).send({ date: '2027-05-04', time: '6', field: 'N', homeTeamId: a, awayTeamId: b })).status).toBe(403);
    expect((await pat.put(`${OTHER}/games/${game.id}`).send({ time: '9 PM' })).status).toBe(403);
    expect((await pat.delete(`${OTHER}/games/${game.id}`)).status).toBe(403);
    expect((await pat.post(`${OTHER}/schedule/generate`).send({})).status).toBe(403);
  });
});

describe('Notices', () => {
  async function ready() {
    const { app } = await setup();
    const commish = await boss(app);
    const a = (
      await commish.post(`${OTHER}/team-signups`).send({ teamName: 'Alpha', managerName: 'Al', managerEmail: 'al@example.com' })
    ).body.team.id;
    const b = (
      await commish.post(`${OTHER}/team-signups`).send({ teamName: 'Bravo', managerName: 'Bo', managerEmail: 'bo@example.com' })
    ).body.team.id;
    await signUp(app, OTHER, 'al@example.com', 'Al');
    await signUp(app, OTHER, 'bo@example.com', 'Bo');
    const al = await login(app, OTHER, 'al@example.com', 'password-123');
    const bo = await login(app, OTHER, 'bo@example.com', 'password-123');
    const player = await signUp(app, OTHER, 'pat@example.com', 'Pat');
    await commish.post(`${OTHER}/users/${player.id}/team`).send({ teamId: a }).expect(200);
    const pat = await login(app, OTHER, 'pat@example.com', 'password-123');
    return { app, commish, al, bo, pat, a, b };
  }

  it('lets the commissioner message the whole league and managers message only their team', async () => {
    const { commish, al, bo, pat, a, b } = await ready();
    await commish.post(`${OTHER}/notices`).send({ scope: 'league', text: 'Rainout Tuesday' }).expect(201);
    await al.post(`${OTHER}/notices`).send({ scope: 'team', text: 'Bring the white jerseys' }).expect(201);

    const forPat = (await pat.get(`${OTHER}/notices`)).body;
    expect(forPat.notices.map((n: { text: string }) => n.text).sort()).toEqual(['Bring the white jerseys', 'Rainout Tuesday']);
    const forBo = (await bo.get(`${OTHER}/notices`)).body;
    expect(forBo.notices.map((n: { text: string }) => n.text)).toEqual(['Rainout Tuesday']);

    // Managers cannot reach the league or another team.
    expect((await al.post(`${OTHER}/notices`).send({ scope: 'league', text: 'Hi all' })).status).toBe(403);
    expect((await al.post(`${OTHER}/notices`).send({ scope: 'team', teamId: b, text: 'Sneaky' })).status).toBe(201);
    const sneaky = (await bo.get(`${OTHER}/notices`)).body.notices.map((n: { text: string }) => n.text);
    expect(sneaky).not.toContain('Sneaky'); // a manager's teamId is ignored; it went to Alpha
    // Players cannot send at all.
    expect((await pat.post(`${OTHER}/notices`).send({ scope: 'team', text: 'Hello' })).status).toBe(403);
    expect((await pat.post(`${OTHER}/notices`).send({ scope: 'league', text: 'Hello' })).status).toBe(403);
    // The commissioner can message any one team.
    await commish.post(`${OTHER}/notices`).send({ scope: 'team', teamId: b, text: 'Bravo only' }).expect(201);
    expect((await bo.get(`${OTHER}/notices`)).body.notices.map((n: { text: string }) => n.text)).toContain('Bravo only');
    expect((await pat.get(`${OTHER}/notices`)).body.notices.map((n: { text: string }) => n.text)).not.toContain('Bravo only');
    expect(a).not.toBe(b);
  });

  it('needs sign-in, checks the text and caps daily volume', async () => {
    const { app, commish } = await ready();
    expect((await request(app).get(`${OTHER}/notices`)).status).toBe(401);
    expect((await commish.post(`${OTHER}/notices`).send({ scope: 'league', text: '   ' })).status).toBe(400);
    expect((await commish.post(`${OTHER}/notices`).send({ scope: 'league', text: 'x'.repeat(501) })).status).toBe(400);
    expect((await commish.post(`${OTHER}/notices`).send({ scope: 'everyone', text: 'hi' })).status).toBe(400);
    for (let i = 0; i < 20; i++) await commish.post(`${OTHER}/notices`).send({ scope: 'league', text: `n${i}` }).expect(201);
    expect((await commish.post(`${OTHER}/notices`).send({ scope: 'league', text: 'one too many' })).status).toBe(429);
  });

  it('lets people mute alerts without losing the home-screen notices', async () => {
    const { commish, pat } = await ready();
    expect((await pat.get(`${OTHER}/notices`)).body.muted).toBe(false);
    await pat.put(`${OTHER}/notices/preferences`).send({ muted: true }).expect(200);
    await commish.post(`${OTHER}/notices`).send({ scope: 'league', text: 'Still shows' }).expect(201);
    const feed = (await pat.get(`${OTHER}/notices`)).body;
    expect(feed.muted).toBe(true);
    expect(feed.notices.map((n: { text: string }) => n.text)).toContain('Still shows');
    expect((await pat.put(`${OTHER}/notices/preferences`).send({ muted: 'yes' })).status).toBe(400);
    await pat.put(`${OTHER}/notices/preferences`).send({ muted: false }).expect(200);
    expect((await pat.get(`${OTHER}/notices`)).body.muted).toBe(false);
  });

  it('lets only the sender, the team manager or the commissioner remove a notice', async () => {
    const { commish, al, bo, pat } = await ready();
    const sent = (await al.post(`${OTHER}/notices`).send({ scope: 'team', text: 'Practice' })).body;
    expect((await pat.delete(`${OTHER}/notices/${sent.id}`)).status).toBe(403);
    expect((await bo.delete(`${OTHER}/notices/${sent.id}`)).status).toBe(403);
    expect((await al.delete(`${OTHER}/notices/${sent.id}`)).status).toBe(200);
    const league1 = (await commish.post(`${OTHER}/notices`).send({ scope: 'league', text: 'Rules' })).body;
    expect((await al.delete(`${OTHER}/notices/${league1.id}`)).status).toBe(403);
    expect((await commish.delete(`${OTHER}/notices/${league1.id}`)).status).toBe(200);
    expect((await commish.delete(`${OTHER}/notices/${league1.id}`)).status).toBe(404);
  });
});

describe('A commissioner only has power in their own league', () => {
  it('is refused by Oakdale and unchanged there', async () => {
    const { app } = await setup();
    const commish = await boss(app);
    // The other league's session means nothing at Oakdale (different cookie and signing key).
    const cookie = (await request(app).post(`${OTHER}/auth/login`).send({ email: league.adminEmail, password: league.adminPassword })).headers[
      'set-cookie'
    ] as unknown as string[];
    const token = /oakdale_session_tuesday-night-slowpitch=([^;]+)/.exec(cookie.join(';'))![1];
    const forged = `oakdale_session=${token}`;

    const attempts: Array<[string, string, object]> = [
      ['post', '/team-signups', { teamName: 'Invaders', managerName: 'X', managerEmail: 'x@example.com' }],
      ['post', '/teams', { name: 'Invaders' }],
      ['post', '/notices', { scope: 'league', text: 'Hacked' }],
      ['post', '/schedule/generate', { weeks: 1 }],
      ['put', '/theme', { primary: '#ff0000' }],
      ['put', '/rules', { rules: 'mine now' }],
    ];
    for (const [method, path, body] of attempts) {
      const viaAgent = await (commish as unknown as Record<string, (u: string) => request.Test>)[method](`${OAKDALE}${path}`).send(body);
      expect([401, 403]).toContain(viaAgent.status);
      const viaCookie = await (request(app) as unknown as Record<string, (u: string) => request.Test>)[method](`${OAKDALE}${path}`)
        .set('Cookie', forged)
        .send(body);
      expect([401, 403]).toContain(viaCookie.status);
    }
    const oakdaleTeams = (await request(app).get(`${OAKDALE}/teams`)).body as Array<{ name: string }>;
    expect(oakdaleTeams.map((t) => t.name)).not.toContain('Invaders');
    expect(oakdaleTeams).toHaveLength(8);
  });

  it('cannot touch another commissioner’s league either', async () => {
    const { app } = await setup();
    await request(app)
      .post('/api/leagues')
      .send({ ...league, name: 'Thursday Coed', adminEmail: 'other@example.com', adminName: 'Other Boss' })
      .expect(201);
    const second = '/api/l/thursday-coed';
    const secondBoss = await login(app, second, 'other@example.com', 'boss-password-1');
    const first = await boss(app);
    await first.post(`${OTHER}/teams`).send({ name: 'Mine' }).expect(201);

    expect((await secondBoss.post(`${OTHER}/teams`).send({ name: 'Hijack' })).status).toBe(401);
    expect((await secondBoss.post(`${OTHER}/notices`).send({ scope: 'league', text: 'Hijack' })).status).toBe(401);
    expect((await request(app).get(`${OTHER}/teams`)).body.map((t: { name: string }) => t.name)).toEqual(['Mine']);
  });
});
