import { scheduledStartMs } from './gameScoring.js';
import type { LeagueRegistry } from './leagues.js';
import type { PushService } from './push.js';
import type { LeagueStore } from './store.js';

/** Players who have not answered get one alert this long before first pitch. */
export const REMINDER_LEAD_MS = 8 * 60 * 60 * 1000;

export interface ReminderLeague {
  name: string;
  /** '' for Oakdale, '/l/<slug>' for the others. */
  basePath: string;
  store: LeagueStore;
}

/**
 * One alert per player per game week, only to people on a team who have not answered "in" or "out",
 * who have a device set up for alerts and have not turned alerts off. Sent once the game is within
 * eight hours and stopped at first pitch. Returns how many alerts were sent.
 */
export async function sendCheckInReminders(league: ReminderLeague, push: PushService, now = Date.now()): Promise<number> {
  const { store } = league;
  let sent = 0;
  const games = store.getSchedule().filter((g) => !g.played);
  for (const game of games) {
    const start = scheduledStartMs(game.date, game.time);
    if (start == null || now < start - REMINDER_LEAD_MS || now >= start) continue;
    const checkIns = store.getCheckInsForWeek(game.week);
    for (const teamId of [game.homeTeamId, game.awayTeamId]) {
      const home = store.getTeam(game.homeTeamId)?.name ?? 'Home';
      const away = store.getTeam(game.awayTeamId)?.name ?? 'Away';
      const waiting = store
        .getPlayingMemberNames(teamId)
        .filter((m) => !checkIns.has(m.id))
        .filter((m) => !store.hasCheckInReminder(m.id, game.week))
        .filter((m) => !store.isNoticeMuted(m.id));
      if (waiting.length === 0) continue;
      const subs = store.listPushSubscriptionsFor(waiting.map((m) => m.id));
      if (subs.length === 0) continue;
      const where = [game.time, game.location].filter(Boolean).join(' at ');
      const payload = {
        title: 'Are you in tonight?',
        body: `${away} at ${home}${where ? `, ${where}` : ''}`,
        url: `${league.basePath}/`,
        tag: `checkin-${game.week}`,
        actions: [
          { action: 'in', title: "I'm in" },
          { action: 'out', title: "Can't make it" },
        ],
        checkin: { week: game.week, endpoint: league.basePath ? `/api/l/${league.basePath.replace('/l/', '')}/checkin` : '/api/checkin' },
      };
      const reached = new Set<string>();
      for (const sub of subs) {
        const result = await push.send(sub, payload);
        if (result === 'gone') store.forgetPushEndpoint(sub.endpoint);
        if (result === 'ok') reached.add(sub.userId);
      }
      for (const userId of reached) {
        store.markCheckInReminder(userId, game.week);
        sent += 1;
      }
    }
  }
  return sent;
}

/** Checks every league every few minutes. A restart simply picks up where it left off, because each person is marked once alerted. */
export function startCheckInReminders(
  registry: LeagueRegistry,
  push: PushService,
  opts: { intervalMs?: number; defaultSlug?: string } = {},
): () => void {
  const defaultSlug = opts.defaultSlug ?? 'oakdale';
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      for (const info of registry.list()) {
        const store = registry.getStore(info.slug);
        if (!store) continue;
        try {
          await sendCheckInReminders(
            { name: info.name, basePath: info.slug === defaultSlug ? '' : `/l/${info.slug}`, store },
            push,
          );
        } catch (err) {
          console.error(`[oakdale-softball] check-in reminders failed for ${info.slug}:`, (err as Error).message);
        }
      }
    } finally {
      running = false;
    }
  };
  const first = setTimeout(() => void tick(), 30_000);
  const timer = setInterval(() => void tick(), opts.intervalMs ?? 5 * 60_000);
  first.unref();
  timer.unref();
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
