import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { listBackups, newestBackupAgeMs, runBackup } from './backup.js';
import { LeagueStore } from './store.js';

function tempDirs() {
  const root = mkdtempSync(join(tmpdir(), 'oakdale-backup-'));
  return { data: join(root, 'data'), backups: join(root, 'backups') };
}

describe('Database backups', () => {
  it('writes a restorable copy containing the current data', async () => {
    const { data, backups } = tempDirs();
    const store = new LeagueStore(data);
    store.ensureAdmin('admin@oakdale.local', 'Commish', 'a-strong-pass-1');
    const file = await runBackup(store, { dir: backups, keep: 5 });
    store.close();

    const raw = new Database(file, { readonly: true });
    const row = raw.prepare('SELECT email FROM users WHERE email = ?').get('admin@oakdale.local');
    raw.close();
    expect(row).toBeTruthy();
    expect(readdirSync(backups)).toEqual([file.split('/').pop()]);
  });

  it('keeps only the newest N backups', async () => {
    const { data, backups } = tempDirs();
    const store = new LeagueStore(data);
    for (let i = 0; i < 5; i++) {
      await runBackup(store, { dir: backups, keep: 3, now: new Date(Date.UTC(2026, 0, 1 + i, 3, 0, 0)) });
    }
    store.close();
    expect(listBackups(backups)).toEqual([
      'league-20260103-030000.db',
      'league-20260104-030000.db',
      'league-20260105-030000.db',
    ]);
  });

  it('reports the age of the newest backup and ignores stray files', async () => {
    const { data, backups } = tempDirs();
    expect(newestBackupAgeMs(backups)).toBe(Infinity);
    const store = new LeagueStore(data);
    await runBackup(store, { dir: backups, keep: 3 });
    store.close();
    writeFileSync(join(backups, 'notes.txt'), 'x');
    expect(newestBackupAgeMs(backups)).toBeLessThan(60_000);
    expect(listBackups(backups)).toHaveLength(1);
  });

  it('refuses to back up an in-memory database', async () => {
    const store = new LeagueStore(null);
    await expect(runBackup(store, { dir: tempDirs().backups, keep: 3 })).rejects.toThrow(/in-memory/);
    store.close();
  });
});
