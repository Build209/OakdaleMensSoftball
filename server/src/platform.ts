import { createHmac } from 'node:crypto';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import { createApp, type AppOptions } from './app.js';
import { SESSION_COOKIE } from './auth.js';
import { DEFAULT_LEAGUE_SLUG, LeagueError, type LeagueRegistry } from './leagues.js';
import { publicAppUrlFrom } from './mailer.js';
import { FailureLimiter } from './rateLimit.js';

export interface PlatformOptions extends AppOptions {
  /** Anyone may create a league. Off by default; turn on with ALLOW_LEAGUE_SIGNUP=true. */
  allowLeagueSignup?: boolean;
  /** League creations allowed per IP per hour. */
  createMaxPerHour?: number;
}

/** Each league signs its sessions with its own key, so a cookie is useless anywhere else. */
export function leagueSecret(master: string, slug: string): string {
  return createHmac('sha256', master).update(`league:${slug}`).digest('hex');
}

/**
 * One server, many leagues:
 *   /api/l/:slug/...   a specific league (its own database, logins and cookie)
 *   /api/leagues       public league directory lookups and (optional) sign-up
 *   everything else    the original Oakdale league, exactly as before
 */
export function createPlatformApp(registry: LeagueRegistry, options: PlatformOptions = {}): Express {
  const master = options.sessionSecret ?? 'dev-insecure-secret-change-me';
  const secureCookies = options.secureCookies ?? false;
  const outer = express();
  if (secureCookies) outer.set('trust proxy', 1);

  const defaultStore = registry.getStore(DEFAULT_LEAGUE_SLUG)!;
  // One shared login and one shared sign-in limiter, so every league accepts the same account
  // and a password cannot be guessed once per league.
  const loginLimiter = new FailureLimiter({
    maxFailures: options.loginMaxFailures ?? 8,
    windowMs: options.loginWindowMs ?? 15 * 60 * 1000,
  });
  const shared: AppOptions = {
    ...options,
    identities: registry.identities,
    loginLimiter,
  };
  const defaultApp = createApp(defaultStore, shared);

  const appFor = (slug: string): Express | undefined => {
    const entry = registry.entry(slug);
    if (!entry) return undefined;
    let app = (entry.app as Express | undefined) ?? undefined;
    if (!app) {
      const info = registry.get(slug);
      app = createApp(entry.store, {
        ...shared,
        clientDist: undefined,
        sessionSecret: leagueSecret(master, slug),
        cookieName: `${SESSION_COOKIE}_${slug}`,
        leagueName: info?.name,
        // Never notify the Oakdale commissioner about another league's sign-ups.
        notifyEmail: '',
        adminEmail: info?.ownerEmail ?? '',
        publicAppUrl: `${(options.publicAppUrl ?? publicAppUrlFrom()).replace(/\/+$/, '')}/l/${slug}`,
      });
      entry.app = app;
    }
    return app;
  };

  const createLimiter = new FailureLimiter({
    maxFailures: options.createMaxPerHour ?? 5,
    windowMs: 3600_000,
  });
  const json = express.json({ limit: '10kb' });

  outer.use('/api/leagues', cors({ origin: true, credentials: true }));

  outer.get('/api/platform', (_req: Request, res: Response) => {
    res.json({ signupOpen: Boolean(options.allowLeagueSignup) });
  });

  // The public league list, A to Z, narrowed by ?q= (name, address, city, state, description).
  // Public details only, never emails. Capped so one request cannot grow without bound.
  const publicLeague = (l: { slug: string; name: string; city: string | null; state: string | null; description: string | null }) => ({
    slug: l.slug,
    name: l.name,
    city: l.city,
    state: l.state,
    description: l.description,
  });
  outer.get('/api/leagues', (req: Request, res: Response) => {
    const q = String(req.query.q ?? '').trim().slice(0, 80);
    res.json(registry.search(q).map(publicLeague));
  });

  outer.get('/api/leagues/:slug', (req: Request, res: Response) => {
    const info = registry.get(String(req.params.slug));
    if (!info) {
      res.status(404).json({ error: 'League not found' });
      return;
    }
    res.json(publicLeague(info));
  });

  outer.post('/api/leagues', json, (req: Request, res: Response) => {
    if (!options.allowLeagueSignup) {
      res.status(403).json({ error: 'League sign-up is not open yet' });
      return;
    }
    const key = req.ip ?? 'unknown';
    const wait = createLimiter.retryAfterSeconds(key);
    if (wait > 0) {
      res.set('Retry-After', String(wait));
      res.status(429).json({
        error: 'Too many leagues created from this connection. Try again later.',
      });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === 'string' ? v : '');
    try {
      const league = registry.create({
        name: str(body.name),
        slug: str(body.slug) || undefined,
        adminEmail: str(body.adminEmail),
        adminName: str(body.adminName),
        adminPassword: str(body.adminPassword),
        city: str(body.city),
        state: str(body.state),
        description: str(body.description),
      });
      // Only successful creations count (they are what uses disk); typos do not lock anyone out.
      createLimiter.recordFailure(key);
      res.status(201).json(publicLeague(league));
    } catch (err) {
      if (err instanceof LeagueError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('[oakdale-softball] League creation failed:', err);
      res.status(500).json({ error: 'Could not create the league' });
    }
  });

  // Installable-app manifest for one league, so "Add to Home Screen" opens that league.
  outer.get('/api/l/:slug/manifest.webmanifest', (req: Request, res: Response) => {
    const info = registry.get(String(req.params.slug));
    if (!info) {
      res.status(404).json({ error: 'League not found' });
      return;
    }
    const base = `/l/${info.slug}/`;
    res.type('application/manifest+json').json({
      name: info.name,
      short_name: info.name.length > 12 ? `${info.name.slice(0, 11).trim()}…` : info.name,
      description: `Standings, schedule and rosters for ${info.name}.`,
      theme_color: '#1d3557',
      background_color: '#1d3557',
      display: 'standalone',
      orientation: 'portrait',
      start_url: base,
      scope: base,
      categories: ['sports'],
      icons: [
        { src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' },
        { src: '/pwa-512x512.png', sizes: '512x512', type: 'image/png' },
        {
          src: '/maskable-icon-512x512.png',
          sizes: '512x512',
          type: 'image/png',
          purpose: 'maskable',
        },
      ],
    });
  });

  outer.use('/api/l/:slug', (req: Request, res: Response, next: NextFunction) => {
    const slug = String(req.params.slug);
    const app = appFor(slug);
    if (!app) {
      res.status(404).json({ error: 'League not found' });
      return;
    }
    const release = registry.hold(slug);
    res.on('close', release);
    // The league app serves its routes under /api, so restore that prefix.
    req.url = `/api${req.url === '/' ? '' : req.url}`;
    app(req, res, next);
  });

  outer.use(defaultApp);
  return outer;
}
