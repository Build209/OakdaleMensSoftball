import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LeagueRegistry } from './leagues.js';
import { createPlatformApp } from './platform.js';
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
const L = '/api/l/tuesday-night-slowpitch';

function fakePush(result: PushResult = 'ok') {
  const sent: { to: PushSubscriptionInput; payload: PushPayload }[] = [];
  const service: PushService = {
    publicKey: 'k',
    async send(to, payload) {
      sent.push({ to, payload });
      return result;
    },
  };
  return { sent, service };
}

let counter = 0;
const device = () => {
  counter += 1;
  return {
    endpoint: `https://fcm.googleapis.com/fcm/send/score-${counter}`,
    keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) },
  };
};
const todayPacific = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });

async function ready(push: PushService) {
  const dir = mkdtempSync(join(tmpdir(), 'oakdale-live-'));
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
  const login = async (email: string, password: string) => {
    const agent = request.agent(app);
    expect((await agent.post(`${L}/auth/login`).send({ email, password })).status).toBe(200);
    return agent;
  };
  const signUp = async (email: string, name: string) => {
    const res = await request(app).post(`${L}/auth/register`).send({ email, name, password: 'password-123' });
    expect(res.status).toBe(201);
    return res.body as { id: string };
  };
  const commish = await login(league.adminEmail, league.adminPassword);
  const a = (await commish.post(`${L}/team-signups`).send({ teamName: 'Alpha', managerName: 'Al', managerEmail: 'al@example.com' })).body.team.id as string;
  const b = (await commish.post(`${L}/team-signups`).send({ teamName: 'Bravo', managerName: 'Bo', managerEmail: 'bo@example.com' })).body.team.id as string;
  await signUp('al@example.com', 'Al');
  await signUp('bo@example.com', 'Bo');
  const al = await login('al@example.com', 'password-123');
  const bo = await login('bo@example.com', 'password-123');
  await signUp('fa@example.com', 'Free Agent');
  const fa = await login('fa@example.com', 'password-123');
  const devices: Record<string, ReturnType<typeof device>> = {};
  for (const [name, agent] of Object.entries({ commish, al, bo, fa })) {
    devices[name] = device();
    await agent.post(`${L}/push/subscribe`).send(devices[name]).expect(201);
  }
  const game = (
    await commish
      .post(`${L}/games`)
      .send({ date: todayPacific(), time: '12:00 AM', field: 'Field 1', location: 'Park', week: 1, homeTeamId: a, awayTeamId: b })
      .expect(201)
  ).body as { id: string };
  const signUpPlayer = async (email: string, name: string, team: string | null) => {
    const created = await signUp(email, name);
    if (team) await commish.post(`${L}/users/${created.id}/team`).send({ teamId: team }).expect(200);
    return { id: created.id, agent: await login(email, 'password-123') };
  };
  return { commish, al, bo, fa, devices, gameId: game.id, teamA: a, teamB: b, signUpPlayer };
}


const B = (id: string) => `${L}/games/${id}/scorebook`;

describe('scorebook', () => {
  async function started() {
    const { service } = fakePush();
    const ctx = await ready(service);
    await ctx.commish.post(`${L}/games/${ctx.gameId}/scorelog/start`).expect(200);
    return ctx;
  }

  it('records plays with runners, scores runs by itself and moves through the batting order', async () => {
    const { commish, gameId } = await started();
    const first = await commish.post(`${B(gameId)}/play`).send({ result: 'single' }).expect(200);
    expect(first.body.scorebook.bases[0]).not.toBeNull();
    expect(first.body.scorebook.pas).toHaveLength(1);
    await commish.post(`${B(gameId)}/play`).send({ result: 'double' }).expect(200);
    const hr = await commish.post(`${B(gameId)}/play`).send({ result: 'homer' }).expect(200);
    expect(hr.body.awayScore).toBe(3);
    expect(hr.body.played).toBe(true);
    expect(hr.body.box.awayRuns).toBe(3);
    expect(hr.body.box.awayLine[0]).toBe(3);
    expect(hr.body.scorebook.pas[2].rbi).toBe(3);
    expect(hr.body.scorebook.awayHits).toBe(3);
    expect(hr.body.scorebook.bases).toEqual([null, null, null]);
    for (const result of ['out', 'strikeout', 'out']) {
      await commish.post(`${B(gameId)}/play`).send({ result }).expect(200);
    }
    const state = (await commish.get(`${L}/games/${gameId}`).expect(200)).body;
    expect(state.box.currentHalf).toBe('bottom');
    expect(state.box.currentOuts).toBe(0);
    // legacy play list, which player stats are read from
    expect(state.plays.map((p: { result: string }) => p.result)).toEqual(['single', 'double', 'homer', 'out', 'strikeout', 'out']);
  });

  it('keeps who made the play, writes it in scorebook shorthand and plain words, and lets it be fixed', async () => {
    const { commish, gameId } = await started();
    const a = await commish.post(`${B(gameId)}/play`).send({ result: 'out', fielders: [6, 3] }).expect(200);
    expect(a.body.scorebook.pas[0]).toMatchObject({ fielders: [6, 3], notation: '6-3', text: 'Grounded out, shortstop to first base' });
    const b = await commish.post(`${B(gameId)}/play`).send({ result: 'out', fielders: [8], ball: 'fly' }).expect(200);
    expect(b.body.scorebook.pas[1]).toMatchObject({ notation: 'F8', text: 'Flew out to center field' });
    const c = await commish.post(`${B(gameId)}/play`).send({ result: 'error', fielders: [5] }).expect(200);
    expect(c.body.scorebook.pas[2]).toMatchObject({ notation: 'E5', text: 'Reached on an error by the third base' });
    const fixed = await commish
      .put(`${B(gameId)}/play/${a.body.scorebook.pas[0].id}`)
      .send({ result: 'out', fielders: [4, 3] })
      .expect(200);
    expect(fixed.body.scorebook.pas[0].notation).toBe('4-3');
    const nothing = await commish.post(`${B(gameId)}/play`).send({ result: 'out' }).expect(200);
    expect(nothing.body.scorebook.pas[3]).toMatchObject({ fielders: [], notation: 'Out' });
  });

  it('refuses positions that do not exist', async () => {
    const { commish, gameId } = await started();
    await commish.post(`${B(gameId)}/play`).send({ result: 'out', fielders: [11] }).expect(400);
    await commish.post(`${B(gameId)}/play`).send({ result: 'out', fielders: [1, 2, 3, 4, 5, 6] }).expect(400);
    await commish.post(`${B(gameId)}/play`).send({ result: 'out', fielders: [6], ball: 'bunt' }).expect(400);
    const ok = await commish.post(`${B(gameId)}/play`).send({ result: 'strikeout', fielders: [2] }).expect(200);
    expect(ok.body.scorebook.pas[0].fielders).toEqual([]);
  });

  it('lets a scorer fix an earlier play and keeps everything after it consistent', async () => {
    const { commish, gameId } = await started();
    await commish.post(`${B(gameId)}/play`).send({ result: 'single' }).expect(200);
    await commish.post(`${B(gameId)}/play`).send({ result: 'single' }).expect(200);
    const hr = await commish.post(`${B(gameId)}/play`).send({ result: 'homer' }).expect(200);
    expect(hr.body.awayScore).toBe(3);
    const firstId = hr.body.scorebook.pas[0].id as number;
    // it was really a walk, so the runner on second does not score on the later single...
    const fixed = await commish.put(`${B(gameId)}/play/${firstId}`).send({ result: 'strikeout' }).expect(200);
    expect(fixed.body.scorebook.pas[0].result).toBe('strikeout');
    expect(fixed.body.awayScore).toBe(2);
  });

  it('refuses an edit that cannot happen and changes nothing', async () => {
    const { commish, gameId } = await started();
    await commish.post(`${B(gameId)}/play`).send({ result: 'out' }).expect(200);
    const second = await commish.post(`${B(gameId)}/play`).send({ result: 'out' }).expect(200);
    const secondId = second.body.scorebook.pas[1].id as number;
    const bad = await commish.put(`${B(gameId)}/play/${secondId}`).send({ result: 'single', batterTo: 'out' });
    expect(bad.status).toBe(400);
    const impossible = await commish.post(`${B(gameId)}/play`).send({ result: 'out', moves: [{ from: 2, to: 3 }] });
    expect(impossible.status).toBe(400);
    expect(impossible.body.error).toMatch(/no runner/i);
    const now = (await commish.get(`${L}/games/${gameId}`).expect(200)).body;
    expect(now.scorebook.pas).toHaveLength(2);
    expect(now.box.currentOuts).toBe(2);
  });

  it('takes plays back one at a time, down to an unplayed game', async () => {
    const { commish, gameId } = await started();
    await commish.post(`${B(gameId)}/play`).send({ result: 'homer' }).expect(200);
    await commish.post(`${B(gameId)}/play`).send({ result: 'single' }).expect(200);
    const undone = await commish.post(`${B(gameId)}/undo`).expect(200);
    expect(undone.body.scorebook.pas).toHaveLength(1);
    expect(undone.body.awayScore).toBe(1);
    const empty = await commish.post(`${B(gameId)}/undo`).expect(200);
    expect(empty.body.scorebook).toBeNull();
    expect(empty.body.played).toBe(false);
    expect(empty.body.awayScore).toBeNull();
    expect(empty.body.plays).toEqual([]);
    await commish.post(`${B(gameId)}/undo`).expect(200);
  });

  it('keeps hand scoring and the scorebook apart', async () => {
    const { commish, gameId } = await started();
    await commish.post(`${B(gameId)}/play`).send({ result: 'single' }).expect(200);
    for (const [path, body] of [
      ['scorelog/inning', { side: 'home', inning: 1, delta: 1 }],
      ['scorelog/outs', { delta: 1 }],
      ['scorelog/play', { result: 'single' }],
      ['scorelog/stat', { side: 'home', stat: 'hits', delta: 1 }],
      ['result', { homeScore: 1, awayScore: 0 }],
    ] as const) {
      const res = await commish.post(`${L}/games/${gameId}/${path}`).send(body);
      expect(res.status, path).toBe(409);
      expect(res.body.error).toMatch(/scorebook/i);
    }
  });

  it('will not start a scorebook on top of a game that already has hand-entered runs', async () => {
    const { commish, gameId } = await started();
    await commish.post(`${L}/games/${gameId}/scorelog/inning`).send({ side: 'away', inning: 1, delta: 2 }).expect(200);
    const res = await commish.post(`${B(gameId)}/play`).send({ result: 'single' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Simple/);
  });

  it('needs a started game, the right person, and stops when the game is final', async () => {
    const { service } = fakePush();
    const { commish, al, fa, gameId } = await ready(service);
    expect((await commish.post(`${B(gameId)}/play`).send({ result: 'single' })).status).toBe(409);
    await commish.post(`${L}/games/${gameId}/scorelog/start`).expect(200);
    await commish.post(`${L}/games/${gameId}/scorer/release`).expect(200);
    expect((await fa.post(`${B(gameId)}/play`).send({ result: 'single' })).status).toBe(403);
    await al.post(`${B(gameId)}/play`).send({ result: 'single' }).expect(200);
    await al.post(`${L}/games/${gameId}/scorelog/final`).expect(200);
    expect((await al.post(`${B(gameId)}/play`).send({ result: 'single' })).status).toBe(409);
    expect((await al.post(`${B(gameId)}/undo`)).status).toBe(409);
    await al.post(`${L}/games/${gameId}/scorelog/reopen`).expect(200);
    await al.post(`${B(gameId)}/undo`).expect(200);
  });
});

describe('who keeps the book', () => {
  it('lets one person keep score at a time, and managers can take it over', async () => {
    const { service } = fakePush();
    const { al, bo, gameId } = await ready(service);
    const started = await al.post(`${L}/games/${gameId}/scorelog/start`).expect(200);
    expect(started.body.scoring.scorer).toMatchObject({ name: 'Al', mine: true });
    expect(started.body.scoring.canScore).toBe(true);
    const seen = (await bo.get(`${L}/games/${gameId}`).expect(200)).body;
    expect(seen.scoring.canScore).toBe(false);
    expect(seen.scoring.canTake).toBe(true);
    const blocked = await bo.post(`${B(gameId)}/play`).send({ result: 'single' });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error).toMatch(/Al is keeping score/);
    const taken = await bo.post(`${L}/games/${gameId}/scorer/take`).expect(200);
    expect(taken.body.scoring.scorer).toMatchObject({ name: 'Bo', mine: true });
    await bo.post(`${B(gameId)}/play`).send({ result: 'single' }).expect(200);
    expect((await al.post(`${B(gameId)}/play`).send({ result: 'single' })).status).toBe(409);
    await bo.post(`${L}/games/${gameId}/scorer/release`).expect(200);
    await al.post(`${B(gameId)}/play`).send({ result: 'single' }).expect(200);
  });

  it('only lets players who said they are coming keep score, and lets them take an idle book', async () => {
    const { service } = fakePush();
    const { al, gameId, teamA, signUpPlayer } = await ready(service);
    const pat = await signUpPlayer('pat@example.com', 'Pat', teamA);
    const denied = await pat.agent.post(`${L}/games/${gameId}/scorer/take`);
    expect(denied.status).toBe(403);
    expect(denied.body.error).toMatch(/said they are coming/);
    expect((await pat.agent.get(`${L}/games/${gameId}`)).body.scoring.needsCheckIn).toBe(true);
    await pat.agent.post(`${L}/checkin`).send({ week: 1, status: 'in' }).expect(200);
    await al.post(`${L}/games/${gameId}/scorelog/start`).expect(200);
    const tooSoon = await pat.agent.post(`${L}/games/${gameId}/scorer/take`);
    expect(tooSoon.status).toBe(409);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 11 * 60 * 1000 });
    try {
      const idle = (await pat.agent.get(`${L}/games/${gameId}`)).body;
      expect(idle.scoring.scorer.idle).toBe(true);
      expect(idle.scoring.canTake).toBe(true);
      const took = await pat.agent.post(`${L}/games/${gameId}/scorer/take`).expect(200);
      expect(took.body.scoring.scorer.name).toBe('Pat');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a record of who did what that only the managers and commissioner can read', async () => {
    const { commish, al, bo, gameId, teamA, signUpPlayer } = await ready(fakePush().service);
    const pat = await signUpPlayer('pat@example.com', 'Pat', teamA);
    await al.post(`${L}/games/${gameId}/scorelog/start`).expect(200);
    await al.post(`${B(gameId)}/play`).send({ result: 'out', fielders: [6, 3] }).expect(200);
    await al.post(`${B(gameId)}/undo`).expect(200);
    const log = (await bo.get(`${L}/games/${gameId}/history`).expect(200)).body.history as Array<{ name: string; action: string }>;
    expect(log.map((e) => `${e.name}: ${e.action}`)).toEqual([
      'Al: Took back: Bo, Grounded out, shortstop to first base',
      'Al: Recorded: Bo, Grounded out, shortstop to first base',
      'Al: Started the game and took the scorebook',
    ]);
    await commish.get(`${L}/games/${gameId}/history`).expect(200);
    await pat.agent.get(`${L}/games/${gameId}/history`).expect(403);
  });

  it('lets the commissioner switch the league to umpires, who then keep score instead of the teams', async () => {
    const { commish, al, fa, gameId, signUpPlayer } = await ready(fakePush().service);
    const ump = await signUpPlayer('ump@example.com', 'Ump', null);
    expect((await al.get(`${L}/scoring-settings`)).status).toBe(403);
    expect((await commish.put(`${L}/scoring-settings`).send({ scoringBy: 'umpires', umpireIds: [] })).status).toBe(400);
    const set = await commish.put(`${L}/scoring-settings`).send({ scoringBy: 'umpires', umpireIds: [ump.id] }).expect(200);
    expect(set.body).toMatchObject({ scoringBy: 'umpires' });
    expect(set.body.umpires.map((u: { name: string }) => u.name)).toEqual(['Ump']);
    const blocked = await al.post(`${L}/games/${gameId}/scorelog/start`);
    expect(blocked.status).toBe(403);
    expect(blocked.body.error).toMatch(/umpires keep score/);
    expect((await fa.post(`${L}/games/${gameId}/scorelog/start`)).status).toBe(403);
    const view = (await al.get(`${L}/games/${gameId}`)).body;
    expect(view.scoring).toMatchObject({ by: 'umpires', canScore: false, needsCheckIn: false });
    await ump.agent.post(`${L}/games/${gameId}/scorelog/start`).expect(200);
    await ump.agent.post(`${B(gameId)}/play`).send({ result: 'homer' }).expect(200);
    expect((await al.post(`${B(gameId)}/play`).send({ result: 'single' })).status).toBe(403);
    await commish.put(`${L}/scoring-settings`).send({ scoringBy: 'players', umpireIds: [ump.id] }).expect(200);
    expect((await ump.agent.post(`${B(gameId)}/play`).send({ result: 'single' })).status).toBe(403);
  });
});
