import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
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
const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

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
  return { commish, al, bo, fa, devices, gameId: game.id };
}

describe('live scoring: start and final', () => {
  it('alerts both teams once when the game starts, not the scorer or outsiders', async () => {
    const { service, sent } = fakePush();
    const { commish, al, devices, gameId } = await ready(service);
    await al.post(`${L}/games/${gameId}/scorelog/start`).expect(200);
    await flush();
    expect(sent.map((s) => s.to.endpoint).sort()).toEqual([devices.bo.endpoint, devices.commish.endpoint].sort());
    expect(sent[0].payload.title).toBe('Game started');
    expect(sent[0].payload.body).toBe('Bravo at Alpha is underway.');
    expect(sent[0].payload.url).toBe(`/l/tuesday-night-slowpitch/games/${gameId}`);
    sent.length = 0;
    expect((await commish.post(`${L}/games/${gameId}/scorelog/start`)).status).toBe(403);
    await flush();
    expect(sent).toEqual([]);
  });

  it('calls a game final once, with the score in the alert, and then refuses edits until reopened', async () => {
    const { service, sent } = fakePush();
    const { commish, al, devices, gameId } = await ready(service);
    await commish.post(`${L}/games/${gameId}/scorelog/start`).expect(200);
    await commish.post(`${L}/games/${gameId}/scorelog/inning`).send({ side: 'home', inning: 1, delta: 3 }).expect(200);
    await commish.post(`${L}/games/${gameId}/scorelog/inning`).send({ side: 'away', inning: 1, delta: 1 }).expect(200);
    await flush();
    sent.length = 0;
    await commish.post(`${L}/games/${gameId}/scorer/release`).expect(200);

    const done = await al.post(`${L}/games/${gameId}/scorelog/final`).expect(200);
    expect(done.body.scoring.final).toBe(true);
    expect(done.body.scoring.canScore).toBe(false);
    expect(done.body.scoring.canReopen).toBe(true);
    await flush();
    expect(sent.map((s) => s.to.endpoint).sort()).toEqual([devices.bo.endpoint, devices.commish.endpoint].sort());
    expect(sent[0].payload.title).toBe('Final');
    expect(sent[0].payload.body).toBe('Bravo 1, Alpha 3');

    sent.length = 0;
    await al.post(`${L}/games/${gameId}/scorelog/final`).expect(200);
    await flush();
    expect(sent).toEqual([]);

    const blocked = await al.post(`${L}/games/${gameId}/scorelog/inning`).send({ side: 'home', inning: 1, delta: 1 });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error).toMatch(/final/i);
    expect((await al.post(`${L}/games/${gameId}/scorelog/outs`).send({ delta: 1 })).status).toBe(409);

    const reopened = await al.post(`${L}/games/${gameId}/scorelog/reopen`).expect(200);
    expect(reopened.body.scoring.final).toBe(false);
    expect(reopened.body.scoring.canScore).toBe(true);
    await al.post(`${L}/games/${gameId}/scorelog/inning`).send({ side: 'home', inning: 1, delta: 1 }).expect(200);
  });

  it('will not call an unstarted game final, and only players on the game can', async () => {
    const { service } = fakePush();
    const { al, fa, gameId } = await ready(service);
    expect((await al.post(`${L}/games/${gameId}/scorelog/final`)).status).toBe(409);
    expect((await fa.post(`${L}/games/${gameId}/scorelog/final`)).status).toBe(403);
    expect((await fa.post(`${L}/games/${gameId}/scorelog/reopen`)).status).toBe(403);
  });

  it('entering a final score by hand also makes it final and alerts once', async () => {
    const { service, sent } = fakePush();
    const { commish, gameId } = await ready(service);
    await commish.post(`${L}/games/${gameId}/result`).send({ homeScore: 7, awayScore: 2 }).expect(200);
    await commish.post(`${L}/games/${gameId}/result`).send({ homeScore: 8, awayScore: 2 }).expect(200);
    await flush();
    const finals = sent.filter((s) => s.payload.title === 'Final');
    expect(finals.length).toBeGreaterThan(0);
    const endpoints = new Set(finals.map((s) => s.to.endpoint));
    expect(finals.length).toBe(endpoints.size);
    expect(finals[0].payload.body).toBe('Bravo 2, Alpha 7');
  });

  it('keeps going when sending alerts fails', async () => {
    const { service } = fakePush('error');
    const { al, gameId } = await ready(service);
    await al.post(`${L}/games/${gameId}/scorelog/start`).expect(200);
    await al.post(`${L}/games/${gameId}/scorelog/final`).expect(200);
  });
});
