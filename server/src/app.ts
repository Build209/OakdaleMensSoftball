import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import cookieParser from 'cookie-parser';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { LeagueStore, MANAGERS_PER_TEAM } from './store.js';
import type { Game, LandingContent, Notice, PublicUser, TeamAttendance } from './types.js';
import {
  SESSION_COOKIE,
  SESSION_MAX_AGE_MS,
  createSessionToken,
  verifySessionToken,
} from './auth.js';
import {
  canEditLineup,
  canScoreLiveGame,
  canStartLiveGame,
  scheduledStartMs,
  scoringWindow,
  type ScoreSide,
  type ScoreStat,
} from './gameScoring.js';
import { FailureLimiter } from './rateLimit.js';
import { corsFor, jsonErrorHandler, securityHeaders } from './security.js';
import { parseSubscription, shortenForAlert, type PushService } from './push.js';
import type { IdentityDirectory } from './identities.js';
import { queuePlayerStatsSheetSync, registerPlayerStatsSheetRoutes } from './playerStatsSheetApi.js';
import type { BookPlayInput } from './scorebook.js';
import {
  collectNotifyEmails,
  createMailer,
  describeMailStatus,
  isDeliverableEmail,
  publicAppUrlFrom,
  sendSignupNotifications,
  buildTestEmail,
  type Mailer,
} from './mailer.js';

export interface AppOptions {
  clientDist?: string;
  sessionSecret?: string;
  secureCookies?: boolean;
  mailer?: Mailer;
  notifyEmail?: string;
  adminEmail?: string;
  publicAppUrl?: string;
  /** Failed logins allowed per IP+email per window before a 429. Default 8 per 15 minutes. */
  loginMaxFailures?: number;
  loginWindowMs?: number;
  /** Session cookie name; leagues on one server each get their own so logins never mix. */
  cookieName?: string;
  /** Set for leagues other than Oakdale so their emails use the league's own name. */
  leagueName?: string;
  /** Shared logins across leagues. Without it the league keeps its own passwords, as before. */
  identities?: IdentityDirectory;
  /** Share one limiter across leagues so a password cannot be guessed once per league. */
  loginLimiter?: FailureLimiter;
  /** Where this league's logo is kept (the platform provides it). Without it the logo route is off. */
  setLogo?: (value: unknown) => void;
  /** Where this league's field address is kept (the platform provides it). */
  setFieldAddress?: (value: unknown) => void;
  getFieldAddress?: () => string | null;
  /** Sends phone and browser alerts. Without it the alert routes say they are off. */
  pushService?: PushService;
  /** Where this league lives on the site ('' for Oakdale, '/l/<slug>' for the others), so a tapped alert opens it. */
  basePath?: string;
}

// Augment Express Request with the authenticated user.
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: PublicUser;
    }
  }
}

export function createApp(store: LeagueStore, options: AppOptions = {}): Express {
  const sessionSecret = options.sessionSecret ?? 'dev-insecure-secret-change-me';
  const secureCookies = options.secureCookies ?? false;
  const cookieName = options.cookieName ?? SESSION_COOKIE;
  const mailer = options.mailer ?? createMailer();
  const publicAppUrl = options.publicAppUrl ?? publicAppUrlFrom();
  const notifyEmails = () =>
    collectNotifyEmails({
      envNotify: options.notifyEmail ?? process.env.SIGNUP_NOTIFY_EMAIL,
      adminEmail: options.adminEmail ?? process.env.ADMIN_EMAIL,
      adminUsers: store.listUsers(),
    });

  const loginLimiter =
    options.loginLimiter ??
    new FailureLimiter({
      maxFailures: options.loginMaxFailures ?? 8,
      windowMs: options.loginWindowMs ?? 15 * 60 * 1000,
    });
  const identities = options.identities;

  const app = express();
  // Behind Fly/Render/Cloudflare the real client IP is in X-Forwarded-For.
  if (secureCookies) app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(securityHeaders({ hsts: secureCookies }));
  app.use(corsFor(process.env.CORS_ORIGINS));
  // Photos are stored as data:image URLs (up to 800000 chars), so the JSON
  // body limit has to be well above Express's 100kb default.
  app.use(express.json({ limit: '2mb' }));
  app.use(cookieParser());

  // Attach the current user (if any) to every request.
  app.use((req: Request, _res: Response, next: NextFunction) => {
    const token = req.cookies?.[cookieName];
    if (token) {
      const uid = verifySessionToken(token, sessionSecret);
      if (uid) {
        const user = store.getUserById(uid);
        if (user) req.user = store.toPublicUser(user);
      }
    }
    next();
  });

  const requireAuth = (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      res.status(401).json({ error: 'You must be signed in' });
      return;
    }
    next();
  };

  const requireAdmin = (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      res.status(401).json({ error: 'You must be signed in' });
      return;
    }
    if (req.user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    next();
  };

  /** Admins can edit any team; managers only their assigned team. */
  const canManageTeam = (user: PublicUser | undefined, teamId: string): boolean => {
    if (!user) return false;
    if (user.role === 'admin') return true;
    return user.role === 'manager' && user.teamId === teamId;
  };

  /** Team members (any role on that team) and admins may read/post team chat. */
  const canAccessTeamChat = (user: PublicUser | undefined, teamId: string): boolean => {
    if (!user) return false;
    if (user.role === 'admin') return true;
    return user.teamId === teamId;
  };

  const setSessionCookie = (res: Response, userId: string) => {
    res.cookie(cookieName, createSessionToken(userId, sessionSecret), {
      httpOnly: true,
      sameSite: 'lax',
      secure: secureCookies,
      maxAge: SESSION_MAX_AGE_MS,
    });
  };

  const api = express.Router();

  api.get('/health', (_req: Request, res: Response) => {
    res.json({ status: 'ok', league: 'Oakdale Men\'s Softball' });
  });

  api.get('/maintenance', (_req: Request, res: Response) => {
    res.json({ maintenance: store.isMaintenance() });
  });

  api.put('/maintenance', requireAdmin, (req: Request, res: Response) => {
    const raw = req.body?.on ?? req.body?.maintenance;
    if (typeof raw !== 'boolean') {
      res.status(400).json({ error: 'on must be a boolean' });
      return;
    }
    res.json({ maintenance: store.setMaintenance(raw) });
  });

  // Visitors and signed-in players hit the down page; admin can still run the app.
  // Health stays 200 so the host does not recycle the machine.
  api.use((req: Request, res: Response, next: NextFunction) => {
    if (!store.isMaintenance()) {
      next();
      return;
    }
    if (req.user?.role === 'admin') {
      next();
      return;
    }
    const path = req.path;
    const openGet = req.method === 'GET' && (path === '/health' || path === '/theme' || path === '/maintenance');
    const openAuth = path === '/auth/login' || path === '/auth/logout' || path === '/auth/me';
    if (openGet || openAuth) {
      next();
      return;
    }
    res.status(503).json({
      error: 'The league app is down for maintenance.',
      maintenance: true,
    });
  });

  // ---- Auth --------------------------------------------------------------

  api.post('/auth/register', async (req: Request, res: Response) => {
    try {
      const { email, name, password } = req.body ?? {};
      if (typeof email !== 'string' || typeof password !== 'string' || (name !== undefined && typeof name !== 'string')) {
        res.status(400).json({ error: 'Email, name and password must be text' });
        return;
      }
      const limitKey = `${req.ip}|${String(email ?? '').trim().toLowerCase()}`;
      const existing = identities?.find(String(email ?? ''));
      let user: PublicUser;
      if (identities && existing) {
        // This email already has a login on the platform. Joining another league
        // proves it with that login's password (which is limited like a sign-in).
        const wait = loginLimiter.retryAfterSeconds(limitKey);
        if (wait > 0) {
          res.setHeader('Retry-After', String(wait));
          res.status(429).json({ error: 'Too many failed sign-in attempts. Try again in a few minutes.' });
          return;
        }
        if (store.getUserByEmail(existing.email)) {
          res.status(400).json({ error: 'An account with that email already exists' });
          return;
        }
        if (!identities.verify(existing.email, String(password ?? ''))) {
          loginLimiter.recordFailure(limitKey);
          res.status(400).json({
            error: 'That email already has an account. Use the same password to join this league.',
          });
          return;
        }
        loginLimiter.reset(limitKey);
        user = store.registerUser({
          email,
          name: typeof name === 'string' && name.trim() ? name : existing.name,
          passwordHash: existing.passwordHash,
        });
      } else {
        user = store.registerUser({ email, name, password });
        const hash = store.getPasswordHash(user.email);
        if (identities && hash) identities.ensure(user.email, user.name, hash);
      }
      try {
        await sendSignupNotifications({
          mailer,
          user,
          notifyEmails: notifyEmails(),
          publicAppUrl,
          league: options.leagueName ? { name: options.leagueName } : undefined,
        });
      } catch (mailErr) {
        console.error('[oakdale-softball] signup email failed', mailErr);
      }
      setSessionCookie(res, user.id);
      res.status(201).json(user);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  api.post('/auth/login', (req: Request, res: Response) => {
    const { email, password } = req.body ?? {};
    if (typeof email !== 'string' || typeof password !== 'string') {
      res.status(400).json({ error: 'Email and password are required' });
      return;
    }
    const limitKey = `${req.ip}|${String(email ?? '').trim().toLowerCase()}`;
    const wait = loginLimiter.retryAfterSeconds(limitKey);
    if (wait > 0) {
      res.setHeader('Retry-After', String(wait));
      res.status(429).json({ error: 'Too many failed sign-in attempts. Try again in a few minutes.' });
      return;
    }
    const shared = identities?.find(String(email ?? ''));
    let user: PublicUser | null = null;
    if (identities && shared) {
      // The shared login is the source of truth for the password.
      if (identities.verify(shared.email, String(password ?? ''))) {
        if (!store.getUserByEmail(shared.email)) {
          loginLimiter.reset(limitKey);
          res.status(403).json({
            error: 'You do not have an account in this league yet. Choose Create account and use the same email and password to join.',
            needsJoin: true,
          });
          return;
        }
        store.setPasswordHashByEmail(shared.email, shared.passwordHash);
        user = store.authenticate(email, password);
      }
    } else {
      user = store.authenticate(email, password);
      const hash = user ? store.getPasswordHash(user.email) : undefined;
      if (identities && user && hash) identities.ensure(user.email, user.name, hash);
    }
    if (!user) {
      loginLimiter.recordFailure(limitKey);
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }
    loginLimiter.reset(limitKey);
    setSessionCookie(res, user.id);
    res.json(user);
  });

  api.post('/auth/logout', (_req: Request, res: Response) => {
    res.clearCookie(cookieName);
    res.json({ ok: true });
  });

  api.get('/auth/me', (req: Request, res: Response) => {
    res.json({ user: req.user ?? null });
  });

  api.put('/auth/profile', requireAuth, (req: Request, res: Response) => {
    try {
      const { name, position, number, photoUrl, onRoster, skillLevel, phone, sharePhone, waiverUrl } = req.body ?? {};
      const updated = store.updateProfile(req.user!.id, {
        name,
        position,
        number,
        photoUrl,
        onRoster,
        skillLevel,
        phone,
        sharePhone,
        waiverUrl,
      });
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  api.put('/auth/team', requireAuth, (req: Request, res: Response) => {
    if (req.user!.role === 'manager') {
      res.status(400).json({ error: 'Managers play for the team they manage' });
      return;
    }
    if (req.user!.role !== 'player') {
      res.status(400).json({ error: 'Your team is managed by the league' });
      return;
    }
    const { teamId } = req.body ?? {};
    if (teamId !== null && typeof teamId !== 'string') {
      res.status(400).json({ error: 'teamId must be a string or null' });
      return;
    }
    if (teamId !== null) {
      // Joining needs the team's approval; see POST /join-requests.
      res.status(403).json({ error: 'Request to join instead — a team manager has to approve new players.' });
      return;
    }
    if (!store.isFreeAgencyOpen()) {
      res.status(400).json({ error: 'Free agency closed when playoffs begin' });
      return;
    }
    try {
      const updated = store.setUserTeam(req.user!.id, null);
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // ---- Public reads ------------------------------------------------------

  api.get('/teams', (_req: Request, res: Response) => {
    res.json(store.getTeams());
  });

  api.get('/team-board', (req: Request, res: Response) => {
    res.json(store.getTeamBoard(req.user));
  });

  api.get('/players/:id', (req: Request, res: Response) => {
    const profile = store.getPublicPlayer(req.params.id, req.user);
    if (!profile) {
      res.status(404).json({ error: 'Player not found' });
      return;
    }
    res.json(profile);
  });

  api.get('/waivers/pending', requireAuth, (req: Request, res: Response) => {
    if (req.user!.role !== 'admin' && req.user!.role !== 'manager') {
      res.status(403).json({ error: 'Admin or team manager access required' });
      return;
    }
    res.json(store.listPendingWaivers(req.user!));
  });

  api.post('/players/:id/waiver', requireAuth, (req: Request, res: Response) => {
    if (req.user!.role !== 'admin' && req.user!.role !== 'manager') {
      res.status(403).json({ error: 'Admin or team manager access required' });
      return;
    }
    const status = (req.body ?? {}).status;
    if (status !== 'approved' && status !== 'rejected') {
      res.status(400).json({ error: "status must be 'approved' or 'rejected'" });
      return;
    }
    try {
      res.json(store.reviewWaiver(req.user!, req.params.id, status));
    } catch (err) {
      const message = (err as Error).message;
      res.status(message.includes('only review') ? 403 : 400).json({ error: message });
    }
  });

  // ---- Join requests (player asks; manager/admin approves) ---------------

  api.get('/join-requests', requireAuth, (req: Request, res: Response) => {
    res.json(store.listJoinRequests(req.user!));
  });

  api.post('/join-requests', requireAuth, (req: Request, res: Response) => {
    try {
      res.status(201).json(store.createJoinRequest(req.user!, (req.body ?? {}).teamId));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  api.post('/join-requests/:id/respond', requireAuth, (req: Request, res: Response) => {
    const accept = (req.body ?? {}).accept;
    if (typeof accept !== 'boolean') {
      res.status(400).json({ error: 'accept must be true or false' });
      return;
    }
    try {
      res.json(store.respondJoinRequest(req.user!, req.params.id, accept));
    } catch (err) {
      const message = (err as Error).message;
      res.status(message.includes('only respond') ? 403 : 400).json({ error: message });
    }
  });

  api.delete('/join-requests/:id', requireAuth, (req: Request, res: Response) => {
    try {
      res.json(store.cancelJoinRequest(req.user!, req.params.id));
    } catch (err) {
      const message = (err as Error).message;
      res.status(message.includes('only cancel') ? 403 : 400).json({ error: message });
    }
  });

  api.get('/fa-invites', requireAuth, (req: Request, res: Response) => {
    res.json(store.listFaInvites(req.user!));
  });

  api.post('/fa-invites', requireAuth, (req: Request, res: Response) => {
    const toUserId = (req.body ?? {}).userId;
    if (typeof toUserId !== 'string' || !toUserId) {
      res.status(400).json({ error: 'userId is required' });
      return;
    }
    try {
      res.status(201).json(store.createFaInvite(req.user!, toUserId));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  api.post('/fa-invites/:id/respond', requireAuth, (req: Request, res: Response) => {
    const accept = (req.body ?? {}).accept;
    if (typeof accept !== 'boolean') {
      res.status(400).json({ error: 'accept must be true or false' });
      return;
    }
    try {
      res.json(store.respondFaInvite(req.user!, req.params.id, accept));
    } catch (err) {
      const message = (err as Error).message;
      res.status(message.includes('not for you') ? 403 : 400).json({ error: message });
    }
  });

  api.delete('/fa-invites/:id', requireAuth, (req: Request, res: Response) => {
    try {
      res.json(store.cancelFaInvite(req.user!, req.params.id));
    } catch (err) {
      const message = (err as Error).message;
      res.status(message.includes('only cancel') ? 403 : 400).json({ error: message });
    }
  });

  api.get('/standings', (_req: Request, res: Response) => {
    res.json(store.getStandings());
  });

  api.get('/schedule', (req: Request, res: Response) => {
    res.json(withTeamNames(store, req.user));
  });

  api.get('/games/:id', (req: Request, res: Response) => {
    const game = store.getGame(req.params.id);
    if (!game) {
      res.status(404).json({ error: 'Game not found' });
      return;
    }
    res.json(decorateGame(store, game, req.user));
  });

  api.get('/current-week', (_req: Request, res: Response) => {
    res.json(store.getCurrentWeek());
  });

  api.get('/teams/:id/roster', (req: Request, res: Response) => {
    const team = store.getTeam(req.params.id);
    if (!team) {
      res.status(404).json({ error: 'Team not found' });
      return;
    }
    const managers = store.getTeamManagers(team.id);
    // Who is coming is for the team, its manager and the commissioner. Everyone else only sees the counts.
    const seesAttendance = req.user?.role === 'admin' || req.user?.teamId === team.id;
    res.json({
      team,
      roster: store.getRoster(team.id),
      members: store.getTeamMembers(team.id).map((m) => (seesAttendance ? m : { ...m, checkIn: null })),
      manager: managers[0] ?? null,
      managers,
      managerSpots: MANAGERS_PER_TEAM,
      currentWeek: store.getCurrentWeek(),
      freeAgencyOpen: store.isFreeAgencyOpen(),
    });
  });

  api.post('/checkin', requireAuth, (req: Request, res: Response) => {
    const week = Number((req.body ?? {}).week);
    const status = (req.body ?? {}).status;
    if (!Number.isInteger(week)) {
      res.status(400).json({ error: 'week is not a scheduled week' });
      return;
    }
    if (status !== 'in' && status !== 'out' && status !== null) {
      res.status(400).json({ error: "status must be 'in', 'out', or null" });
      return;
    }
    if (!req.user!.teamId) {
      res.status(400).json({ error: 'You must be on a team to check in' });
      return;
    }
    try {
      const next = store.setCheckIn(req.user!.id, week, status);
      res.json({ ok: true, week, status: next });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  api.get('/rules', (_req: Request, res: Response) => {
    res.json({ rules: store.getRules() });
  });

  // ---- Landing page (public read; admin write) --------------------------

  api.get('/landing', (_req: Request, res: Response) => {
    res.json(store.getLanding());
  });

  api.put('/landing', requireAdmin, (req: Request, res: Response) => {
    try {
      const { headline, body, imageUrl, countdownLabel, countdownTarget } = req.body ?? {};
      const payload: Partial<LandingContent> = {};
      if (headline !== undefined) payload.headline = headline;
      if (body !== undefined) payload.body = body;
      if (imageUrl !== undefined) payload.imageUrl = imageUrl;
      if (countdownLabel !== undefined) payload.countdownLabel = countdownLabel;
      if (countdownTarget !== undefined) payload.countdownTarget = countdownTarget;
      res.json(store.setLanding(payload));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // ---- Color scheme (public read; admin write) --------------------------

  api.get('/theme', (_req: Request, res: Response) => {
    res.json(store.getTheme());
  });

  api.put('/theme', requireAdmin, (req: Request, res: Response) => {
    try {
      res.json(store.setTheme(req.body));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // ---- League logo (optional; the commissioner sets it, everyone sees it through the league list) ----

  api.put('/logo', requireAdmin, (req: Request, res: Response) => {
    if (!options.setLogo) {
      res.status(404).json({ error: 'Logos are not available here' });
      return;
    }
    try {
      options.setLogo((req.body as { logo?: unknown } | undefined)?.logo);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // ---- Field address (required for every league; only that league's commissioner changes it) ----

  // The address is private to the league: only the commissioner and people placed on a team (a player a
  // manager approved, or a manager the commissioner approved) can read it. Visitors and free agents cannot.
  api.get('/field-address', requireAuth, (req: Request, res: Response) => {
    const user = req.user!;
    const allowed = user.role === 'admin' || ((user.role === 'manager' || user.role === 'player') && Boolean(user.teamId));
    if (!allowed) {
      res.status(403).json({ error: 'The field address is shared once you are on a team in this league' });
      return;
    }
    res.set('Cache-Control', 'no-store');
    res.json({ fieldAddress: options.getFieldAddress?.() ?? null });
  });

  api.put('/field-address', requireAdmin, (req: Request, res: Response) => {
    if (!options.setFieldAddress) {
      res.status(404).json({ error: 'Field address is not available here' });
      return;
    }
    try {
      options.setFieldAddress((req.body as { fieldAddress?: unknown } | undefined)?.fieldAddress);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // ---- Team group chat (team members + admins) --------------------------

  api.get('/teams/:id/messages', requireAuth, (req: Request, res: Response) => {
    const team = store.getTeam(req.params.id);
    if (!team) {
      res.status(404).json({ error: 'Team not found' });
      return;
    }
    if (!canAccessTeamChat(req.user, team.id)) {
      res.status(403).json({ error: 'You can only access your own team chat' });
      return;
    }
    res.json(store.getTeamMessages(team.id));
  });

  api.post('/teams/:id/messages', requireAuth, (req: Request, res: Response) => {
    const team = store.getTeam(req.params.id);
    if (!team) {
      res.status(404).json({ error: 'Team not found' });
      return;
    }
    if (!canAccessTeamChat(req.user, team.id)) {
      res.status(403).json({ error: 'You can only access your own team chat' });
      return;
    }
    try {
      const message = store.addTeamMessage({
        teamId: team.id,
        userId: req.user!.id,
        authorName: req.user!.name,
        text: (req.body ?? {}).text,
      });
      res.status(201).json(message);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // ---- Rules management (admin only) ------------------------------------

  api.put('/rules', requireAdmin, (req: Request, res: Response) => {
    const { rules } = req.body ?? {};
    if (typeof rules !== 'string') {
      res.status(400).json({ error: 'rules must be a string' });
      return;
    }
    if (rules.length > 20000) {
      res.status(400).json({ error: 'rules must be 20000 characters or fewer' });
      return;
    }
    res.json({ rules: store.setRules(rules) });
  });

  // ---- Team management (admin creates; admin or the team's manager edits) --

  api.post('/teams', requireAdmin, (req: Request, res: Response) => {
    try {
      const team = store.createTeam((req.body ?? {}).name);
      res.status(201).json(team);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  api.get('/scoring-settings', requireAdmin, (_req: Request, res: Response) => {
    res.json(store.getScoringSettings());
  });

  api.put('/scoring-settings', requireAdmin, (req: Request, res: Response) => {
    try {
      const { scoringBy, umpireIds } = req.body ?? {};
      res.json(store.setScoringSettings(scoringBy, umpireIds));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  api.get('/team-limit', (_req: Request, res: Response) => {
    res.json({ limit: store.getTeamLimit(), count: store.countTeams() });
  });

  api.put('/team-limit', requireAdmin, (req: Request, res: Response) => {
    try {
      const limit = store.setTeamLimit((req.body ?? {}).limit);
      res.json({ limit, count: store.countTeams() });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  api.post('/team-signups', requireAdmin, (req: Request, res: Response) => {
    try {
      const b = req.body ?? {};
      const result = store.addTeamWithManager({
        teamName: b.teamName,
        managerName: b.managerName,
        managerEmail: b.managerEmail,
        onRoster: b.onRoster,
      });
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  api.delete('/teams/:id', requireAdmin, (req: Request, res: Response) => {
    if (!store.getTeam(req.params.id)) {
      res.status(404).json({ error: 'Team not found' });
      return;
    }
    const played = store.countPlayedGames(req.params.id);
    if (played > 0 && (req.body ?? {}).force !== true) {
      res.status(409).json({
        error: `This team has ${played} finished game${played === 1 ? '' : 's'} that count in the standings. Deleting it removes them.`,
        playedGames: played,
      });
      return;
    }
    store.deleteTeam(req.params.id);
    res.json({ ok: true });
  });

  // ---- Notices: commissioner -> whole league, manager -> own team ----------

  // Alerts go to everyone the message is for, except the sender and anyone who turned alerts off.
  // The notice already shows on every home screen; this only adds the phone or browser alert.
  async function deliverNoticePush(notice: Notice): Promise<void> {
    const push = options.pushService;
    if (!push) return;
    try {
      const recipients = store
        .listUsers()
        .filter((u) => u.id !== notice.authorId)
        .filter((u) => (notice.scope === 'league' ? true : u.teamId === notice.teamId))
        .filter((u) => !store.isNoticeMuted(u.id))
        .map((u) => u.id);
      const payload = {
        title: notice.scope === 'team' ? `${options.leagueName ?? "Oakdale Men's Softball"} · team` : (options.leagueName ?? "Oakdale Men's Softball"),
        body: shortenForAlert(`${notice.authorName}: ${notice.text}`),
        url: `${options.basePath ?? ''}/`,
        tag: `notice-${notice.id}`,
      };
      for (const sub of store.listPushSubscriptionsFor(recipients)) {
        const result = await push.send(sub, payload);
        if (result === 'gone') store.forgetPushEndpoint(sub.endpoint);
      }
    } catch (err) {
      console.error('[oakdale-softball] push delivery failed:', (err as Error).message);
    }
  }

  // Game alerts go to the players and managers of both teams and the commissioner, except the person
  // who started or finished the game and anyone who turned alerts off.
  async function deliverGamePush(game: Game, actorId: string, title: string, body: string, tag: string): Promise<void> {
    const push = options.pushService;
    if (!push) return;
    try {
      const recipients = store
        .listUsers()
        .filter((u) => u.id !== actorId)
        .filter((u) => u.role === 'admin' || u.teamId === game.homeTeamId || u.teamId === game.awayTeamId)
        .filter((u) => !store.isNoticeMuted(u.id))
        .map((u) => u.id);
      const payload = {
        title,
        body: shortenForAlert(body),
        url: `${options.basePath ?? ''}/games/${game.id}`,
        tag,
      };
      for (const sub of store.listPushSubscriptionsFor(recipients)) {
        const result = await push.send(sub, payload);
        if (result === 'gone') store.forgetPushEndpoint(sub.endpoint);
      }
    } catch (err) {
      console.error('[oakdale-softball] game alert failed:', (err as Error).message);
    }
  }

  function teamNameOf(id: string): string {
    return store.getTeam(id)?.name ?? id;
  }

  function announceGameStarted(game: Game, actorId: string): void {
    void deliverGamePush(
      game,
      actorId,
      'Game started',
      `${teamNameOf(game.awayTeamId)} at ${teamNameOf(game.homeTeamId)} is underway.`,
      `game-start-${game.id}`,
    );
  }

  function announceGameFinal(gameId: string, actorId: string): void {
    const game = store.getGame(gameId);
    if (!game) return;
    const away = teamNameOf(game.awayTeamId);
    const home = teamNameOf(game.homeTeamId);
    const awayRuns = game.awayScore ?? 0;
    const homeRuns = game.homeScore ?? 0;
    void deliverGamePush(game, actorId, 'Final', `${away} ${awayRuns}, ${home} ${homeRuns}`, `game-final-${game.id}`);
  }

  // `subscribed` says whether the device named in ?endpoint= is already set up for this person.
  api.get('/push/config', requireAuth, (req: Request, res: Response) => {
    const endpoint = typeof req.query.endpoint === 'string' ? req.query.endpoint : '';
    res.json({
      publicKey: options.pushService?.publicKey ?? null,
      subscribed: endpoint.length > 0 && endpoint.length <= 600 && store.hasPushSubscription(req.user!.id, endpoint),
    });
  });

  api.post('/push/subscribe', requireAuth, (req: Request, res: Response) => {
    if (!options.pushService) {
      res.status(503).json({ error: 'Alerts are not available right now' });
      return;
    }
    const sub = parseSubscription(req.body);
    if (!sub) {
      res.status(400).json({ error: 'That device cannot receive alerts' });
      return;
    }
    store.addPushSubscription(req.user!.id, sub);
    res.status(201).json({ ok: true });
  });

  api.post('/push/unsubscribe', requireAuth, (req: Request, res: Response) => {
    const endpoint = (req.body ?? {}).endpoint;
    if (typeof endpoint !== 'string' || endpoint.length > 600) {
      res.status(400).json({ error: 'Missing device' });
      return;
    }
    store.removePushSubscription(req.user!.id, endpoint);
    res.json({ ok: true });
  });

  api.get('/notices', requireAuth, (req: Request, res: Response) => {
    const user = req.user!;
    res.json({
      notices: store.listNoticesFor(user.teamId ?? null),
      muted: store.isNoticeMuted(user.id),
    });
  });

  api.post('/notices', requireAuth, (req: Request, res: Response) => {
    const user = req.user!;
    const { scope, text } = req.body ?? {};
    let teamId: string | null = null;
    if (scope === 'league') {
      if (user.role !== 'admin') {
        res.status(403).json({ error: 'Only the league commissioner can message the whole league' });
        return;
      }
    } else if (scope === 'team') {
      // Admins must say which team; managers can only use their own.
      teamId = user.role === 'admin' ? (req.body ?? {}).teamId : user.teamId;
      if (typeof teamId !== 'string' || !teamId || !store.getTeam(teamId)) {
        res.status(400).json({ error: 'Pick a team' });
        return;
      }
      if (!canManageTeam(user, teamId)) {
        res.status(403).json({ error: 'You can only message your own team' });
        return;
      }
    } else {
      res.status(400).json({ error: 'scope must be league or team' });
      return;
    }
    if (store.countRecentNotices(user.id) >= 20) {
      res.status(429).json({ error: 'That is a lot of messages for one day. Try again tomorrow.' });
      return;
    }
    try {
      const notice = store.addNotice({ scope, teamId, authorId: user.id, authorName: user.name, text });
      void deliverNoticePush(notice);
      res.status(201).json(notice);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  api.delete('/notices/:id', requireAuth, (req: Request, res: Response) => {
    const user = req.user!;
    const notice = store.getNotice(req.params.id);
    if (!notice) {
      res.status(404).json({ error: 'Message not found' });
      return;
    }
    const allowed =
      user.role === 'admin' || notice.authorId === user.id || (notice.scope === 'team' && notice.teamId !== null && canManageTeam(user, notice.teamId));
    if (!allowed) {
      res.status(403).json({ error: 'You can only remove your own messages' });
      return;
    }
    store.deleteNotice(notice.id);
    res.json({ ok: true });
  });

  api.put('/notices/preferences', requireAuth, (req: Request, res: Response) => {
    const { muted } = req.body ?? {};
    if (typeof muted !== 'boolean') {
      res.status(400).json({ error: 'muted must be true or false' });
      return;
    }
    store.setNoticeMuted(req.user!.id, muted);
    res.json({ muted });
  });

  api.put('/teams/:id', requireAuth, (req: Request, res: Response) => {
    if (!store.getTeam(req.params.id)) {
      res.status(404).json({ error: 'Team not found' });
      return;
    }
    if (!canManageTeam(req.user, req.params.id)) {
      res.status(403).json({ error: 'You can only manage your own team' });
      return;
    }
    try {
      const team = store.renameTeam(req.params.id, (req.body ?? {}).name);
      res.json(team);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  api.put('/teams/:id/photo', requireAuth, (req: Request, res: Response) => {
    if (!store.getTeam(req.params.id)) {
      res.status(404).json({ error: 'Team not found' });
      return;
    }
    if (!canManageTeam(req.user, req.params.id)) {
      res.status(403).json({ error: 'You can only manage your own team' });
      return;
    }
    try {
      const { photoUrl } = req.body ?? {};
      const team = store.setTeamPhoto(req.params.id, photoUrl ?? null);
      res.json(team);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // ---- Roster management (admin or the team's manager) ------------------

  api.post('/players', requireAuth, (req: Request, res: Response) => {
    try {
      const { teamId, name, number, position } = req.body ?? {};
      if (!canManageTeam(req.user, teamId)) {
        res.status(403).json({ error: 'You can only manage your own team' });
        return;
      }
      const player = store.addPlayer({ teamId, name, number, position });
      res.status(201).json(player);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  api.delete('/players/:id', requireAuth, (req: Request, res: Response) => {
    const player = store.getPlayer(req.params.id);
    if (!player) {
      res.status(404).json({ error: 'Player not found' });
      return;
    }
    if (!canManageTeam(req.user, player.teamId)) {
      res.status(403).json({ error: 'You can only manage your own team' });
      return;
    }
    store.removePlayer(player.id);
    res.json({ ok: true });
  });

  // ---- Schedule generation (admin only) ---------------------------------

  api.post('/schedule/generate', requireAdmin, (req: Request, res: Response) => {
    try {
      const { startDate, weeks, location, fields, earlyTime, lateTime, confirmReplace } = req.body ?? {};
      const played = store.countAllPlayedGames();
      if (played > 0 && confirmReplace !== true) {
        res.status(409).json({
          error: `The schedule has ${played} finished game${played === 1 ? '' : 's'}. A new schedule erases every game, score and stat.`,
          playedGames: played,
        });
        return;
      }
      if (startDate !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(String(startDate))) {
        res.status(400).json({ error: 'startDate must be a YYYY-MM-DD date' });
        return;
      }
      if (startDate !== undefined && Number.isNaN(Date.parse(`${startDate}T00:00:00Z`))) {
        res.status(400).json({ error: 'startDate must be a real date' });
        return;
      }
      let weekCount: number | undefined;
      if (weeks !== undefined && weeks !== null && weeks !== '') {
        const n = Number(weeks);
        if (!Number.isInteger(n) || n < 1 || n > 30) {
          res.status(400).json({ error: 'weeks must be a positive integer ≤ 30' });
          return;
        }
        weekCount = n;
      }
      const text = (value: unknown, label: string): string | undefined => {
        if (value === undefined || value === null || value === '') return undefined;
        const v = String(value).trim();
        if (v.length > 60) throw new Error(`${label} must be 60 characters or fewer`);
        return v;
      };
      let fieldList: string[] | undefined;
      if (fields !== undefined && fields !== null) {
        if (!Array.isArray(fields)) throw new Error('fields must be a list of field names');
        fieldList = fields.map((f) => String(f).trim()).filter(Boolean);
        if (fieldList.length > 12) throw new Error('Use 12 fields or fewer');
        if (fieldList.some((f) => f.length > 60)) throw new Error('Field names must be 60 characters or fewer');
        if (fieldList.length === 0) fieldList = undefined;
      }
      store.generateSchedule({
        startDate,
        weeks: weekCount,
        location: text(location, 'Location'),
        fields: fieldList,
        earlyTime: text(earlyTime, 'First game time'),
        lateTime: text(lateTime, 'Second game time'),
      });
      res.status(201).json(withTeamNames(store, req.user));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // ---- Individual game edits (admin only) -------------------------------

  api.post('/games', requireAdmin, (req: Request, res: Response) => {
    try {
      const b = req.body ?? {};
      const game = store.addGame({
        date: b.date,
        time: b.time,
        field: b.field,
        location: b.location,
        week: b.week,
        homeTeamId: b.homeTeamId,
        awayTeamId: b.awayTeamId,
      });
      res.status(201).json(decorateGame(store, game, req.user));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  api.put('/games/:id', requireAdmin, (req: Request, res: Response) => {
    if (!store.getGame(req.params.id)) {
      res.status(404).json({ error: 'Game not found' });
      return;
    }
    try {
      const b = req.body ?? {};
      const game = store.updateGame(req.params.id, {
        date: b.date,
        time: b.time,
        field: b.field,
        location: b.location,
        week: b.week,
        homeTeamId: b.homeTeamId,
        awayTeamId: b.awayTeamId,
      });
      res.json(decorateGame(store, game, req.user));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  api.delete('/games/:id', requireAdmin, (req: Request, res: Response) => {
    if (!store.getGame(req.params.id)) {
      res.status(404).json({ error: 'Game not found' });
      return;
    }
    store.deleteGame(req.params.id);
    res.json({ ok: true });
  });

  // ---- Score reporting (admin, or any player/manager on either team) ----

  api.post('/games/:id/result', requireAuth, (req: Request, res: Response) => {
    try {
      const game = store.getGame(req.params.id);
      if (!game) {
        res.status(404).json({ error: 'Game not found' });
        return;
      }
      if (!canScoreGame(req.user, game, store)) {
        res.status(403).json({ error: scoreDeniedMessage(req.user, game, store) });
        return;
      }
      const held = holderBlock(store, req.user!, game);
      if (held) {
        res.status(409).json({ error: held });
        return;
      }
      if (store.bookActive(game.id)) {
        res.status(409).json({ error: BOOK_ACTIVE_MESSAGE });
        return;
      }
      const { homeScore, awayScore } = req.body ?? {};
      const updated = store.recordResult(req.params.id, Number(homeScore), Number(awayScore), req.user!.id);
      store.addAudit(game.id, req.user!, `Entered the score: away ${Number(awayScore)}, home ${Number(homeScore)}`);
      if (store.finalizeGame(req.params.id, req.user!.id)) announceGameFinal(req.params.id, req.user!.id);
      store.clearScorer(req.params.id);
      res.json(decorateGame(store, updated, req.user));
      queuePlayerStatsSheetSync(store);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  api.post('/games/:id/scorelog/start', requireAuth, (req: Request, res: Response) => {
    try {
      const game = store.getGame(req.params.id);
      if (!game) {
        res.status(404).json({ error: 'Game not found' });
        return;
      }
      if (!canKeepScore(req.user, game, store)) {
        res.status(403).json({ error: scoreDeniedMessage(req.user, game, store) });
        return;
      }
      if (!canStartGame(req.user, game, store)) {
        res.status(403).json({
          error: 'Live scorekeeping opens two hours before first pitch and stays open through the 24-hour grace window.',
        });
        return;
      }
      const alreadyStarted = Boolean(store.getGameLog(game.id)?.liveStartedAt);
      store.startLiveGame(game.id, req.user!.id);
      if (!alreadyStarted) {
        store.setScorer(game.id, req.user!.id, req.user!.name);
        store.addAudit(game.id, req.user!, 'Started the game and took the scorebook');
      }
      if (!alreadyStarted) announceGameStarted(game, req.user!.id);
      res.json(decorateGame(store, store.getGame(game.id)!, req.user));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  api.post('/games/:id/scorelog/stat', requireAuth, (req: Request, res: Response) => {
    try {
      const game = store.getGame(req.params.id);
      if (!game) {
        res.status(404).json({ error: 'Game not found' });
        return;
      }
      if (!canScoreGame(req.user, game, store)) {
        res.status(403).json({ error: scoreDeniedMessage(req.user, game, store) });
        return;
      }
      const held = holderBlock(store, req.user!, game);
      if (held) {
        res.status(409).json({ error: held });
        return;
      }
      if (isFinal(store, game)) {
        res.status(409).json({ error: FINAL_LOCKED_MESSAGE });
        return;
      }
      if (store.bookActive(game.id)) {
        res.status(409).json({ error: BOOK_ACTIVE_MESSAGE });
        return;
      }
      const { side, stat, delta } = req.body ?? {};
      store.bumpScoreStat(game.id, side as ScoreSide, stat as ScoreStat, Number(delta), req.user!.id);
      store.addAudit(game.id, req.user!, `${side} ${stat} ${Number(delta) > 0 ? '+1' : '-1'}`);
      res.json(decorateGame(store, store.getGame(game.id)!, req.user));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  api.post('/games/:id/scorelog/play', requireAuth, (req: Request, res: Response) => {
    try {
      const game = store.getGame(req.params.id);
      if (!game) {
        res.status(404).json({ error: 'Game not found' });
        return;
      }
      if (!canScoreGame(req.user, game, store)) {
        res.status(403).json({ error: scoreDeniedMessage(req.user, game, store) });
        return;
      }
      const held = holderBlock(store, req.user!, game);
      if (held) {
        res.status(409).json({ error: held });
        return;
      }
      if (isFinal(store, game)) {
        res.status(409).json({ error: FINAL_LOCKED_MESSAGE });
        return;
      }
      if (store.bookActive(game.id)) {
        res.status(409).json({ error: BOOK_ACTIVE_MESSAGE });
        return;
      }
      store.recordPlay(game.id, req.body?.result, req.user!.id);
      store.addAudit(game.id, req.user!, `Recorded a play: ${String(req.body?.result)}`);
      res.json(decorateGame(store, store.getGame(game.id)!, req.user));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  api.post('/games/:id/scorelog/play/undo', requireAuth, (req: Request, res: Response) => {
    try {
      const game = store.getGame(req.params.id);
      if (!game) {
        res.status(404).json({ error: 'Game not found' });
        return;
      }
      if (!canScoreGame(req.user, game, store)) {
        res.status(403).json({ error: scoreDeniedMessage(req.user, game, store) });
        return;
      }
      const held = holderBlock(store, req.user!, game);
      if (held) {
        res.status(409).json({ error: held });
        return;
      }
      if (isFinal(store, game)) {
        res.status(409).json({ error: FINAL_LOCKED_MESSAGE });
        return;
      }
      if (store.bookActive(game.id)) {
        res.status(409).json({ error: BOOK_ACTIVE_MESSAGE });
        return;
      }
      store.undoLastPlay(game.id, req.user!.id);
      store.addAudit(game.id, req.user!, 'Took back the last play');
      res.json(decorateGame(store, store.getGame(game.id)!, req.user));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  api.post('/games/:id/scorelog/outs', requireAuth, (req: Request, res: Response) => {
    try {
      const game = store.getGame(req.params.id);
      if (!game) {
        res.status(404).json({ error: 'Game not found' });
        return;
      }
      if (!canScoreGame(req.user, game, store)) {
        res.status(403).json({ error: scoreDeniedMessage(req.user, game, store) });
        return;
      }
      const held = holderBlock(store, req.user!, game);
      if (held) {
        res.status(409).json({ error: held });
        return;
      }
      if (isFinal(store, game)) {
        res.status(409).json({ error: FINAL_LOCKED_MESSAGE });
        return;
      }
      if (store.bookActive(game.id)) {
        res.status(409).json({ error: BOOK_ACTIVE_MESSAGE });
        return;
      }
      const { delta } = req.body ?? {};
      store.bumpCurrentOuts(game.id, Number(delta), req.user!.id);
      store.addAudit(game.id, req.user!, `Outs ${Number(delta) > 0 ? '+1' : '-1'}`);
      res.json(decorateGame(store, store.getGame(game.id)!, req.user));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  api.put('/games/:id/lineups/:teamId', requireAuth, (req: Request, res: Response) => {
    try {
      const game = store.getGame(req.params.id);
      if (!game) {
        res.status(404).json({ error: 'Game not found' });
        return;
      }
      const teamId = req.params.teamId;
      if (teamId !== game.homeTeamId && teamId !== game.awayTeamId) {
        res.status(404).json({ error: 'Team is not playing in this game' });
        return;
      }
      if (!canManageTeam(req.user, teamId)) {
        res.status(403).json({ error: 'You can only set the lineup for your own team' });
        return;
      }
      const { scheduledMs } = scoringFor(store, game);
      if (!canEditLineup(scheduledMs, Date.now(), req.user!.role === 'admin')) {
        res.status(403).json({
          error: 'Lineups lock 24 hours before first pitch. Managers can set the batting order before then.',
        });
        return;
      }
      store.setGameLineup(game.id, teamId, req.body?.playerIds ?? [], req.user!.id);
      res.json(decorateGame(store, store.getGame(game.id)!, req.user));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  api.post('/games/:id/scorelog/inning', requireAuth, (req: Request, res: Response) => {
    try {
      const game = store.getGame(req.params.id);
      if (!game) {
        res.status(404).json({ error: 'Game not found' });
        return;
      }
      if (!canScoreGame(req.user, game, store)) {
        res.status(403).json({ error: scoreDeniedMessage(req.user, game, store) });
        return;
      }
      const held = holderBlock(store, req.user!, game);
      if (held) {
        res.status(409).json({ error: held });
        return;
      }
      if (isFinal(store, game)) {
        res.status(409).json({ error: FINAL_LOCKED_MESSAGE });
        return;
      }
      if (store.bookActive(game.id)) {
        res.status(409).json({ error: BOOK_ACTIVE_MESSAGE });
        return;
      }
      const { side, inning, delta } = req.body ?? {};
      store.bumpInningRun(game.id, side as ScoreSide, Number(inning), Number(delta), req.user!.id);
      store.addAudit(game.id, req.user!, `${side} runs in inning ${Number(inning)} ${Number(delta) > 0 ? '+1' : '-1'}`);
      res.json(decorateGame(store, store.getGame(game.id)!, req.user));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  api.post('/games/:id/scorelog/final', requireAuth, (req: Request, res: Response) => {
    try {
      const game = store.getGame(req.params.id);
      if (!game) {
        res.status(404).json({ error: 'Game not found' });
        return;
      }
      if (!canScoreGame(req.user, game, store)) {
        res.status(403).json({ error: scoreDeniedMessage(req.user, game, store) });
        return;
      }
      const held = holderBlock(store, req.user!, game);
      if (held) {
        res.status(409).json({ error: held });
        return;
      }
      if (!store.getGameLog(game.id)?.liveStartedAt) {
        res.status(409).json({ error: 'Start the game before calling it final.' });
        return;
      }
      if (store.finalizeGame(game.id, req.user!.id)) announceGameFinal(game.id, req.user!.id);
      store.addAudit(game.id, req.user!, 'Called the game final');
      store.clearScorer(game.id);
      res.json(decorateGame(store, store.getGame(game.id)!, req.user));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  api.post('/games/:id/scorelog/reopen', requireAuth, (req: Request, res: Response) => {
    try {
      const game = store.getGame(req.params.id);
      if (!game) {
        res.status(404).json({ error: 'Game not found' });
        return;
      }
      if (!canScoreGame(req.user, game, store)) {
        res.status(403).json({ error: scoreDeniedMessage(req.user, game, store) });
        return;
      }
      const held = holderBlock(store, req.user!, game);
      if (held) {
        res.status(409).json({ error: held });
        return;
      }
      store.reopenGame(game.id, req.user!.id);
      store.addAudit(game.id, req.user!, 'Reopened the game');
      res.json(decorateGame(store, store.getGame(game.id)!, req.user));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // ---- Who is keeping the book ----

  function bookOpenGuard(req: Request, res: Response): Game | null {
    const game = store.getGame(req.params.id);
    if (!game) {
      res.status(404).json({ error: 'Game not found' });
      return null;
    }
    if (!canScoreGame(req.user, game, store)) {
      res.status(403).json({ error: scoreDeniedMessage(req.user, game, store) });
      return null;
    }
    if (isFinal(store, game)) {
      res.status(409).json({ error: FINAL_LOCKED_MESSAGE });
      return null;
    }
    return game;
  }

  api.post('/games/:id/scorer/take', requireAuth, (req: Request, res: Response) => {
    const game = bookOpenGuard(req, res);
    if (!game) return;
    const holder = store.getScorer(game.id);
    if (holder && holder.userId !== req.user!.id && !isGameManager(req.user, game) && !scorerIdle(store, game.id)) {
      res.status(409).json({
        error: `${holder.name} is still keeping score. A manager or the commissioner can take the book, or you can after 10 minutes without scoring.`,
      });
      return;
    }
    if (!holder || holder.userId !== req.user!.id) {
      store.setScorer(game.id, req.user!.id, req.user!.name);
      store.addAudit(game.id, req.user!, holder ? `Took the scorebook from ${holder.name}` : 'Took the scorebook');
    }
    res.json(decorateGame(store, game, req.user));
  });

  api.post('/games/:id/scorer/release', requireAuth, (req: Request, res: Response) => {
    const game = bookOpenGuard(req, res);
    if (!game) return;
    const holder = store.getScorer(game.id);
    if (holder && holder.userId !== req.user!.id && !isGameManager(req.user, game)) {
      res.status(403).json({ error: 'Only the scorekeeper, a manager or the commissioner can hand off the book.' });
      return;
    }
    if (holder) {
      store.clearScorer(game.id);
      store.addAudit(
        game.id,
        req.user!,
        holder.userId === req.user!.id ? 'Handed off the scorebook' : `Took the scorebook away from ${holder.name}`,
      );
    }
    res.json(decorateGame(store, game, req.user));
  });

  api.get('/games/:id/history', requireAuth, (req: Request, res: Response) => {
    const game = store.getGame(req.params.id);
    if (!game) {
      res.status(404).json({ error: 'Game not found' });
      return;
    }
    if (!isGameManager(req.user, game)) {
      res.status(403).json({ error: 'Only the commissioner and the two managers can see who scored what.' });
      return;
    }
    res.json({ history: store.listAudit(game.id) });
  });

  // ---- Scorebook: record, fix and take back plays, with runners ----

  function bookInput(body: unknown): BookPlayInput {
    const b = (body ?? {}) as Record<string, unknown>;
    return {
      result: b.result as BookPlayInput['result'],
      batterTo: b.batterTo as BookPlayInput['batterTo'],
      moves: b.moves as BookPlayInput['moves'],
      rbi: b.rbi as BookPlayInput['rbi'],
      errors: b.errors as BookPlayInput['errors'],
      fielders: b.fielders as BookPlayInput['fielders'],
      ball: b.ball as BookPlayInput['ball'],
    };
  }

  function bookGuard(req: Request, res: Response): Game | null {
    const game = store.getGame(req.params.id);
    if (!game) {
      res.status(404).json({ error: 'Game not found' });
      return null;
    }
    if (!canScoreGame(req.user, game, store)) {
      res.status(403).json({ error: scoreDeniedMessage(req.user, game, store) });
      return null;
    }
    const held = holderBlock(store, req.user!, game);
    if (held) {
      res.status(409).json({ error: held });
      return null;
    }
    if (isFinal(store, game)) {
      res.status(409).json({ error: FINAL_LOCKED_MESSAGE });
      return null;
    }
    if (!store.getGameLog(game.id)?.liveStartedAt) {
      res.status(409).json({ error: 'Start the game before scoring plays.' });
      return null;
    }
    return game;
  }

  api.post('/games/:id/scorebook/play', requireAuth, (req: Request, res: Response) => {
    try {
      const game = bookGuard(req, res);
      if (!game) return;
      store.recordBookPlay(game.id, bookInput(req.body), req.user!.id);
      const added = store.getScorebook(game)?.pas.at(-1);
      if (added) store.addAudit(game.id, req.user!, `Recorded: ${added.name}, ${added.text}`);
      res.json(decorateGame(store, store.getGame(game.id)!, req.user));
      queuePlayerStatsSheetSync(store);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  api.put('/games/:id/scorebook/play/:eventId', requireAuth, (req: Request, res: Response) => {
    try {
      const game = bookGuard(req, res);
      if (!game) return;
      store.editBookPlay(game.id, Number(req.params.eventId), bookInput(req.body), req.user!.id);
      const fixed = store.getScorebook(game)?.pas.find((p) => p.id === Number(req.params.eventId));
      if (fixed) store.addAudit(game.id, req.user!, `Fixed a play: ${fixed.name}, inning ${fixed.inning}, now ${fixed.text}`);
      res.json(decorateGame(store, store.getGame(game.id)!, req.user));
      queuePlayerStatsSheetSync(store);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  api.post('/games/:id/scorebook/undo', requireAuth, (req: Request, res: Response) => {
    try {
      const game = bookGuard(req, res);
      if (!game) return;
      const lastPa = store.getScorebook(game)?.pas.at(-1);
      store.undoBookPlay(game.id, req.user!.id);
      store.addAudit(game.id, req.user!, lastPa ? `Took back: ${lastPa.name}, ${lastPa.text}` : 'Took back the last play');
      res.json(decorateGame(store, store.getGame(game.id)!, req.user));
      queuePlayerStatsSheetSync(store);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // ---- User & role management (admin only) ------------------------------

  api.get('/members', requireAuth, (req: Request, res: Response) => {
    if (req.user!.role !== 'admin' && req.user!.role !== 'manager') {
      res.status(403).json({ error: 'Admin or team manager access required' });
      return;
    }
    res.json(store.listPlayerAccounts());
  });

  api.post('/users/:id/team', requireAuth, (req: Request, res: Response) => {
    const target = store.getUserById(req.params.id);
    if (!target) {
      res.status(400).json({ error: 'Unknown user' });
      return;
    }
    if (target.role === 'manager') {
      res.status(400).json({ error: 'Managers play for the team they manage' });
      return;
    }
    if (target.role !== 'player') {
      res.status(400).json({ error: 'Only player accounts can be assigned to a team' });
      return;
    }
    const { teamId } = req.body ?? {};
    if (teamId !== null && typeof teamId !== 'string') {
      res.status(400).json({ error: 'teamId must be a string or null' });
      return;
    }

    const actor = req.user!;
    if (actor.role === 'admin') {
      // Admins may assign a player to any team (or none).
    } else if (actor.role === 'manager') {
      const ownTeam = actor.teamId;
      if (!ownTeam) {
        res.status(403).json({ error: 'You can only manage your own team' });
        return;
      }
      const addingToOwn = teamId === ownTeam;
      const removingFromOwn = teamId === null && target.teamId === ownTeam;
      if (!addingToOwn && !removingFromOwn) {
        res.status(403).json({ error: 'You can only add or remove players on your own team' });
        return;
      }
      if (addingToOwn && target.teamId && target.teamId !== ownTeam) {
        res.status(403).json({ error: 'You can only pick up free agents' });
        return;
      }
      if (addingToOwn && !target.teamId && !store.isFreeAgencyOpen()) {
        res.status(400).json({ error: 'Free agency closed when playoffs begin' });
        return;
      }
    } else {
      res.status(403).json({ error: 'Admin or team manager access required' });
      return;
    }

    try {
      const updated = store.setUserTeam(target.id, teamId);
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  api.get('/users', requireAdmin, (_req: Request, res: Response) => {
    res.json(store.listUsers());
  });

  api.post('/users/:id/role', requireAdmin, (req: Request, res: Response) => {
    try {
      const { role, teamId, onRoster } = req.body ?? {};
      if (role === 'admin') {
        res.status(400).json({ error: 'Admin access cannot be granted' });
        return;
      }
      if (!['manager', 'player'].includes(role)) {
        res.status(400).json({ error: 'role must be manager or player' });
        return;
      }
      if (req.params.id === req.user!.id) {
        res.status(400).json({ error: 'You cannot remove your own admin access' });
        return;
      }
      const plays = typeof onRoster === 'boolean' ? onRoster : undefined;
      const updated = store.setUserRole(req.params.id, role, teamId ?? null, plays);
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // ---- Manager email authorizations (admin only) ------------------------

  api.get('/manager-emails', requireAdmin, (_req: Request, res: Response) => {
    res.json(store.listManagerAuthorizations());
  });

  api.post('/manager-emails', requireAdmin, (req: Request, res: Response) => {
    const { emails, teamId, onRoster } = req.body ?? {};
    if (typeof teamId !== 'string' || !teamId) {
      res.status(400).json({ error: 'teamId is required' });
      return;
    }
    if (!store.getTeam(teamId)) {
      res.status(400).json({ error: `Unknown team: ${teamId}` });
      return;
    }
    const parsed = parseEmails(emails);
    if (parsed.length === 0) {
      res.status(400).json({ error: 'At least one valid-looking email is required' });
      return;
    }
    try {
      res.json(store.authorizeManagers(parsed, teamId, onRoster !== false));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  api.delete('/manager-emails/:email', requireAdmin, (req: Request, res: Response) => {
    let email = req.params.email ?? '';
    try {
      email = decodeURIComponent(email);
    } catch {
      // already decoded
    }
    res.json(store.revokeManagerAuthorization(email));
  });

  // ---- TEST DATA (simulation, admin only) --------------------------------

  api.post('/admin/test-data/generate', requireAdmin, (_req: Request, res: Response) => {
    try {
      const summary = store.generateTestData();
      if (summary.alreadySeeded) {
        res.status(409).json({ error: 'Test data already seeded', ...summary });
        return;
      }
      res.json(summary);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  api.post('/admin/test-data/clear', requireAdmin, (_req: Request, res: Response) => {
    try {
      res.json(store.clearTestData());
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  registerPlayerStatsSheetRoutes(api, store, requireAdmin);

  api.get('/mail', requireAdmin, (_req: Request, res: Response) => {
    res.json(
      describeMailStatus({
        mailer,
        notifyEmails: notifyEmails(),
        publicAppUrl,
      }),
    );
  });

  api.post('/mail/test', requireAdmin, async (req: Request, res: Response) => {
    if (!mailer.configured) {
      res.status(503).json({ error: 'Email is not configured. Set RESEND_API_KEY or SMTP settings.' });
      return;
    }
    const recipients = notifyEmails();
    const to = isDeliverableEmail(req.user?.email) ? req.user!.email.toLowerCase() : recipients[0];
    if (!to) {
      res.status(400).json({
        error: 'No deliverable address to send a test to. Set SIGNUP_NOTIFY_EMAIL to a real inbox.',
      });
      return;
    }
    try {
      await mailer.send(buildTestEmail(to, publicAppUrl, options.leagueName ? { name: options.leagueName } : undefined));
      res.json({ ok: true, to });
    } catch (err) {
      res.status(502).json({ error: (err as Error).message });
    }
  });

  app.use('/api', api);

  const dist = options.clientDist;
  if (dist && existsSync(dist)) {
    app.use(express.static(dist));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(join(dist, 'index.html'));
    });
  }

  app.use(jsonErrorHandler);
  return app;
}

const EMPTY_ATTENDANCE: TeamAttendance = { in: 0, out: 0, none: 0, total: 0 };

function isOnGameTeam(user: PublicUser | undefined, game: Game): boolean {
  return Boolean(user?.teamId && (user.teamId === game.homeTeamId || user.teamId === game.awayTeamId));
}

/**
 * Who may keep score: the commissioner, the managers of the two teams, and players of the two teams who told the league
 * they are coming that week. A player who is not coming can watch, not score.
 */
function canKeepScore(user: PublicUser | undefined, game: Game, store: LeagueStore): boolean {
  if (!user) return false;
  if (user.role === 'admin') return true;
  // The commissioner picks who keeps score: umpires (then only they can) or the players who are there.
  if (store.getScoringBy() === 'umpires') return store.isUmpire(user.id);
  if (!isOnGameTeam(user, game)) return false;
  if (user.role === 'manager') return true;
  return store.isCheckedIn(user.id, game.week);
}

/** How long the book can sit untouched before anyone who is there can take it. */
const SCORER_IDLE_MS = 10 * 60 * 1000;

function isGameManager(user: PublicUser | undefined, game: Game): boolean {
  return Boolean(user && (user.role === 'admin' || (user.role === 'manager' && isOnGameTeam(user, game))));
}

function scorerIdle(store: LeagueStore, gameId: string, nowMs = Date.now()): boolean {
  const holder = store.getScorer(gameId);
  return Boolean(holder && nowMs - Date.parse(holder.lastActionAt) >= SCORER_IDLE_MS);
}

/** One person keeps the book at a time. Whoever scores first takes it; everyone else watches. Null means go ahead. */
function holderBlock(store: LeagueStore, user: PublicUser, game: Game): string | null {
  const holder = store.getScorer(game.id);
  if (!holder) {
    store.setScorer(game.id, user.id, user.name);
    store.addAudit(game.id, user, 'Took the scorebook');
    return null;
  }
  if (holder.userId === user.id) {
    store.touchScorer(game.id);
    return null;
  }
  return `${holder.name} is keeping score. A manager or the commissioner can take the book over, or anyone who is there can after 10 minutes without scoring.`;
}

const BOOK_ACTIVE_MESSAGE = 'This game is being scored in the scorebook. Change plays there.';
const FINAL_LOCKED_MESSAGE = 'This game is final. Tap Reopen to change the score.';

function isFinal(store: LeagueStore, game: Game): boolean {
  return Boolean(store.getGameLog(game.id)?.finalizedAt);
}

function scoreDeniedMessage(user: PublicUser | undefined, game: Game, store: LeagueStore): string {
  if (canKeepScore(user, game, store)) {
    return 'Scoring is closed for this game. Whoever is keeping score can do it during the game and for 24 hours after.';
  }
  if (store.getScoringBy() === 'umpires') {
    return 'In this league the umpires keep score. You can watch the game live here.';
  }
  if (isOnGameTeam(user, game) && user?.role === 'player') {
    return 'Only players who said they are coming can keep score. Tap "I\'m going" for this week, then try again.';
  }
  return 'You can only keep score for your own team\'s games';
}

function scoringFor(store: LeagueStore, game: Game, nowMs = Date.now()) {
  const log = store.getGameLog(game.id);
  const scheduledMs = scheduledStartMs(game.date, game.time);
  const liveStartedAtMs = log?.liveStartedAt ? Date.parse(log.liveStartedAt) : null;
  const window = scoringWindow(scheduledMs, Number.isNaN(liveStartedAtMs ?? NaN) ? null : liveStartedAtMs, nowMs);
  return { log, scheduledMs, liveStartedAtMs: Number.isNaN(liveStartedAtMs ?? NaN) ? null : liveStartedAtMs, window };
}

function canStartGame(user: PublicUser | undefined, game: Game, store: LeagueStore, nowMs = Date.now()): boolean {
  if (!canKeepScore(user, game, store)) return false;
  const { scheduledMs, liveStartedAtMs } = scoringFor(store, game, nowMs);
  return canStartLiveGame(scheduledMs, liveStartedAtMs, nowMs, user?.role === 'admin');
}

function canScoreGame(user: PublicUser | undefined, game: Game, store: LeagueStore, nowMs = Date.now()): boolean {
  if (!canKeepScore(user, game, store)) return false;
  const { window } = scoringFor(store, game, nowMs);
  return canScoreLiveGame(window, user?.role === 'admin');
}

function decorateGame(
  store: LeagueStore,
  game: Game,
  user?: PublicUser,
  attendance?: Map<string, TeamAttendance>,
) {
  const teams = new Map(store.getTeams().map((t) => [t.id, t.name]));
  const { log, window, scheduledMs, liveStartedAtMs } = scoringFor(store, game);
  const isAdmin = user?.role === 'admin';
  const keeps = canKeepScore(user, game, store);
  const scorer = store.getScorer(game.id);
  return {
    ...game,
    homeTeamName: teams.get(game.homeTeamId) ?? game.homeTeamId,
    awayTeamName: teams.get(game.awayTeamId) ?? game.awayTeamId,
    homeAttendance: attendance?.get(`${game.homeTeamId}:${game.week}`) ?? EMPTY_ATTENDANCE,
    awayAttendance: attendance?.get(`${game.awayTeamId}:${game.week}`) ?? EMPTY_ATTENDANCE,
    box: store.getGameBox(game, log),
    plays: store.listGamePlays(game.id),
    scorebook: store.getScorebook(game),
    lineups: (() => {
      const awayIds = store.getLineupSlots(game.id, game.awayTeamId).slots.map((slot) => slot.id);
      const homeIds = store.getLineupSlots(game.id, game.homeTeamId).slots.map((slot) => slot.id);
      const stats = store.getPlayerStatsMap([...awayIds, ...homeIds]);
      return {
        away: store.buildGameLineup(game, game.awayTeamId, user, Date.now(), stats),
        home: store.buildGameLineup(game, game.homeTeamId, user, Date.now(), stats),
      };
    })(),
    scoring: {
      phase: window.phase,
      open: window.open,
      opensAt: window.opensAt,
      liveEndsAt: window.liveEndsAt,
      closesAt: window.closesAt,
      liveStartedAt: log?.liveStartedAt ?? null,
      final: Boolean(log?.finalizedAt),
      finalizedAt: log?.finalizedAt ?? null,
      canStart: keeps && canStartLiveGame(scheduledMs, liveStartedAtMs, Date.now(), isAdmin),
      canScore:
        keeps && canScoreLiveGame(window, isAdmin) && !log?.finalizedAt && (!scorer || scorer.userId === user?.id),
      scorer: scorer
        ? { userId: scorer.userId, name: scorer.name, mine: scorer.userId === user?.id, idle: scorerIdle(store, game.id) }
        : null,
      canTake:
        keeps &&
        canScoreLiveGame(window, isAdmin) &&
        !log?.finalizedAt &&
        Boolean(log?.liveStartedAt) &&
        Boolean(scorer) &&
        scorer!.userId !== user?.id &&
        (isGameManager(user, game) || scorerIdle(store, game.id)),
      canHandOff:
        keeps && Boolean(scorer) && (scorer!.userId === user?.id || isGameManager(user, game)) && !log?.finalizedAt,
      by: store.getScoringBy(),
      needsCheckIn: store.getScoringBy() === 'players' && Boolean(user) && !keeps && isOnGameTeam(user, game) && user?.role === 'player',
      canSeeHistory: isGameManager(user, game),
      canReopen: keeps && canScoreLiveGame(window, isAdmin) && Boolean(log?.finalizedAt),
    },
  };
}

function withTeamNames(store: LeagueStore, user?: PublicUser) {
  const games = store.getSchedule();
  const attendance = store.getAttendanceForGames(games);
  return games.map((g) => decorateGame(store, g, user, attendance));
}

/** Split a string or string[] of emails on commas / whitespace / newlines. */
function parseEmails(input: unknown): string[] {
  const chunks: string[] = [];
  if (typeof input === 'string') {
    chunks.push(input);
  } else if (Array.isArray(input)) {
    for (const item of input) {
      if (typeof item === 'string') chunks.push(item);
    }
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const chunk of chunks) {
    for (const part of chunk.split(/[\s,]+/)) {
      const email = part.trim().toLowerCase();
      if (!email) continue;
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) continue;
      if (seen.has(email)) continue;
      seen.add(email);
      out.push(email);
    }
  }
  return out;
}
