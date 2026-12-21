import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createPlatformApp } from './platform.js';
import { LeagueRegistry } from './leagues.js';
import { LeagueStore } from './store.js';
import { seedDemoUsers } from './demoUsers.js';
import { startLeagueBackups } from './backup.js';
import { createPushService } from './push.js';
import { startCheckInReminders } from './reminders.js';
import { collectNotifyEmails, createMailer, publicAppUrlFrom } from './mailer.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3001;

const dataDir = process.env.DATA_DIR || join(__dirname, '..', '..', 'data');
const clientDist = join(__dirname, '..', '..', 'client', 'dist');

// LeagueStore treats this as a data directory and opens `${DATA_DIR}/league.db`.
// A sibling `league.json` is imported once on first boot if the DB is empty.
const store = new LeagueStore(dataDir);

// Bootstrap the commissioner (admin) account from the environment.
const adminEmail = process.env.ADMIN_EMAIL || 'admin@oakdale.local';
const adminName = process.env.ADMIN_NAME || 'League Commissioner';
const isProduction = process.env.NODE_ENV === 'production';
let adminPassword = process.env.ADMIN_PASSWORD;
if (!adminPassword || adminPassword === 'changeme-admin') {
  if (isProduction) {
    // The default is public in the source code, so never let production run with it.
    console.error(
      '[oakdale-softball] Refusing to start: set a strong ADMIN_PASSWORD (the built-in default is public).',
    );
    process.exit(1);
  }
  adminPassword = 'changeme-admin';
  console.warn(
    '[oakdale-softball] ADMIN_PASSWORD not set — using dev default "changeme-admin". Fine locally, never in production.',
  );
}
const admin = store.ensureAdmin(adminEmail, adminName, adminPassword);
console.log(`[oakdale-softball] Admin account: ${admin.email}`);
// An admin account created earlier with the public default keeps that password
// even after ADMIN_PASSWORD is set, so replace it with the configured one.
let adminPasswordChanged = false;
if (isProduction && store.replacePasswordIfMatches(adminEmail, 'changeme-admin', adminPassword)) {
  adminPasswordChanged = true;
  console.warn('[oakdale-softball] Admin account still used the public default password; replaced it with ADMIN_PASSWORD.');
}

// Recovery: if the admin password is forgotten, set RESET_ADMIN_PASSWORD=true
// together with a new ADMIN_PASSWORD, deploy once, then remove the flag.
if (process.env.RESET_ADMIN_PASSWORD === 'true') {
  store.setPasswordByEmail(adminEmail, adminPassword);
  adminPasswordChanged = true;
  console.warn(
    `[oakdale-softball] RESET_ADMIN_PASSWORD is on: ${adminEmail} now uses ADMIN_PASSWORD. Remove RESET_ADMIN_PASSWORD so it does not reset on every restart.`,
  );
}

// Demo accounts (team manager / player) are for testing and have public passwords.
// Local dev creates them by default; production only if SEED_DEMO_USERS=true.
// Create-only: existing demo accounts are never overwritten on restart.
const seedDemo = isProduction
  ? process.env.SEED_DEMO_USERS === 'true'
  : process.env.SEED_DEMO_USERS !== 'false';
if (seedDemo) {
  const seeded = seedDemoUsers(store, {
    managerEmail: process.env.DEMO_MANAGER_EMAIL || 'manager@oakdale.local',
    managerName: process.env.DEMO_MANAGER_NAME || 'Team Manager (demo)',
    managerPassword: process.env.DEMO_MANAGER_PASSWORD || 'ManagerTest2026',
    playerEmail: process.env.DEMO_PLAYER_EMAIL || 'player@oakdale.local',
    playerName: process.env.DEMO_PLAYER_NAME || 'Player (demo)',
    playerPassword: process.env.DEMO_PLAYER_PASSWORD || 'PlayerTest2026',
  });
  console.log(
    `[oakdale-softball] Demo account emails: ${admin.email}, ${seeded.managerEmail}, ${seeded.playerEmail}`,
  );
}

const mailer = createMailer();
const notifyEmails = collectNotifyEmails({
  envNotify: process.env.SIGNUP_NOTIFY_EMAIL,
  adminEmail,
  adminUsers: store.listUsers(),
});
if (mailer.configured) {
  console.log(
    `[oakdale-softball] Signup emails: ${mailer.transport} from ${mailer.from}; notify ${notifyEmails.join(', ') || '(none)'}`,
  );
} else {
  console.warn(
    '[oakdale-softball] Signup emails are off — set RESEND_API_KEY or SMTP settings to notify on new accounts.',
  );
}

const sessionSecret = process.env.SESSION_SECRET;
if (!sessionSecret && isProduction) {
  console.error('[oakdale-softball] Refusing to start: set SESSION_SECRET so logins survive restarts.');
  process.exit(1);
}
if (!sessionSecret) {
  console.warn(
    '[oakdale-softball] SESSION_SECRET not set — generating an ephemeral secret (sessions reset on restart). Set SESSION_SECRET in production.',
  );
}

const registry = new LeagueRegistry(dataDir, store);
// A reset or replaced admin password has to reach the shared login too, or it would keep the old one.
if (adminPasswordChanged) {
  const hash = store.getPasswordHash(adminEmail);
  if (hash) registry.identities.setHash(adminEmail, adminName, hash);
}
// Phone and browser alerts. The keys are made once and kept in the data folder; set PUSH_DISABLED=true to turn alerts off.
const pushService =
  process.env.PUSH_DISABLED === 'true'
    ? undefined
    : createPushService(dataDir, process.env.PUSH_CONTACT || process.env.PUBLIC_APP_URL || adminEmail);
const app = createPlatformApp(registry, {
  clientDist,
  pushService,
  sessionSecret: sessionSecret || randomBytes(32).toString('hex'),
  secureCookies: process.env.NODE_ENV === 'production' && process.env.INSECURE_COOKIES !== 'true',
  mailer,
  adminEmail,
  notifyEmail: process.env.SIGNUP_NOTIFY_EMAIL,
  publicAppUrl: process.env.PUBLIC_APP_URL || publicAppUrlFrom(),
  allowLeagueSignup: process.env.ALLOW_LEAGUE_SIGNUP === 'true',
});

if (pushService && process.env.CHECKIN_REMINDERS_DISABLED !== 'true') startCheckInReminders(registry, pushService);

if (store.isFileBacked && process.env.BACKUP_DISABLED !== 'true') {
  startLeagueBackups(registry, {
    rootDir: process.env.BACKUP_DIR || join(dataDir, 'backups'),
    keep: Number(process.env.BACKUP_KEEP) || 14,
  });
}

app.listen(PORT, () => {
  console.log(`[oakdale-softball] API listening on http://localhost:${PORT}`);
});
