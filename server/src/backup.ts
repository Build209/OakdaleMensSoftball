import { mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { LeagueRegistry } from './leagues.js';
import { DEFAULT_LEAGUE_SLUG } from './leagues.js';
/** Anything that can write a consistent copy of itself (a league store or the directory database). */
export interface BackupSource {
  isFileBacked: boolean;
  backupTo(destPath: string): Promise<void>;
}

const BACKUP_PATTERN = /^league-\d{8}-\d{6}\.db$/;

export interface BackupOptions {
  dir: string;
  /** How many of the newest backups to keep. */
  keep: number;
  now?: Date;
}

function stamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return (
    `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}` +
    `-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`
  );
}

export function listBackups(dir: string): string[] {
  try {
    return readdirSync(dir).filter((f) => BACKUP_PATTERN.test(f)).sort();
  } catch {
    return [];
  }
}

/** Age in ms of the newest backup, or Infinity when there is none. */
export function newestBackupAgeMs(dir: string, now = new Date()): number {
  const files = listBackups(dir);
  if (files.length === 0) return Infinity;
  return now.getTime() - statSync(join(dir, files[files.length - 1])).mtimeMs;
}

/**
 * Write a verified copy of the database, then prune old copies.
 * The copy is written under a temp name and only renamed into place after
 * SQLite's integrity check passes, so a half-written file is never kept.
 */
export async function runBackup(store: BackupSource, opts: BackupOptions): Promise<string> {
  if (!store.isFileBacked) throw new Error('Cannot back up an in-memory database');
  mkdirSync(opts.dir, { recursive: true });
  for (const f of readdirSync(opts.dir)) {
    // Leftovers from an interrupted earlier run.
    if (f.includes('.partial')) rmSync(join(opts.dir, f), { force: true });
  }
  const name = `league-${stamp(opts.now ?? new Date())}.db`;
  const tmp = join(opts.dir, `${name}.partial`);
  const final = join(opts.dir, name);
  try {
    await store.backupTo(tmp);
    // Make the copy a single self-contained file (no -wal/-shm sidecars) before verifying.
    const check = new Database(tmp);
    try {
      check.pragma('journal_mode = DELETE');
      const rows = check.pragma('integrity_check') as { integrity_check: string }[];
      if (rows.length !== 1 || rows[0].integrity_check !== 'ok') {
        throw new Error('Backup failed the integrity check');
      }
    } finally {
      check.close();
    }
    renameSync(tmp, final);
  } catch (err) {
    for (const suffix of ['', '-wal', '-shm', '-journal']) rmSync(tmp + suffix, { force: true });
    throw err;
  }
  const keep = Math.max(1, opts.keep);
  const files = listBackups(opts.dir);
  for (const old of files.slice(0, Math.max(0, files.length - keep))) {
    rmSync(join(opts.dir, old), { force: true });
  }
  return final;
}

/**
 * Take a backup at startup if the newest is older than `maxAgeHours`, then
 * re-check every hour. Failures are logged and never crash the server.
 */
export function startBackupSchedule(
  store: BackupSource,
  opts: { dir: string; keep: number; maxAgeHours?: number; log?: (msg: string) => void },
): NodeJS.Timeout {
  const maxAgeMs = (opts.maxAgeHours ?? 24) * 3600_000;
  const log = opts.log ?? console.log;
  let running = false;
  const tick = async () => {
    if (running || newestBackupAgeMs(opts.dir) < maxAgeMs) return;
    running = true;
    try {
      const file = await runBackup(store, { dir: opts.dir, keep: opts.keep });
      log(`[oakdale-softball] Backup written: ${file}`);
    } catch (err) {
      console.error('[oakdale-softball] Backup FAILED:', err instanceof Error ? err.message : err);
    } finally {
      running = false;
    }
  };
  void tick();
  const timer = setInterval(() => void tick(), 3600_000);
  timer.unref();
  return timer;
}

/**
 * Back up every league. The original league keeps `rootDir` itself (so existing
 * backups stay where they were); other leagues use `rootDir/<slug>`.
 */
export function startLeagueBackups(
  registry: LeagueRegistry,
  opts: { rootDir: string; keep: number; maxAgeHours?: number },
): NodeJS.Timeout {
  const maxAgeMs = (opts.maxAgeHours ?? 24) * 3600_000;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      // The shared logins live in the directory database, so it is backed up too.
      const directoryDir = join(opts.rootDir, '_directory');
      if (newestBackupAgeMs(directoryDir) >= maxAgeMs) {
        try {
          const file = await runBackup(registry.directorySource, { dir: directoryDir, keep: opts.keep });
          console.log(`[oakdale-softball] Backup written: ${file}`);
        } catch (err) {
          console.error('[oakdale-softball] Backup FAILED for the directory:', err instanceof Error ? err.message : err);
        }
      }
      for (const league of registry.list()) {
        const dir = league.slug === DEFAULT_LEAGUE_SLUG ? opts.rootDir : join(opts.rootDir, league.slug);
        if (newestBackupAgeMs(dir) < maxAgeMs) continue;
        try {
          const entry = registry.entry(league.slug);
          if (!entry) continue;
          const release = registry.hold(league.slug);
          try {
            const file = await runBackup(entry.store, { dir, keep: opts.keep });
            console.log(`[oakdale-softball] Backup written: ${file}`);
          } finally {
            release();
          }
        } catch (err) {
          console.error(
            `[oakdale-softball] Backup FAILED for ${league.slug}:`,
            err instanceof Error ? err.message : err,
          );
        }
      }
    } finally {
      running = false;
    }
  };
  void tick();
  const timer = setInterval(() => void tick(), 3600_000);
  timer.unref();
  return timer;
}
