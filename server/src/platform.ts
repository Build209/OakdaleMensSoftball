import { createHmac } from 'node:crypto';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import cookieParser from 'cookie-parser';
import { createApp, type AppOptions } from './app.js';
import { corsFor, jsonErrorHandler, securityHeaders } from './security.js';
import { SESSION_COOKIE, verifySessionToken } from './auth.js';
import { DEFAULT_LEAGUE_SLUG, LeagueError, type LeagueRegistry } from './leagues.js';
import { publicAppUrlFrom } from './mailer.js';
import { FailureLimiter } from './rateLimit.js';

export interface PlatformOptions extends AppOptions {
  /** Anyone may create a league. Off by default; turn on with ALLOW_LEAGUE_SIGNUP=true. */
  allowLeagueSignup?: boolean;
  /** League creations allowed per IP per hour. */
  createMaxPerHour?: number;
}

export const DEFAULT_WELCOME =
  'Welcome to Softball Leagues. Find your league below to see its schedule, standings and teams, or start a league of your own.';
export const MAX_WELCOME_LENGTH = 600;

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
  outer.disable('x-powered-by');
  outer.use(securityHeaders({ hsts: secureCookies }));
  outer.use(corsFor(process.env.CORS_ORIGINS));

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
  const defaultApp = createApp(defaultStore, {
    ...shared,
    setLogo: (value) => registry.setLogo(DEFAULT_LEAGUE_SLUG, value),
    setFieldAddress: (value) => registry.setFieldAddress(DEFAULT_LEAGUE_SLUG, value),
    getFieldAddress: () => registry.get(DEFAULT_LEAGUE_SLUG)?.fieldAddress ?? null,
  });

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
        basePath: `/l/${slug}`,
        // Never notify the Oakdale commissioner about another league's sign-ups.
        notifyEmail: '',
        adminEmail: info?.ownerEmail ?? '',
        publicAppUrl: `${(options.publicAppUrl ?? publicAppUrlFrom()).replace(/\/+$/, '')}/l/${slug}`,
        setLogo: (value) => registry.setLogo(slug, value),
        setFieldAddress: (value) => registry.setFieldAddress(slug, value),
        getFieldAddress: () => registry.get(slug)?.fieldAddress ?? null,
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

  // The platform owner is the Oakdale admin account whose email is ADMIN_EMAIL (that is David). No league
  // commissioner or other admin counts, so nobody else can change the front-page welcome.
  const isPlatformOwner = (req: Request): boolean => {
    const ownerEmail = (options.adminEmail ?? '').trim().toLowerCase();
    const token = (req.cookies as Record<string, string> | undefined)?.[SESSION_COOKIE];
    if (!ownerEmail || !token) return false;
    const userId = verifySessionToken(token, master);
    const user = userId ? defaultStore.getUserById(userId) : undefined;
    return Boolean(user && user.role === 'admin' && user.email.toLowerCase() === ownerEmail);
  };
  const welcomeText = () => registry.getSetting('welcome') || DEFAULT_WELCOME;

  outer.get('/api/platform', cookieParser(), (req: Request, res: Response) => {
    res.set('Cache-Control', 'no-store');
    res.json({ signupOpen: Boolean(options.allowLeagueSignup), welcome: welcomeText(), owner: isPlatformOwner(req) });
  });

  outer.put('/api/platform/welcome', cookieParser(), json, (req: Request, res: Response) => {
    if (!isPlatformOwner(req)) {
      res.status(403).json({ error: 'Only the platform owner can change the welcome message' });
      return;
    }
    const text = (req.body as { text?: unknown } | undefined)?.text;
    if (typeof text !== 'string') {
      res.status(400).json({ error: 'text must be a string' });
      return;
    }
    const trimmed = text.trim();
    if (trimmed.length > MAX_WELCOME_LENGTH) {
      res.status(400).json({ error: `Welcome message must be ${MAX_WELCOME_LENGTH} characters or fewer` });
      return;
    }
    // An empty message puts the standard welcome back.
    registry.setSetting('welcome', trimmed);
    res.json({ welcome: welcomeText() });
  });

  // The public league list, A to Z, narrowed by ?q= (name, address, city, state, description).
  // Public details only, never emails. Capped so one request cannot grow without bound.
  const publicLeague = (l: {
    slug: string;
    name: string;
    city: string | null;
    state: string | null;
    description: string | null;
    lat?: number | null;
    lng?: number | null;
    hasLogo?: boolean;
    logoVersion?: string | null;
  }) => ({
    slug: l.slug,
    name: l.name,
    city: l.city,
    state: l.state,
    description: l.description,
    lat: l.lat ?? null,
    lng: l.lng ?? null,
    // The picture is served separately so the league list stays small. Null means "show the letter".
    logoUrl: l.hasLogo ? `/api/leagues/${l.slug}/logo?v=${encodeURIComponent(l.logoVersion ?? '')}` : null,
  });
  outer.get('/api/leagues', (req: Request, res: Response) => {
    const q = String(req.query.q ?? '').trim().slice(0, 80);
    res.json(registry.search(q).map(publicLeague));
  });

  // A league's logo as a picture. Only PNG, JPEG, WebP and GIF are ever stored, and the response is
  // locked down so it can never be treated as a page.
  outer.get('/api/leagues/:slug/logo', (req: Request, res: Response) => {
    const logo = registry.getLogo(String(req.params.slug));
    const match = logo ? /^data:(image\/[a-z]+);base64,(.+)$/.exec(logo) : null;
    if (!match) {
      res.status(404).json({ error: 'No logo' });
      return;
    }
    res.set({
      'Content-Type': match[1],
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'public, max-age=86400',
    });
    res.send(Buffer.from(match[2], 'base64'));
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
        fieldAddress: str(body.fieldAddress),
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
      background_color: '#0E0E0E',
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
  outer.use(jsonErrorHandler);
  return outer;
}
