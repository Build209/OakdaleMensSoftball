import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { LeagueStore } from './store.js';
import { isDeliverableEmail } from './mailer.js';
import { IdentityDirectory, linkExistingAccounts } from './identities.js';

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
}

export interface CreateLeagueInput {
  name: string;
  slug?: string;
  adminEmail: string;
  adminName: string;
  adminPassword: string;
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
    this.dir
      .prepare('INSERT OR IGNORE INTO leagues (slug, name, ownerEmail, createdAt) VALUES (?, ?, NULL, ?)')
      .run(DEFAULT_LEAGUE_SLUG, opts.defaultName ?? "Oakdale Men's Softball", new Date().toISOString());
    this.identities = new IdentityDirectory(this.dir);
    linkExistingAccounts(defaultStore, this.identities);
    this.open.set(DEFAULT_LEAGUE_SLUG, { store: defaultStore, inFlight: 0, lastUsed: Date.now() });
  }

  /** The directory database (league list and shared logins) as something that can be backed up. */
  get directorySource(): { isFileBacked: boolean; backupTo(dest: string): Promise<void> } {
    return { isFileBacked: true, backupTo: async (dest) => void (await this.dir.backup(dest)) };
  }

  list(): LeagueInfo[] {
    return this.dir.prepare('SELECT * FROM leagues ORDER BY createdAt, slug').all() as LeagueInfo[];
  }

  get(slug: string): LeagueInfo | undefined {
    return this.dir.prepare('SELECT * FROM leagues WHERE slug = ?').get(slug) as LeagueInfo | undefined;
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
    // Someone who already has a login uses it, so a league can never be created over another person's email.
    const existing = this.identities.find(email);
    if (existing && !this.identities.verify(email, input.adminPassword)) {
      throw new LeagueError('That email already has an account. Use its password to start a league.', 403);
    }

    const createdAt = new Date().toISOString();
    // Claim the web address first; the primary key makes this safe against races.
    try {
      this.dir
        .prepare('INSERT INTO leagues (slug, name, ownerEmail, createdAt) VALUES (?, ?, ?, ?)')
        .run(slug, name, email, createdAt);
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
    return { slug, name, ownerEmail: email, createdAt };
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
