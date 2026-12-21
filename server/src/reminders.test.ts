import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { scheduledStartMs } from './gameScoring.js';
import type { PushPayload, PushResult, PushService, PushSubscriptionInput } from './push.js';
import { REMINDER_LEAD_MS, sendCheckInReminders } from './reminders.js';
import { LeagueStore } from './store.js';

const HOME = 'nothin-but-dingers';
const AWAY = 'da-beers';
const DATE = '2031-06-04';
const START = scheduledStartMs(DATE, '6:00 PM')!;
const HOUR = 60 * 60 * 1000;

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

let n = 0;
function player(store: LeagueStore, name: string, teamId: string | null, withDevice = true) {
  n += 1;
  const user = store.registerUser({ email: `p${n}@example.com`, name, password: 'password-123' });
  if (teamId) store.setUserTeam(user.id, teamId);
  if (withDevice) {
    store.addPushSubscription(user.id, { endpoint: `https://fcm.googleapis.com/fcm/send/${user.id}`, p256dh: 'P'.repeat(87), auth: 'A'.repeat(22) });
  }
  return user;
}

function setup() {
  const store = new LeagueStore(null);
  const game = store.addGame({ date: DATE, time: '6:00 PM', field: '1', location: 'Kerr Park', week: 40, homeTeamId: HOME, awayTeamId: AWAY });
  return { store, game };
}

const league = (store: LeagueStore, basePath = '') => ({ name: 'Test League', basePath, store });

describe('check-in reminders', () => {
  it('waits until eight hours before first pitch', async () => {
    const { store } = setup();
    player(store, 'Pat', HOME);
    const { service, sent } = fakePush();
    expect(await sendCheckInReminders(league(store), service, START - REMINDER_LEAD_MS - 60_000)).toBe(0);
    expect(sent.length).toBe(0);
    expect(await sendCheckInReminders(league(store), service, START - REMINDER_LEAD_MS + 60_000)).toBe(1);
    expect(sent.length).toBe(1);
  });

  it('stops at first pitch and ignores games already played', async () => {
    const { store, game } = setup();
    player(store, 'Pat', HOME);
    const { service, sent } = fakePush();
    expect(await sendCheckInReminders(league(store), service, START)).toBe(0);
    expect(await sendCheckInReminders(league(store), service, START + HOUR)).toBe(0);
    expect(sent.length).toBe(0);
    store.recordResult(game.id, 5, 3);
    expect(await sendCheckInReminders(league(store), service, START - 3 * HOUR)).toBe(0);
    expect(sent.length).toBe(0);
  });

  it('only asks players who have not answered, have a device and have alerts on', async () => {
    const { store } = setup();
    const waiting = player(store, 'Waiting', HOME);
    const answeredIn = player(store, 'In', HOME);
    const answeredOut = player(store, 'Out', AWAY);
    const muted = player(store, 'Muted', AWAY);
    player(store, 'No device', HOME, false);
    player(store, 'Free agent', null);
    const managerOnly = player(store, 'Manager only', HOME);
    store.setUserRole(managerOnly.id, 'manager', HOME, false);
    store.setCheckIn(answeredIn.id, 40, 'in');
    store.setCheckIn(answeredOut.id, 40, 'out');
    store.setNoticeMuted(muted.id, true);
    const { service, sent } = fakePush();
    const count = await sendCheckInReminders(league(store), service, START - 5 * HOUR);
    expect(count).toBe(1);
    expect(sent.map((s) => s.to.endpoint)).toEqual([`https://fcm.googleapis.com/fcm/send/${waiting.id}`]);
  });

  it('asks both teams in the game', async () => {
    const { store } = setup();
    player(store, 'Home player', HOME);
    player(store, 'Away player', AWAY);
    const { service } = fakePush();
    expect(await sendCheckInReminders(league(store), service, START - 3 * HOUR)).toBe(2);
  });

  it('sends one reminder per person per week, even across restarts', async () => {
    const { store } = setup();
    player(store, 'Pat', HOME);
    const { service, sent } = fakePush();
    expect(await sendCheckInReminders(league(store), service, START - 6 * HOUR)).toBe(1);
    expect(await sendCheckInReminders(league(store), service, START - 5 * HOUR)).toBe(0);
    expect(await sendCheckInReminders(league(store), service, START - 1 * HOUR)).toBe(0);
    expect(sent.length).toBe(1);
  });

  it('tries again later when the alert could not be delivered', async () => {
    const { store } = setup();
    player(store, 'Pat', HOME);
    const failing = fakePush('error');
    expect(await sendCheckInReminders(league(store), failing.service, START - 6 * HOUR)).toBe(0);
    const working = fakePush('ok');
    expect(await sendCheckInReminders(league(store), working.service, START - 5 * HOUR)).toBe(1);
  });

  it('forgets devices the browser says are gone', async () => {
    const { store } = setup();
    const pat = player(store, 'Pat', HOME);
    const { service } = fakePush('gone');
    await sendCheckInReminders(league(store), service, START - 6 * HOUR);
    expect(store.listPushSubscriptionsFor([pat.id])).toEqual([]);
  });

  it('lets the alert answer the check-in without opening the app', async () => {
    const { store } = setup();
    player(store, 'Pat', HOME);
    const oak = fakePush();
    await sendCheckInReminders(league(store), oak.service, START - 6 * HOUR);
    expect(oak.sent[0].payload).toMatchObject({
      title: 'Are you in tonight?',
      body: 'Da Beers at Nothin but Dingers, 6:00 PM at Kerr Park',
      url: '/',
      tag: 'checkin-40',
      actions: [
        { action: 'in', title: "I'm in" },
        { action: 'out', title: "Can't make it" },
      ],
      checkin: { week: 40, endpoint: '/api/checkin' },
    });

    const { store: other } = setup();
    player(other, 'Pat', HOME);
    const tue = fakePush();
    await sendCheckInReminders(league(other, '/l/tuesday-night'), tue.service, START - 6 * HOUR);
    expect(tue.sent[0].payload.url).toBe('/l/tuesday-night/');
    expect(tue.sent[0].payload.checkin).toEqual({ week: 40, endpoint: '/api/l/tuesday-night/checkin' });
  });

  it('starts over when the schedule is replaced', async () => {
    const { store } = setup();
    const pat = player(store, 'Pat', HOME);
    const { service } = fakePush();
    await sendCheckInReminders(league(store), service, START - 6 * HOUR);
    expect(store.hasCheckInReminder(pat.id, 40)).toBe(true);
    store.generateSchedule();
    expect(store.hasCheckInReminder(pat.id, 40)).toBe(false);
  });
});

describe('who is coming', () => {
  it('shows names only to the team, its manager and the commissioner', async () => {
    const store = new LeagueStore(null);
    store.addGame({ date: DATE, time: '6:00 PM', field: '1', location: 'Kerr Park', week: 40, homeTeamId: HOME, awayTeamId: AWAY });
    store.ensureAdmin('admin@oakdale.local', 'Commish', 'admin-password');
    const mate = store.registerUser({ email: 'mate@example.com', name: 'Mate', password: 'password-123' });
    const rival = store.registerUser({ email: 'rival@example.com', name: 'Rival', password: 'password-123' });
    const boss = store.registerUser({ email: 'mgr@example.com', name: 'Mgr', password: 'password-123' });
    const pat = store.registerUser({ email: 'pat@example.com', name: 'Pat', password: 'password-123' });
    store.setUserTeam(mate.id, HOME);
    store.setUserTeam(pat.id, HOME);
    store.setUserTeam(rival.id, AWAY);
    store.setUserRole(boss.id, 'manager', HOME, false);
    store.setCheckIn(pat.id, 40, 'in');
    const app = createApp(store, { sessionSecret: 'test-secret' });
    const marks = async (agent: ReturnType<typeof request.agent> | ReturnType<typeof request>) => {
      const res = await agent.get(`/api/teams/${HOME}/roster`);
      expect(res.status).toBe(200);
      return Object.fromEntries((res.body.members as { name: string; checkIn: string | null }[]).map((m) => [m.name, m.checkIn]));
    };
    const login = async (email: string, password: string) => {
      const agent = request.agent(app);
      await agent.post('/api/auth/login').send({ email, password }).expect(200);
      return agent;
    };
    const hidden = { Mate: null, Pat: null };
    expect(await marks(request(app))).toEqual(hidden); // visitors
    expect(await marks(await login('rival@example.com', 'password-123'))).toEqual(hidden); // other team
    expect(await marks(await login('mate@example.com', 'password-123'))).toEqual({ Mate: null, Pat: 'in' }); // teammate
    expect(await marks(await login('mgr@example.com', 'password-123'))).toEqual({ Mate: null, Pat: 'in' }); // manager
    expect(await marks(await login('admin@oakdale.local', 'admin-password'))).toEqual({ Mate: null, Pat: 'in' }); // commissioner
  });
});
