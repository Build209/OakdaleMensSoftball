import { cityCoordinates } from './geo.js';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { LeagueStore } from './store.js';
import { isDeliverableEmail } from './mailer.js';
import { IdentityDirectory, linkExistingAccounts } from './identities.js';
import { US_STATES, normalizeState } from './usStates.js';

/** The original league. It keeps using the existing database file, so nothing moves. */
export const DEFAULT_LEAGUE_SLUG = 'oakdale';

const RESERVED_SLUGS = new Set([
  'api', 'admin', 'l', 'leagues', 'league', 'www', 'app', 'static', 'assets', 'login',
  'signup', 'register', 'health', 'new', 'create', 'help', 'support', 'privacy', 'terms',
  'sw', 'manifest', 'favicon', 'icons', 'null', 'undefined',
]);

export interface LeagueInfo {
  slug: string;
  name: string;
  ownerEmail: string | null;
  createdAt: string;
  city: string | null;
  /** Two-letter US state code. */
  state: string | null;
  description: string | null;
  /** City-level map position, worked out from city and state. Null when the city is not recognized. */
  lat: number | null;
  lng: number | null;
  /** True when the league uploaded a logo. Without one the app shows the first letter of the name. */
  hasLogo: boolean;
  /** Street address of the league's field or park. Required for every new league; the commissioner keeps it up to date. */
  fieldAddress: string | null;
  /** Changes whenever the logo does, so browsers fetch the new picture. */
  logoVersion: string | null;
}

/** Every column except the logo picture itself, which is large and read on its own. */
const LEAGUE_COLUMNS =
  'slug, name, ownerEmail, createdAt, city, state, description, lat, lng, (logo IS NOT NULL) AS hasLogo, fieldAddress, logoUpdatedAt AS logoVersion';

type LeagueRow = Omit<LeagueInfo, 'hasLogo'> & { hasLogo: number };
const toInfo = (row: LeagueRow): LeagueInfo => ({ ...row, hasLogo: Boolean(row.hasLogo) });

/** Pictures a league may use as its logo. Never SVG: an SVG opened on its own page can run scripts. */
const LOGO_PATTERN = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/;
export const MAX_LOGO_CHARS = 300_000;

/** A valid logo data URL, or null to clear it. */
export function normalizeLogo(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') throw new LeagueError('The logo must be a PNG, JPEG, WebP or GIF picture');
  if (value.length > MAX_LOGO_CHARS) throw new LeagueError('That logo picture is too large. Try a smaller one.');
  if (!LOGO_PATTERN.test(value)) throw new LeagueError('The logo must be a PNG, JPEG, WebP or GIF picture');
  return value;
}

/** A field address the commissioner typed: required, plain text, 5 to 160 characters. */
export function normalizeFieldAddress(value: unknown): string {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (text.length < 5 || text.length > 160) {
    throw new LeagueError('Enter the address of the field or park where the league plays (5 to 160 characters)');
  }
  return text;
}

export interface CreateLeagueInput {
  name: string;
  slug?: string;
  adminEmail: string;
  adminName: string;
  adminPassword: string;
  city: string;
  state: string;
  fieldAddress: string;
  description?: string;
}

export class LeagueError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

export function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
}

/** Returns an error message, or null when the slug is acceptable. */
export function validateSlug(slug: string): string | null {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    return 'Web address may only use lowercase letters, numbers and single dashes';
  }
  if (slug.length < 3 || slug.length > 40) return 'Web address must be 3 to 40 characters';
  if (RESERVED_SLUGS.has(slug)) return 'That web address is reserved';
  return null;
}

interface Entry {
  store: LeagueStore;
  /** Per-league Express app, attached by the platform layer. */
  app?: unknown;
  inFlight: number;
  lastUsed: number;
}

/**
 * Keeps one database per league. The directory (name, slug, owner) lives in
 * `leagues.db`; each league's data is in its own `league.db`, so one league
 * can never read or change another's data.
 */
export class LeagueRegistry {
  private readonly dir: Database.Database;
  /** The shared login: one email and password for every league. */
  readonly identities: IdentityDirectory;
  private readonly open = new Map<string, Entry>();

  constructor(
    private readonly dataDir: string,
    private readonly defaultStore: LeagueStore,
    private readonly opts: { defaultName?: string; maxOpen?: number } = {},
  ) {
    mkdirSync(dataDir, { recursive: true });
    this.dir = new Database(join(dataDir, 'leagues.db'));
    this.dir.pragma('journal_mode = WAL');
    this.dir.pragma('busy_timeout = 5000');
    this.dir.exec(`CREATE TABLE IF NOT EXISTS leagues (
      slug TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      ownerEmail TEXT,
      createdAt TEXT NOT NULL
    )`);
    const columns = (this.dir.prepare('PRAGMA table_info(leagues)').all() as { name: string }[]).map((c) => c.name);
    for (const col of ['city', 'state', 'description']) {
      if (!columns.includes(col)) this.dir.exec(`ALTER TABLE leagues ADD COLUMN ${col} TEXT`);
    }
    for (const col of ['lat', 'lng']) {
      if (!columns.includes(col)) this.dir.exec(`ALTER TABLE leagues ADD COLUMN ${col} REAL`);
    }
    for (const col of ['logo', 'logoUpdatedAt', 'fieldAddress']) {
      if (!columns.includes(col)) this.dir.exec(`ALTER TABLE leagues ADD COLUMN ${col} TEXT`);
    }
    this.dir
      .prepare('INSERT OR IGNORE INTO leagues (slug, name, ownerEmail, createdAt) VALUES (?, ?, NULL, ?)')
      .run(DEFAULT_LEAGUE_SLUG, opts.defaultName ?? "Oakdale Men's Softball", new Date().toISOString());
    // The original league is in Oakdale, California; fill that in once.
    this.dir
      .prepare("UPDATE leagues SET city = 'Oakdale', state = 'CA' WHERE slug = ? AND city IS NULL AND state IS NULL")
      .run(DEFAULT_LEAGUE_SLUG);
    // Give every league with a city a map position (new leagues get one when created).
    const unplaced = this.dir
      .prepare('SELECT slug, city, state FROM leagues WHERE lat IS NULL AND city IS NOT NULL')
      .all() as Array<{ slug: string; city: string; state: string | null }>;
    for (const row of unplaced) {
      const at = cityCoordinates(row.city, row.state);
      if (at) this.dir.prepare('UPDATE leagues SET lat = ?, lng = ? WHERE slug = ?').run(at.lat, at.lng, row.slug);
    }
    this.dir.exec('CREATE TABLE IF NOT EXISTS platform_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    this.identities = new IdentityDirectory(this.dir);
    linkExistingAccounts(defaultStore, this.identities);
    this.open.set(DEFAULT_LEAGUE_SLUG, { store: defaultStore, inFlight: 0, lastUsed: Date.now() });
  }

  /** Platform-wide text and switches (for example the front-page welcome message). */
  getSetting(key: string): string | undefined {
    const row = this.dir.prepare('SELECT value FROM platform_settings WHERE key = ?').get(key) as { value: string } | undefined;
    return row?.value;
  }

  setSetting(key: string, value: string): void {
    this.dir
      .prepare('INSERT INTO platform_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value);
  }

  /** The directory database (league list and shared logins) as something that can be backed up. */
  get directorySource(): { isFileBacked: boolean; backupTo(dest: string): Promise<void> } {
    return { isFileBacked: true, backupTo: async (dest) => void (await this.dir.backup(dest)) };
  }

  list(): LeagueInfo[] {
    const rows = this.dir.prepare(`SELECT ${LEAGUE_COLUMNS} FROM leagues ORDER BY createdAt, slug`).all() as LeagueRow[];
    return rows.map(toInfo);
  }

  /**
   * Leagues matching `query` (every word must match the name, address, city, state or description), A to Z. An empty query lists every league. Capped at `limit`.
   */
  search(query: string, limit = 200): LeagueInfo[] {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
    return this.list()
      .filter((l) => {
        const code = (l.state ?? '').toLowerCase();
        const hay = [l.name, l.slug, l.city, US_STATES[l.state ?? ''], l.description]
          .filter(Boolean)
          .join('\n')
          .toLowerCase();
        // A two-letter state code only counts as a whole word, so "ca" does not match "Oakdale".
        return terms.every((t) => hay.includes(t) || t === code);
      })
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
      .slice(0, limit);
  }

  get(slug: string): LeagueInfo | undefined {
    const row = this.dir.prepare(`SELECT ${LEAGUE_COLUMNS} FROM leagues WHERE slug = ?`).get(slug) as LeagueRow | undefined;
    return row ? toInfo(row) : undefined;
  }

  /** The league's logo picture (a data URL), or null when it has none. */
  getLogo(slug: string): string | null {
    const row = this.dir.prepare('SELECT logo FROM leagues WHERE slug = ?').get(slug) as { logo: string | null } | undefined;
    return row?.logo ?? null;
  }

  /** The commissioner changes the field address. It can be changed but never emptied. */
  setFieldAddress(slug: string, value: unknown): void {
    this.dir.prepare('UPDATE leagues SET fieldAddress = ? WHERE slug = ?').run(normalizeFieldAddress(value), slug);
  }

  /** Save a new logo, or pass null to go back to the letter. */
  setLogo(slug: string, value: unknown): void {
    const logo = normalizeLogo(value);
    this.dir
      .prepare('UPDATE leagues SET logo = ?, logoUpdatedAt = ? WHERE slug = ?')
      .run(logo, logo ? new Date().toISOString() : null, slug);
  }

  private leagueDir(slug: string): string {
    return join(this.dataDir, 'leagues', slug);
  }

  /** The league's open entry, opening its database on first use. */
  entry(slug: string): Entry | undefined {
    const cached = this.open.get(slug);
    if (cached) {
      cached.lastUsed = Date.now();
      return cached;
    }
    const info = validateSlug(slug) === null ? this.get(slug) : undefined;
    if (!info) return undefined;
    this.evictIdle();
    const entry: Entry = { store: new LeagueStore(this.leagueDir(slug)), inFlight: 0, lastUsed: Date.now() };
    linkExistingAccounts(entry.store, this.identities);
    this.open.set(slug, entry);
    return entry;
  }

  getStore(slug: string): LeagueStore | undefined {
    return this.entry(slug)?.store;
  }

  /** Close the least recently used idle league databases once too many are open. */
  private evictIdle(): void {
    const max = this.opts.maxOpen ?? 100;
    while (this.open.size >= max) {
      let oldest: [string, Entry] | undefined;
      for (const pair of this.open) {
        if (pair[0] === DEFAULT_LEAGUE_SLUG || pair[1].inFlight > 0) continue;
        if (!oldest || pair[1].lastUsed < oldest[1].lastUsed) oldest = pair;
      }
      if (!oldest) return;
      oldest[1].store.close();
      this.open.delete(oldest[0]);
    }
  }

  /** Create a new, empty league and its first admin. */
  create(input: CreateLeagueInput): LeagueInfo {
    const name = input.name.trim();
    if (name.length < 2 || name.length > 80) throw new LeagueError('League name must be 2 to 80 characters');
    const slug = (input.slug?.trim() || slugify(name)).toLowerCase();
    const slugError = validateSlug(slug);
    if (slugError) throw new LeagueError(slugError);
    const email = input.adminEmail.trim().toLowerCase();
    if (!isDeliverableEmail(email)) throw new LeagueError('Enter a real email address for the commissioner');
    if (input.adminPassword.length < 8) throw new LeagueError('Password must be at least 8 characters');
    const adminName = input.adminName.trim() || 'League Commissioner';
    const city = (input.city ?? '').trim();
    if (city.length < 2 || city.length > 60) throw new LeagueError('Enter the city the league plays in');
    const state = normalizeState(input.state ?? '');
    if (!state) throw new LeagueError('Choose the state the league plays in');
    const fieldAddress = normalizeFieldAddress(input.fieldAddress);
    const place = cityCoordinates(city, state);
    const description = (input.description ?? '').trim();
    if (description.length > 120) throw new LeagueError('Description must be 120 characters or fewer');
    // Someone who already has a login uses it, so a league can never be created over another person's email.
    const existing = this.identities.find(email);
    if (existing && !this.identities.verify(email, input.adminPassword)) {
      throw new LeagueError('That email already has an account. Use its password to start a league.', 403);
    }

    const createdAt = new Date().toISOString();
    // Claim the web address first; the primary key makes this safe against races.
    try {
      this.dir
        .prepare(
          'INSERT INTO leagues (slug, name, ownerEmail, createdAt, city, state, description, lat, lng, fieldAddress) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(slug, name, email, createdAt, city, state, description || null, place?.lat ?? null, place?.lng ?? null, fieldAddress);
    } catch {
      throw new LeagueError('That web address is already taken', 409);
    }
    try {
      this.evictIdle();
      const store = new LeagueStore(this.leagueDir(slug), { blankLeagueName: name });
      if (existing) {
        store.registerUser({ email, name: adminName, passwordHash: existing.passwordHash });
        store.ensureAdmin(email, adminName, input.adminPassword);
      } else {
        store.ensureAdmin(email, adminName, input.adminPassword);
        linkExistingAccounts(store, this.identities);
      }
      this.open.set(slug, { store, inFlight: 0, lastUsed: Date.now() });
    } catch (err) {
      this.dir.prepare('DELETE FROM leagues WHERE slug = ?').run(slug);
      rmSync(this.leagueDir(slug), { recursive: true, force: true });
      throw err;
    }
    return this.get(slug)!;
  }

  /** Mark a league busy (so it is not closed mid-request); returns a release function. */
  hold(slug: string): () => void {
    const e = this.open.get(slug);
    if (!e) return () => undefined;
    e.inFlight += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      e.inFlight -= 1;
    };
  }

  /** Slugs whose databases are currently open (for backups). */
  openSlugs(): string[] {
    return [...this.open.keys()];
  }

  close(): void {
    for (const [slug, e] of this.open) if (slug !== DEFAULT_LEAGUE_SLUG) e.store.close();
    this.open.clear();
    this.dir.close();
  }
}
