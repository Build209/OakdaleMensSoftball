import type Database from 'better-sqlite3';
import { hashPassword, verifyPassword } from './auth.js';
import type { LeagueStore } from './store.js';

export interface Identity {
  email: string;
  name: string;
  passwordHash: string;
  createdAt: string;
}

export function normalizeEmail(email: unknown): string {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

/**
 * One login (email + password) for the whole platform. Each league still keeps
 * its own roster, roles and teams; this table only decides who someone is and
 * whether their password is right, so the same email and password work in every
 * league they belong to. It lives in the directory database (`leagues.db`).
 */
export class IdentityDirectory {
  constructor(private readonly db: Database.Database) {
    this.db.exec(`CREATE TABLE IF NOT EXISTS identities (
      email TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      passwordHash TEXT NOT NULL,
      createdAt TEXT NOT NULL
    )`);
  }

  find(email: string): Identity | undefined {
    return this.db.prepare('SELECT * FROM identities WHERE email = ?').get(normalizeEmail(email)) as
      | Identity
      | undefined;
  }

  /** True only when the identity exists and the password is right. */
  verify(email: string, password: string): boolean {
    const found = this.find(email);
    return Boolean(found) && verifyPassword(password ?? '', found!.passwordHash);
  }

  /** Create a new identity from a plain password. Throws if the email is taken. */
  create(email: string, name: string, password: string): Identity {
    const row: Identity = {
      email: normalizeEmail(email),
      name: name.trim(),
      passwordHash: hashPassword(password),
      createdAt: new Date().toISOString(),
    };
    this.insert(row);
    return row;
  }

  /** Add an identity from an existing hash if the email has none yet. Returns what happened. */
  ensure(email: string, name: string, passwordHash: string): 'created' | 'exists' | 'conflict' {
    const found = this.find(email);
    if (found) return found.passwordHash === passwordHash ? 'exists' : 'conflict';
    this.insert({ email: normalizeEmail(email), name: name.trim(), passwordHash, createdAt: new Date().toISOString() });
    return 'created';
  }

  /** Replace the stored hash (admin recovery). Creates the identity if missing. */
  setHash(email: string, name: string, passwordHash: string): void {
    const key = normalizeEmail(email);
    const updated = this.db.prepare('UPDATE identities SET passwordHash = ? WHERE email = ?').run(passwordHash, key);
    if (updated.changes === 0) {
      this.insert({ email: key, name: name.trim(), passwordHash, createdAt: new Date().toISOString() });
    }
  }

  private insert(row: Identity): void {
    this.db
      .prepare('INSERT INTO identities (email, name, passwordHash, createdAt) VALUES (@email, @name, @passwordHash, @createdAt)')
      .run(row);
  }
}

/**
 * Give every account already in a league an identity, so an email that exists
 * in one league can never be claimed by someone else through another league.
 * Where an identity already has a different password, the identity wins and
 * the league copy is replaced the next time that person signs in.
 */
export function linkExistingAccounts(store: LeagueStore, identities: IdentityDirectory): { created: number; conflicts: number } {
  let created = 0;
  let conflicts = 0;
  for (const c of store.listCredentials()) {
    const result = identities.ensure(c.email, c.name, c.passwordHash);
    if (result === 'created') created += 1;
    if (result === 'conflict') conflicts += 1;
  }
  return { created, conflicts };
}
