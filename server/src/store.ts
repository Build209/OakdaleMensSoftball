import { existsSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import Database from 'better-sqlite3';
import type {
  CheckInStatus,
  CurrentWeek,
  FaInvite,
  FaInviteStatus,
  JoinRequest,
  JoinRequestStatus,
  FreeAgent,
  Game,
  GameLineup,
  Landing,
  LandingContent,
  LeagueData,
  LineupPlayer,
  ManagerAuthorization,
  Notice,
  Player,
  PlayerAccount,
  PlayerBattingLine,
  PlayerStats,
  PublicPlayerProfile,
  PublicUser,
  Role,
  SkillLevel,
  StandingRow,
  Team,
  TeamAttendance,
  TeamBoard,
  TeamMember,
  TeamMessage,
  TeamManagerSummary,
  TeamWeekGame,
  User,
  WaiverStatus,
} from './types.js';
import { SKILL_LEVELS } from './types.js';
import {
  TEAM_ROSTER_SPOTS,
  buildPlayerStatsWorkbook,
  envSpreadsheetId,
  parseSheetsSettings,
  type PlayerStatsWorkbook,
  type SheetPlayerInput,
  type SheetsSettings,
} from './playerStatsSheet.js';
import { createSeedData, LEGACY_BEER_LEAGUE_RULES } from './seed.js';
import { DEFAULT_LOCATION, DEFAULT_WEEKS, generateRoundRobin, type GenerateOptions } from './schedule.js';
import { leagueDateKey } from './leagueTime.js';
import {
  battingSide,
  completeInput,
  replay as replayBook,
  ScorebookError,
  type BookEvent,
  type BookPlayInput,
  type Dest,
  type ReplayPa,
  type RunnerMove,
} from './scorebook.js';
import {
  SIM_FREE_AGENT_COUNT,
  SIM_GUESTS_PER_TEAM,
  pickSimHit,
  pickSimOut,
  rotateLineup,
  simGuestName,
  simJersey,
  simPhone,
  simPhotoUrl,
  simPosition,
  simSharePhone,
  simSkill,
  simWaiver,
} from './simSeason.js';
import { hashPassword, verifyPassword } from './auth.js';
import {
  DEFAULT_THEME_INPUT,
  normalizeThemeInput,
  parseStoredTheme,
  resolveTheme,
  type Theme,
  type ThemeInput,
} from './theme.js';
import {
  batterSide,
  boxFromParts,
  bumpInningLine,
  canEditLineup,
  clampStat,
  combineGameDateTime,
  emptyBattingLine,
  emptyLine,
  isHitResult,
  isLivePlayResult,
  isOutResult,
  lineForDisplay,
  lineupLocksAt,
  normalizePlayResult,
  padLine,
  parseHalf,
  parseLine,
  parsePlayerIds,
  scheduledStartMs,
  stepBatterIndex,
  stepHalfInning,
  sumLine,
  tallyBattingLine,
  wrapBatterIndex,
  type GameBoxScore,
  type GamePlay,
  type InningHalf,
  type ScoreSide,
  type ScoreStat,
  type StoredPlayResult,
} from './gameScoring.js';

export { combineGameDateTime };

export const MAX_PHOTO_URL_CHARS = 800000;
export const MAX_NAME_CHARS = 80;
export const MAX_TEAM_NAME_CHARS = 60;
export const MAX_POSITION_CHARS = 30;
export const MAX_EMAIL_CHARS = 254;
export const MAX_PASSWORD_CHARS = 200;

/** Trimmed text that must be present and no longer than max. */
function requiredText(value: unknown, label: string, max: number): string {
  const text = (typeof value === 'string' ? value : '').trim();
  if (!text) throw new Error(`${label} is required`);
  if (text.length > max) throw new Error(`${label} must be ${max} characters or fewer`);
  return text;
}
export const MAX_LANDING_HEADLINE_CHARS = 200;
export const MAX_LANDING_BODY_CHARS = 5000;
export const MAX_LANDING_LABEL_CHARS = 80;
export const MAX_MESSAGE_CHARS = 2000;

/** Checked-in "in" count that counts as a full weekly lineup. */
export const FULL_LINEUP_SIZE = 10;

/** Each team can have two managers so a backup can keep score. */
export const MANAGERS_PER_TEAM = 2;
export const NOTICE_MAX_LENGTH = 500;

/** Guest accounts created by the admin Test Data simulator. Easy to find/remove. */
export const SIM_EMAIL_DOMAIN = '@sim.local';
export const SIM_GUEST_PASSWORD = 'guestpass1';
export { SIM_FREE_AGENT_COUNT, SIM_GUESTS_PER_TEAM } from './simSeason.js';
const SIM_RNG_SEED = 20260922;

export interface TestDataGenerateSummary {
  alreadySeeded: boolean;
  guestsCreated: number;
  rosteredPlayers: number;
  freeAgents: number;
  checkIns: number;
  messages: number;
  gamesPlayed: number;
  invites: number;
}

export interface TestDataClearSummary {
  guestsRemoved: number;
  checkInsRemoved: number;
  messagesRemoved: number;
  gamesReset: number;
}

export const DEFAULT_LANDING: LandingContent = {
  headline: 'Oakdale Mens Softball',
  body: 'Wednesday nights at Kerr Park. Check in from Home and keep the live book if you are at the field. Fifteen spots a team, two managers, one public scoreboard.',
  imageUrl: null,
  countdownLabel: 'Opening Day',
  countdownTarget: null,
};

const PLACEHOLDER_LANDING_HEADLINE = 'Welcome to the Oakdale Mens Softball League';
const PLACEHOLDER_LANDING_BODY = 'Season updates and announcements will appear here. TODO: add real content.';
const PLACEHOLDER_RULES_MARKER = 'TODO: Replace this entire section with the real league rules';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS teams (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  photoUrl TEXT
);
CREATE TABLE IF NOT EXISTS players (
  id TEXT PRIMARY KEY,
  teamId TEXT NOT NULL,
  name TEXT NOT NULL,
  number INTEGER NOT NULL,
  position TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS games (
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL,
  homeTeamId TEXT NOT NULL,
  awayTeamId TEXT NOT NULL,
  homeScore INTEGER,
  awayScore INTEGER,
  played INTEGER NOT NULL,
  field TEXT NOT NULL,
  time TEXT NOT NULL,
  location TEXT NOT NULL,
  week INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  teamId TEXT,
  passwordHash TEXT NOT NULL,
  position TEXT,
  number INTEGER,
  photoUrl TEXT,
  onRoster INTEGER NOT NULL DEFAULT 1,
  createdAt TEXT NOT NULL,
  skillLevel TEXT,
  phone TEXT,
  sharePhone INTEGER NOT NULL DEFAULT 0,
  waiverUrl TEXT,
  waiverStatus TEXT NOT NULL DEFAULT 'none',
  waiverReviewedBy TEXT,
  waiverReviewedAt TEXT
);
CREATE TABLE IF NOT EXISTS fa_invites (
  id TEXT PRIMARY KEY,
  fromUserId TEXT NOT NULL,
  teamId TEXT NOT NULL,
  toUserId TEXT NOT NULL,
  gameId TEXT,
  week INTEGER,
  status TEXT NOT NULL,
  createdAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS join_requests (
  id TEXT PRIMARY KEY,
  userId TEXT NOT NULL,
  teamId TEXT NOT NULL,
  status TEXT NOT NULL,
  createdAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS pending_managers (
  email TEXT PRIMARY KEY,
  teamId TEXT NOT NULL,
  onRoster INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS manager_invites (
  email TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  teamId TEXT NOT NULL,
  onRoster INTEGER NOT NULL DEFAULT 1,
  createdAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS notices (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('league', 'team')),
  teamId TEXT,
  authorId TEXT NOT NULL,
  authorName TEXT NOT NULL,
  text TEXT NOT NULL,
  createdAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notices_created ON notices (createdAt);
CREATE TABLE IF NOT EXISTS notice_prefs (
  userId TEXT PRIMARY KEY,
  muted INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  userId TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  createdAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_push_user ON push_subscriptions (userId);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS check_ins (
  userId TEXT NOT NULL,
  week INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('in', 'out')),
  PRIMARY KEY (userId, week)
);
CREATE TABLE IF NOT EXISTS checkin_reminders (
  userId TEXT NOT NULL,
  week INTEGER NOT NULL,
  sentAt TEXT NOT NULL,
  PRIMARY KEY (userId, week)
);
CREATE TABLE IF NOT EXISTS suggestions (
  id TEXT PRIMARY KEY,
  text TEXT NOT NULL,
  authorName TEXT,
  createdAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  teamId TEXT NOT NULL,
  userId TEXT NOT NULL,
  authorName TEXT NOT NULL,
  text TEXT NOT NULL,
  createdAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_team_created ON messages (teamId, createdAt);
CREATE TABLE IF NOT EXISTS game_logs (
  gameId TEXT PRIMARY KEY,
  homeHits INTEGER NOT NULL DEFAULT 0,
  awayHits INTEGER NOT NULL DEFAULT 0,
  homeWalks INTEGER NOT NULL DEFAULT 0,
  awayWalks INTEGER NOT NULL DEFAULT 0,
  homeOuts INTEGER NOT NULL DEFAULT 0,
  awayOuts INTEGER NOT NULL DEFAULT 0,
  homeBeers INTEGER NOT NULL DEFAULT 0,
  awayBeers INTEGER NOT NULL DEFAULT 0,
  currentOuts INTEGER NOT NULL DEFAULT 0,
  awayLine TEXT NOT NULL DEFAULT '[0,0,0,0,0,0,0]',
  homeLine TEXT NOT NULL DEFAULT '[0,0,0,0,0,0,0]',
  currentInning INTEGER NOT NULL DEFAULT 1,
  currentHalf TEXT NOT NULL DEFAULT 'top',
  awayBatterIndex INTEGER NOT NULL DEFAULT 0,
  homeBatterIndex INTEGER NOT NULL DEFAULT 0,
  liveStartedAt TEXT,
  updatedAt TEXT NOT NULL,
  updatedByUserId TEXT
);
CREATE TABLE IF NOT EXISTS game_lineups (
  gameId TEXT NOT NULL,
  teamId TEXT NOT NULL,
  playerIds TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  updatedByUserId TEXT,
  PRIMARY KEY (gameId, teamId)
);
CREATE TABLE IF NOT EXISTS game_plate_appearances (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  gameId TEXT NOT NULL,
  playerId TEXT NOT NULL,
  teamId TEXT NOT NULL,
  side TEXT NOT NULL,
  result TEXT NOT NULL,
  inning INTEGER,
  half TEXT,
  createdAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pa_player ON game_plate_appearances (playerId);
CREATE INDEX IF NOT EXISTS idx_pa_game ON game_plate_appearances (gameId);
`;

type TeamRow = { id: string; name: string; photoUrl: string | null };
type PlayerRow = { id: string; teamId: string; name: string; number: number; position: string };
type GameRow = {
  id: string;
  date: string;
  homeTeamId: string;
  awayTeamId: string;
  homeScore: number | null;
  awayScore: number | null;
  played: number;
  field: string;
  time: string;
  location: string;
  week: number;
};
type UserRow = {
  id: string;
  email: string;
  name: string;
  role: string;
  teamId: string | null;
  passwordHash: string;
  position: string | null;
  number: number | null;
  photoUrl: string | null;
  onRoster?: number | null;
  createdAt: string;
  skillLevel?: string | null;
  phone?: string | null;
  sharePhone?: number | null;
  waiverUrl?: string | null;
  waiverStatus?: string | null;
  waiverReviewedBy?: string | null;
  waiverReviewedAt?: string | null;
};
type JoinRequestRow = {
  id: string;
  userId: string;
  teamId: string;
  status: string;
  createdAt: string;
};

type FaInviteRow = {
  id: string;
  fromUserId: string;
  teamId: string;
  toUserId: string;
  gameId: string | null;
  week: number | null;
  status: string;
  createdAt: string;
};
type CheckInRow = { userId: string; week: number; status: string };
type MessageRow = {
  id: string;
  teamId: string;
  userId: string;
  authorName: string;
  text: string;
  createdAt: string;
};
type GameLogRow = {
  gameId: string;
  homeHits: number;
  awayHits: number;
  homeWalks: number;
  awayWalks: number;
  homeOuts: number;
  awayOuts: number;
  homeBeers?: number | null;
  awayBeers?: number | null;
  currentOuts: number;
  awayLine?: string | null;
  homeLine?: string | null;
  currentInning?: number | null;
  currentHalf?: string | null;
  awayBatterIndex?: number | null;
  homeBatterIndex?: number | null;
  liveStartedAt: string | null;
  finalizedAt?: string | null;
  updatedAt: string;
  updatedByUserId: string | null;
};

export interface GameLog {
  gameId: string;
  homeHits: number;
  awayHits: number;
  homeWalks: number;
  awayWalks: number;
  homeOuts: number;
  awayOuts: number;
  homeBeers: number;
  awayBeers: number;
  currentOuts: number;
  awayLine: number[];
  homeLine: number[];
  currentInning: number;
  currentHalf: InningHalf;
  awayBatterIndex: number;
  homeBatterIndex: number;
  liveStartedAt: string | null;
  finalizedAt: string | null;
  updatedAt: string;
  updatedByUserId: string | null;
}

function normalizeGame(g: Game): Game {
  return {
    ...g,
    field: g.field ?? '',
    time: g.time ?? '',
    location: g.location ?? DEFAULT_LOCATION,
    week: typeof g.week === 'number' ? g.week : 0,
  };
}

function toPublicUser(user: User): PublicUser {
  const { passwordHash: _passwordHash, ...pub } = user;
  return {
    ...pub,
    sharePhone: user.sharePhone === true,
    waiverStatus: user.waiverStatus ?? 'none',
  };
}

const EMPTY_ATTENDANCE: TeamAttendance = { in: 0, out: 0, none: 0, total: 0 };

function tallyAttendance(memberIds: string[], checkIns: Map<string, CheckInStatus>): TeamAttendance {
  let inn = 0;
  let out = 0;
  let none = 0;
  for (const id of memberIds) {
    const status = checkIns.get(id);
    if (status === 'in') inn += 1;
    else if (status === 'out') out += 1;
    else none += 1;
  }
  return { in: inn, out, none, total: memberIds.length };
}

/** Validate a stored data-URL thumbnail. Empty/null means "clear". */
function normalizePhotoUrl(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') {
    throw new Error('photoUrl must be a data:image URL or empty');
  }
  if (!value.startsWith('data:image/')) {
    throw new Error('photoUrl must start with data:image/');
  }
  if (value.length > MAX_PHOTO_URL_CHARS) {
    throw new Error(`photoUrl must be ${MAX_PHOTO_URL_CHARS} characters or fewer`);
  }
  return value;
}

function parseStoredLanding(raw: string | undefined): LandingContent {
  if (!raw) return { ...DEFAULT_LANDING };
  try {
    const parsed = JSON.parse(raw) as Partial<LandingContent>;
    return {
      headline: typeof parsed.headline === 'string' ? parsed.headline : DEFAULT_LANDING.headline,
      body: typeof parsed.body === 'string' ? parsed.body : DEFAULT_LANDING.body,
      imageUrl:
        parsed.imageUrl === null
          ? null
          : typeof parsed.imageUrl === 'string'
            ? parsed.imageUrl
            : DEFAULT_LANDING.imageUrl,
      countdownLabel:
        typeof parsed.countdownLabel === 'string' ? parsed.countdownLabel : DEFAULT_LANDING.countdownLabel,
      countdownTarget:
        parsed.countdownTarget === null
          ? null
          : typeof parsed.countdownTarget === 'string'
            ? parsed.countdownTarget
            : DEFAULT_LANDING.countdownTarget,
    };
  } catch {
    return { ...DEFAULT_LANDING };
  }
}

function clampText(value: string, max: number): string {
  return value.length <= max ? value : value.slice(0, max);
}

function normalizeLandingImageUrl(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') {
    throw new Error('imageUrl must be a data:image URL or empty');
  }
  if (!value.startsWith('data:image/')) {
    throw new Error('imageUrl must start with data:image/');
  }
  if (value.length > MAX_PHOTO_URL_CHARS) {
    throw new Error(`imageUrl must be ${MAX_PHOTO_URL_CHARS} characters or fewer`);
  }
  return value;
}

function normalizeCountdownTarget(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') {
    throw new Error('countdownTarget must be a datetime string or null');
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error('countdownTarget must be a valid date');
  }
  return trimmed;
}

function normalizeJerseyNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.trunc(n);
}

function backfillRole(role: string): Role {
  if (role === 'captain') return 'manager';
  if (role === 'member') return 'player';
  return role as Role;
}

/**
 * Historically the constructor took a `league.json` path (or null for memory).
 * SQLite files live next to that location as `league.db`. A directory path
 * (e.g. DATA_DIR) also resolves to `<dir>/league.db`.
 */
export function resolveSqlitePath(pathOrNull: string | null): string | null {
  if (!pathOrNull) return null;
  if (existsSync(pathOrNull) && statSync(pathOrNull).isDirectory()) {
    return join(pathOrNull, 'league.db');
  }
  if (pathOrNull.endsWith('.db')) return pathOrNull;
  const ext = extname(pathOrNull);
  if (!ext) return join(pathOrNull, 'league.db');
  return join(dirname(pathOrNull), 'league.db');
}

function teamFromRow(row: TeamRow): Team {
  const team: Team = { id: row.id, name: row.name };
  if (row.photoUrl) team.photoUrl = row.photoUrl;
  return team;
}

function playerFromRow(row: PlayerRow): Player {
  return {
    id: row.id,
    teamId: row.teamId,
    name: row.name,
    number: row.number,
    position: row.position,
  };
}

function gameFromRow(row: GameRow): Game {
  return normalizeGame({
    id: row.id,
    date: row.date,
    homeTeamId: row.homeTeamId,
    awayTeamId: row.awayTeamId,
    homeScore: row.homeScore,
    awayScore: row.awayScore,
    played: Number(row.played) === 1,
    field: row.field,
    time: row.time,
    location: row.location,
    week: row.week,
  });
}

export interface ScorebookView {
  inning: number;
  half: InningHalf;
  outs: number;
  bases: Array<{ paId: number; batterId: string; name: string } | null>;
  pas: Array<ReplayPa & { name: string }>;
  awayHits: number;
  homeHits: number;
  awayErrors: number;
  homeErrors: number;
  awayLob: number;
  homeLob: number;
  nextBatter: LineupPlayer | null;
}

/** How a scorebook play shows up in player stats (which count at-bats, hits and strikeouts). */
function storedResultFor(pa: ReplayPa): StoredPlayResult | null {
  switch (pa.result) {
    case 'single':
    case 'double':
    case 'triple':
    case 'homer':
    case 'walk':
    case 'strikeout':
      return pa.result;
    case 'sac_fly':
      return null;
    default:
      return 'out'; // out, error, fielder's choice and double play are at-bats without a hit
  }
}

function gameLogFromRow(row: GameLogRow): GameLog {
  const currentInning = Math.max(1, Number(row.currentInning) || 1);
  const currentHalf = parseHalf(row.currentHalf);
  const awayLine = lineForDisplay(parseLine(row.awayLine), currentInning, parseLine(row.homeLine));
  const homeLine = lineForDisplay(parseLine(row.homeLine), currentInning, awayLine);
  return {
    gameId: row.gameId,
    homeHits: row.homeHits,
    awayHits: row.awayHits,
    homeWalks: row.homeWalks,
    awayWalks: row.awayWalks,
    homeOuts: row.homeOuts,
    awayOuts: row.awayOuts,
    homeBeers: Number(row.homeBeers) || 0,
    awayBeers: Number(row.awayBeers) || 0,
    currentOuts: row.currentOuts,
    awayLine,
    homeLine,
    currentInning,
    currentHalf,
    awayBatterIndex: Math.max(0, Number(row.awayBatterIndex) || 0),
    homeBatterIndex: Math.max(0, Number(row.homeBatterIndex) || 0),
    liveStartedAt: row.liveStartedAt,
    finalizedAt: row.finalizedAt ?? null,
    updatedAt: row.updatedAt,
    updatedByUserId: row.updatedByUserId,
  };
}

function userOnRoster(user: Pick<User, 'role' | 'teamId' | 'onRoster'>): boolean {
  if (!user.teamId) return false;
  if (user.role === 'player') return true;
  if (user.role === 'manager') return user.onRoster !== false;
  return false;
}

function userFromRow(row: UserRow): User {
  const user: User = {
    id: row.id,
    email: row.email,
    name: row.name,
    role: backfillRole(row.role),
    teamId: row.teamId,
    onRoster: row.onRoster !== 0,
    passwordHash: row.passwordHash,
    createdAt: row.createdAt,
    sharePhone: row.sharePhone === 1,
    waiverStatus: normalizeWaiverStatus(row.waiverStatus),
  };
  if (row.position) user.position = row.position;
  if (row.number != null) user.number = row.number;
  if (row.photoUrl) user.photoUrl = row.photoUrl;
  user.skillLevel = normalizeSkillLevel(row.skillLevel);
  user.phone = row.phone ?? null;
  user.waiverUrl = row.waiverUrl ?? null;
  user.waiverReviewedBy = row.waiverReviewedBy ?? null;
  user.waiverReviewedAt = row.waiverReviewedAt ?? null;
  return user;
}

function normalizeSkillLevel(value: unknown): SkillLevel | null {
  if (typeof value !== 'string' || !value) return null;
  return (SKILL_LEVELS as readonly string[]).includes(value) ? (value as SkillLevel) : null;
}

function normalizeWaiverStatus(value: unknown): WaiverStatus {
  if (value === 'pending' || value === 'approved' || value === 'rejected') return value;
  return 'none';
}

function normalizePhone(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') throw new Error('phone must be a string');
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > 24) throw new Error('phone is too long');
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length < 7) throw new Error('Enter a valid phone number');
  return trimmed;
}

function canReviewWaiver(actor: PublicUser | undefined | null, target: Pick<User, 'teamId'>): boolean {
  if (!actor) return false;
  if (actor.role === 'admin') return true;
  if (actor.role === 'manager' && actor.teamId) {
    return !target.teamId || target.teamId === actor.teamId;
  }
  return false;
}

function canSeePhone(actor: PublicUser | undefined | null, target: Pick<User, 'id' | 'phone' | 'sharePhone'>): boolean {
  if (!target.phone) return false;
  if (!actor) return false;
  if (actor.id === target.id) return true;
  if (actor.role === 'admin') return true;
  return actor.role === 'manager' && target.sharePhone === true;
}

function normalizeWaiverUrl(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') {
    throw new Error('waiverUrl must be a data URL or empty');
  }
  if (!value.startsWith('data:image/') && !value.startsWith('data:application/pdf')) {
    throw new Error('waiver must be an image or PDF');
  }
  if (value.length > MAX_PHOTO_URL_CHARS) {
    throw new Error(`waiver must be ${MAX_PHOTO_URL_CHARS} characters or fewer`);
  }
  return value;
}

function messageFromRow(row: MessageRow): TeamMessage {
  return {
    id: row.id,
    teamId: row.teamId,
    userId: row.userId,
    authorName: row.authorName,
    text: row.text,
    createdAt: row.createdAt,
  };
}

let rowIdSeq = 0;

function newRowId(prefix: string): string {
  rowIdSeq = (rowIdSeq + 1) % 100000;
  return `${prefix}${Date.now()}${rowIdSeq}${Math.floor(Math.random() * 1000)}`;
}

/** Deterministic 0–1 RNG (mulberry32) so simulated scores/chat stay stable. */
function seededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (Math.imul(a, 0x2c1b3c6d) + 0x9e3779b9) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SIM_CHAT_LINES = [
  'See everyone at the field!',
  "I'll bring the bats",
  'Running 5 min late',
  'Who has the extra bases?',
  "Let's go 🥎",
  'Great game last week',
  'I can grab drinks after',
  'Field 2 tonight, right?',
  'Anyone need a ride?',
  'Bring sunscreen — it is bright out',
];

export interface LeagueStoreOptions {
  /** Create an empty league with this name (no teams, generic text) if the database is new. */
  blankLeagueName?: string;
}

/**
 * SQLite-backed data store. The public interface matches the previous
 * JSON-file LeagueStore: `null` is an in-memory DB (tests); a path opens
 * `<dir>/league.db` and one-time-imports a sibling `league.json` if present.
 */
/** Largest single scorekeeping tap the API accepts (the app only ever sends +1 or -1). */
const MAX_SCORE_STEP = 10;
const MAX_INNING = 30;
const MAX_FINAL_SCORE = 99;

function checkScoreStep(step: number): void {
  if (Math.abs(step) > MAX_SCORE_STEP) {
    throw new Error(`delta must be between -${MAX_SCORE_STEP} and ${MAX_SCORE_STEP}`);
  }
}

export class LeagueStore {
  private readonly db: Database.Database;

  constructor(pathOrNull: string | null = null, options: LeagueStoreOptions = {}) {
    const sqlitePath = resolveSqlitePath(pathOrNull);
    if (sqlitePath) {
      mkdirSync(dirname(sqlitePath), { recursive: true });
      this.db = new Database(sqlitePath);
      this.db.pragma('journal_mode = WAL');
    } else {
      this.db = new Database(':memory:');
    }
    this.db.pragma('busy_timeout = 5000');
    this.db.exec(SCHEMA);
    this.ensureUserColumns();
    this.ensureGameLogColumns();
    this.ensureFaInvitesTable();
    this.ensurePlateAppearancesTable();
    this.ensureGameEventsTable();
    this.ensureScorerTables();
    if (sqlitePath) this.importLegacyJsonIfNeeded(sqlitePath);
    if (options.blankLeagueName && this.countTeams() === 0 && !this.getCustomLeagueName()) {
      this.seedBlankLeague(options.blankLeagueName);
    }
    // Leagues created from scratch never get Oakdale's teams or copy, and the
    // Oakdale-specific copy upgrades below must never rewrite their text.
    if (this.getCustomLeagueName()) return;
    this.seedIfEmpty();
    this.ensureMaintenanceSetting();
    this.upgradePlaceholderLeagueCopy();
    this.upgradeBeerLeagueCopy();
  }

  /**
   * Google Sheets sync uses the server's Google access and the Oakdale spreadsheet,
   * so it is limited to the original Oakdale league. Other leagues use the CSV download.
   */
  sheetsSyncAllowed(): boolean {
    return this.getCustomLeagueName() === null;
  }

  /** The env spreadsheet belongs to Oakdale; other leagues never inherit it. */
  private defaultSpreadsheetId(): string {
    return this.sheetsSyncAllowed() ? envSpreadsheetId() : '';
  }

  /** Game location used when none is given: Kerr Park is only the original Oakdale league's field. */
  defaultLocation(): string {
    return this.getCustomLeagueName() ? 'TBD' : DEFAULT_LOCATION;
  }

  /** Name of a league created from scratch (not the original Oakdale league), if any. */
  getCustomLeagueName(): string | null {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = 'customLeague'").get() as
      | { value: string }
      | undefined;
    return row ? row.value : null;
  }

  private seedBlankLeague(name: string): void {
    const rules = [
      `${name.toUpperCase()} — LEAGUE RULES`,
      '',
      'The league commissioner can edit these rules from the Admin tab.',
    ].join('\n');
    const landing: LandingContent = {
      headline: name,
      body: 'Welcome! The commissioner can change this message from the Admin tab.',
      imageUrl: null,
      countdownLabel: 'Opening Day',
      countdownTarget: null,
    };
    const put = this.db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING',
    );
    this.db.transaction(() => {
      put.run('customLeague', name);
      put.run('rules', rules);
      put.run('landing', JSON.stringify(landing));
      put.run('theme', JSON.stringify(DEFAULT_THEME_INPUT));
      put.run('maintenance', 'off');
    })();
  }

  /** Replace leftover TODO landing/rules with current league copy. Custom text stays. */
  private upgradePlaceholderLeagueCopy(): void {
    const landing = this.getLanding();
    if (landing.headline === PLACEHOLDER_LANDING_HEADLINE && landing.body === PLACEHOLDER_LANDING_BODY) {
      this.setLanding({ headline: DEFAULT_LANDING.headline, body: DEFAULT_LANDING.body });
    }
    const rules = this.getRules();
    if (rules.includes(PLACEHOLDER_RULES_MARKER)) {
      this.setRules(createSeedData().rules);
    }
  }

  /** Swap the old beer-league defaults for softball copy. Custom text stays unless it is the beer default. */
  private upgradeBeerLeagueCopy(): void {
    const landing = this.getLanding();
    const nextHeadline = /beer/i.test(landing.headline) ? DEFAULT_LANDING.headline : landing.headline;
    const nextBody = /beer/i.test(landing.body) ? DEFAULT_LANDING.body : landing.body;
    if (nextHeadline !== landing.headline || nextBody !== landing.body) {
      this.setLanding({ headline: nextHeadline, body: nextBody });
    }
    const rules = this.getRules();
    if (rules === LEGACY_BEER_LEAGUE_RULES || /beer|keg|cooler/i.test(rules)) {
      this.setRules(createSeedData().rules);
    }
  }

  /** Close the SQLite connection. Safe to call more than once. */
  /** True when this store is backed by a file (not the in-memory test DB). */
  get isFileBacked(): boolean {
    return this.db.name !== ':memory:' && this.db.name !== '';
  }

  /** Online, consistent copy of the database to `destPath` (safe while serving requests). */
  async backupTo(destPath: string): Promise<void> {
    await this.db.backup(destPath);
  }

  close(): void {
    if (this.db.open) this.db.close();
  }

  countTeams(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS c FROM teams').get() as { c: number };
    return row.c;
  }

  private seedIfEmpty(): void {
    if (this.countTeams() > 0) return;
    const seed = createSeedData();
    const insertTeam = this.db.prepare(
      'INSERT INTO teams (id, name, photoUrl) VALUES (@id, @name, @photoUrl)',
    );
    const tx = this.db.transaction(() => {
      for (const team of seed.teams) {
        insertTeam.run({ id: team.id, name: team.name, photoUrl: team.photoUrl ?? null });
      }
      this.db
        .prepare("INSERT INTO settings (key, value) VALUES ('rules', ?) ON CONFLICT(key) DO NOTHING")
        .run(seed.rules);
      this.db
        .prepare("INSERT INTO settings (key, value) VALUES ('landing', ?) ON CONFLICT(key) DO NOTHING")
        .run(JSON.stringify(DEFAULT_LANDING));
      this.db
        .prepare("INSERT INTO settings (key, value) VALUES ('theme', ?) ON CONFLICT(key) DO NOTHING")
        .run(JSON.stringify(DEFAULT_THEME_INPUT));
      this.db
        .prepare("INSERT INTO settings (key, value) VALUES ('maintenance', ?) ON CONFLICT(key) DO NOTHING")
        .run('off');
    });
    tx();
  }

  /**
   * Fresh seeds store maintenance=off so tests stay open. Existing league DBs
   * that never had the key (live Fly) default on so visitors see the down page.
   */
  private ensureMaintenanceSetting(): void {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = 'maintenance'").get() as
      | { value: string }
      | undefined;
    if (row) return;
    this.db.prepare("INSERT INTO settings (key, value) VALUES ('maintenance', ?)").run('on');
  }

  private importLegacyJsonIfNeeded(sqlitePath: string): void {
    if (this.countTeams() > 0) return;
    const jsonPath = join(dirname(sqlitePath), 'league.json');
    if (!existsSync(jsonPath)) return;
    this.importLegacyJson(jsonPath);
    renameSync(jsonPath, `${jsonPath}.imported`);
  }

  private importLegacyJson(jsonPath: string): void {
    const parsed = JSON.parse(readFileSync(jsonPath, 'utf-8')) as Partial<LeagueData>;
    const data: LeagueData = {
      teams: Array.isArray(parsed.teams) ? parsed.teams : [],
      players: Array.isArray(parsed.players) ? parsed.players : [],
      games: Array.isArray(parsed.games) ? parsed.games.map(normalizeGame) : [],
      users: Array.isArray(parsed.users) ? parsed.users : [],
      pendingManagers: Array.isArray(parsed.pendingManagers) ? parsed.pendingManagers : [],
      rules: typeof parsed.rules === 'string' ? parsed.rules : createSeedData().rules,
    };

    for (const user of data.users) {
      user.role = backfillRole(user.role as string);
    }

    const insertTeam = this.db.prepare(
      'INSERT INTO teams (id, name, photoUrl) VALUES (@id, @name, @photoUrl)',
    );
    const insertPlayer = this.db.prepare(
      'INSERT INTO players (id, teamId, name, number, position) VALUES (@id, @teamId, @name, @number, @position)',
    );
    const insertGame = this.db.prepare(
      `INSERT INTO games (id, date, homeTeamId, awayTeamId, homeScore, awayScore, played, field, time, location, week)
       VALUES (@id, @date, @homeTeamId, @awayTeamId, @homeScore, @awayScore, @played, @field, @time, @location, @week)`,
    );
    const insertUser = this.db.prepare(
      `INSERT INTO users (id, email, name, role, teamId, passwordHash, position, number, photoUrl, onRoster, createdAt)
       VALUES (@id, @email, @name, @role, @teamId, @passwordHash, @position, @number, @photoUrl, @onRoster, @createdAt)`,
    );
    const insertPending = this.db.prepare(
      'INSERT INTO pending_managers (email, teamId, onRoster) VALUES (@email, @teamId, @onRoster)',
    );

    const tx = this.db.transaction(() => {
      for (const team of data.teams) {
        insertTeam.run({ id: team.id, name: team.name, photoUrl: team.photoUrl ?? null });
      }
      for (const player of data.players) {
        insertPlayer.run(player);
      }
      for (const game of data.games) {
        insertGame.run({
          ...game,
          played: game.played ? 1 : 0,
        });
      }
      for (const user of data.users) {
        insertUser.run({
          id: user.id,
          email: user.email,
          name: user.name,
          role: user.role,
          teamId: user.teamId ?? null,
          passwordHash: user.passwordHash,
          position: user.position ?? null,
          number: user.number ?? null,
          photoUrl: user.photoUrl ?? null,
          onRoster: user.onRoster === false ? 0 : 1,
          createdAt: user.createdAt,
        });
      }
      for (const pending of data.pendingManagers) {
        insertPending.run({
          email: pending.email,
          teamId: pending.teamId,
          onRoster: pending.onRoster === false ? 0 : 1,
        });
      }
      this.db
        .prepare(
          "INSERT INTO settings (key, value) VALUES ('rules', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        )
        .run(data.rules);
    });
    tx();
  }

  private insertUserRow(user: User): void {
    this.db
      .prepare(
        `INSERT INTO users (id, email, name, role, teamId, passwordHash, position, number, photoUrl, onRoster, createdAt,
           skillLevel, phone, sharePhone, waiverUrl, waiverStatus, waiverReviewedBy, waiverReviewedAt)
         VALUES (@id, @email, @name, @role, @teamId, @passwordHash, @position, @number, @photoUrl, @onRoster, @createdAt,
           @skillLevel, @phone, @sharePhone, @waiverUrl, @waiverStatus, @waiverReviewedBy, @waiverReviewedAt)`,
      )
      .run({
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        teamId: user.teamId,
        passwordHash: user.passwordHash,
        position: user.position ?? null,
        number: user.number ?? null,
        photoUrl: user.photoUrl ?? null,
        onRoster: user.onRoster === false ? 0 : 1,
        createdAt: user.createdAt,
        skillLevel: user.skillLevel ?? null,
        phone: user.phone ?? null,
        sharePhone: user.sharePhone ? 1 : 0,
        waiverUrl: user.waiverUrl ?? null,
        waiverStatus: user.waiverStatus ?? 'none',
        waiverReviewedBy: user.waiverReviewedBy ?? null,
        waiverReviewedAt: user.waiverReviewedAt ?? null,
      });
  }

  private updateUserRow(user: User): void {
    this.db
      .prepare(
        `UPDATE users SET email = @email, name = @name, role = @role, teamId = @teamId,
         passwordHash = @passwordHash, position = @position, number = @number, photoUrl = @photoUrl,
         onRoster = @onRoster, createdAt = @createdAt, skillLevel = @skillLevel, phone = @phone,
         sharePhone = @sharePhone, waiverUrl = @waiverUrl, waiverStatus = @waiverStatus,
         waiverReviewedBy = @waiverReviewedBy, waiverReviewedAt = @waiverReviewedAt
         WHERE id = @id`,
      )
      .run({
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        teamId: user.teamId,
        passwordHash: user.passwordHash,
        position: user.position ?? null,
        number: user.number ?? null,
        photoUrl: user.photoUrl ?? null,
        onRoster: user.onRoster === false ? 0 : 1,
        createdAt: user.createdAt,
        skillLevel: user.skillLevel ?? null,
        phone: user.phone ?? null,
        sharePhone: user.sharePhone ? 1 : 0,
        waiverUrl: user.waiverUrl ?? null,
        waiverStatus: user.waiverStatus ?? 'none',
        waiverReviewedBy: user.waiverReviewedBy ?? null,
        waiverReviewedAt: user.waiverReviewedAt ?? null,
      });
  }

  getTeams(): Team[] {
    const rows = this.db.prepare('SELECT id, name, photoUrl FROM teams').all() as TeamRow[];
    return rows.map(teamFromRow).sort((a, b) => a.name.localeCompare(b.name));
  }

  getTeam(teamId: string): Team | undefined {
    const row = this.db
      .prepare('SELECT id, name, photoUrl FROM teams WHERE id = ?')
      .get(teamId) as TeamRow | undefined;
    return row ? teamFromRow(row) : undefined;
  }

  /** Last regular-season game date (YYYY-MM-DD), or null before a schedule exists. */
  getLastRegularSeasonDate(): string | null {
    const row = this.db.prepare('SELECT MAX(date) AS lastDate FROM games').get() as {
      lastDate: string | null;
    };
    return row.lastDate ?? null;
  }

  /**
   * Free agency stays open through the last regular-season game day.
   * The day after that (when playoffs would start) it closes.
   * No schedule yet → still open so people can sign up.
   */
  isFreeAgencyOpen(now = new Date()): boolean {
    const last = this.getLastRegularSeasonDate();
    if (!last) return true;
    return now.toISOString().slice(0, 10) <= last;
  }

  /** Player-role accounts with no team (public-safe, no email). */
  getFreeAgents(viewer?: PublicUser | null): FreeAgent[] {
    const invited = viewer?.role === 'manager' && viewer.teamId ? this.pendingInviteeIds(viewer.teamId) : new Set<string>();
    const rows = this.db.prepare('SELECT * FROM users').all() as UserRow[];
    return rows
      .map(userFromRow)
      .filter((u) => u.role === 'player' && !u.teamId)
      .map((u): FreeAgent => ({
        id: u.id,
        name: u.name,
        photoUrl: u.photoUrl,
        number: u.number ?? null,
        position: u.position,
        skillLevel: u.skillLevel ?? null,
        waiverStatus: u.waiverStatus,
        invitedByMe: invited.has(u.id),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  private weekGamesByTeam(): Map<string, TeamWeekGame> {
    const current = this.getCurrentWeek();
    const out = new Map<string, TeamWeekGame>();
    if (!current) return out;
    const names = new Map(this.getTeams().map((t) => [t.id, t.name]));
    for (const game of this.getSchedule()) {
      if (game.week !== current.week) continue;
      out.set(game.homeTeamId, {
        id: game.id,
        date: game.date,
        time: game.time,
        field: game.field,
        location: game.location,
        opponentName: names.get(game.awayTeamId) ?? game.awayTeamId,
        home: true,
      });
      out.set(game.awayTeamId, {
        id: game.id,
        date: game.date,
        time: game.time,
        field: game.field,
        location: game.location,
        opponentName: names.get(game.homeTeamId) ?? game.homeTeamId,
        home: false,
      });
    }
    return out;
  }

  /**
   * Teams list with live lineup status (checked-in "in" vs FULL_LINEUP_SIZE)
   * plus the current free-agent pool.
   */
  getTeamBoard(viewer?: PublicUser | null): TeamBoard {
    const teams = this.getTeams();
    const current = this.getCurrentWeek();
    const checkIns = current ? this.getCheckInsForWeek(current.week) : new Map<string, CheckInStatus>();
    const membersByTeam = this.accountMemberIdsByTeam();
    const weekGames = this.weekGamesByTeam();
    return {
      currentWeek: current,
      fullLineupSize: FULL_LINEUP_SIZE,
      rosterSpots: TEAM_ROSTER_SPOTS,
      managerSpots: MANAGERS_PER_TEAM,
      freeAgencyOpen: this.isFreeAgencyOpen(),
      lastRegularSeasonDate: this.getLastRegularSeasonDate(),
      freeAgents: this.getFreeAgents(viewer),
      teams: teams.map((team) => {
        const memberIds = membersByTeam.get(team.id) ?? [];
        const checkedInCount = memberIds.filter((id) => checkIns.get(id) === 'in').length;
        const managers = this.getTeamManagers(team.id);
        return {
          ...team,
          memberCount: memberIds.length,
          rosterFilled: memberIds.length + this.getRoster(team.id).length,
          checkedInCount,
          lineupStatus: checkedInCount >= FULL_LINEUP_SIZE ? 'full_lineup' : 'need_guys',
          manager: managers[0] ?? null,
          managers,
          weekGame: weekGames.get(team.id) ?? null,
        };
      }),
    };
  }

  getRoster(teamId: string): Player[] {
    const rows = this.db
      .prepare('SELECT id, teamId, name, number, position FROM players WHERE teamId = ?')
      .all(teamId) as PlayerRow[];
    return rows.map(playerFromRow).sort((a, b) => a.number - b.number);
  }

  getSchedule(): Game[] {
    const rows = this.db
      .prepare(
        'SELECT id, date, homeTeamId, awayTeamId, homeScore, awayScore, played, field, time, location, week FROM games',
      )
      .all() as GameRow[];
    return rows.map(gameFromRow).sort((a, b) => {
      if (a.week !== b.week) return a.week - b.week;
      const byDate = a.date.localeCompare(b.date);
      if (byDate !== 0) return byDate;
      const byTime = a.time.localeCompare(b.time);
      if (byTime !== 0) return byTime;
      return a.field.localeCompare(b.field);
    });
  }

  /** How many teams the commissioner said the league will have. Null means no limit was set. */
  getTeamLimit(): number | null {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = 'teamLimit'").get() as
      | { value: string }
      | undefined;
    const n = row ? Number(row.value) : NaN;
    return Number.isInteger(n) && n > 0 ? n : null;
  }

  setTeamLimit(limit: unknown): number {
    const n = Number(limit);
    if (limit === null || limit === '' || !Number.isInteger(n) || n < 2 || n > 64) {
      throw new Error('Choose a whole number of teams from 2 to 64');
    }
    const have = this.countTeams();
    if (n < have) {
      throw new Error(`You already have ${have} teams. Delete a team first, or choose ${have} or more.`);
    }
    this.db
      .prepare(
        "INSERT INTO settings (key, value) VALUES ('teamLimit', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(String(n));
    return n;
  }

  // ---- Who keeps score in this league: the players who are there, or umpires the commissioner names ----

  getScoringBy(): 'players' | 'umpires' {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = 'scoringBy'").get() as { value: string } | undefined;
    return row?.value === 'umpires' ? 'umpires' : 'players';
  }

  getUmpireIds(): string[] {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = 'umpires'").get() as { value: string } | undefined;
    try {
      const parsed = JSON.parse(row?.value ?? '[]') as unknown;
      return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
    } catch {
      return [];
    }
  }

  isUmpire(userId: string): boolean {
    return this.getUmpireIds().includes(userId);
  }

  setScoringSettings(scoringBy: unknown, umpireIds: unknown): { scoringBy: 'players' | 'umpires'; umpires: PublicUser[] } {
    if (scoringBy !== 'players' && scoringBy !== 'umpires') throw new Error('Scoring is kept by players or by umpires');
    if (!Array.isArray(umpireIds) || umpireIds.some((id) => typeof id !== 'string')) {
      throw new Error('umpireIds must be a list of account ids');
    }
    const ids = Array.from(new Set(umpireIds as string[]));
    for (const id of ids) {
      const user = this.getUserById(id);
      if (!user) throw new Error('One of the umpires does not have an account in this league');
      if (user.role === 'admin') throw new Error('The commissioner can always keep score, so they do not need to be an umpire');
    }
    if (scoringBy === 'umpires' && ids.length === 0) throw new Error('Add at least one umpire first, or the games would have nobody to keep score');
    const put = this.db.prepare(
      "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    );
    put.run('scoringBy', scoringBy);
    put.run('umpires', JSON.stringify(ids));
    return this.getScoringSettings();
  }

  getScoringSettings(): { scoringBy: 'players' | 'umpires'; umpires: PublicUser[] } {
    const umpires = this.getUmpireIds()
      .map((id) => this.getUserById(id))
      .filter((u): u is User => Boolean(u))
      .map(toPublicUser);
    return { scoringBy: this.getScoringBy(), umpires };
  }

  getRules(): string {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = 'rules'").get() as
      | { value: string }
      | undefined;
    return row?.value ?? '';
  }

  setRules(text: string): string {
    if (typeof text !== 'string') {
      throw new Error('Rules must be text');
    }
    const rules = text.trim();
    this.db
      .prepare(
        "INSERT INTO settings (key, value) VALUES ('rules', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(rules);
    return rules;
  }

  getLanding(): Landing {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = 'landing'").get() as
      | { value: string }
      | undefined;
    const content = parseStoredLanding(row?.value);
    const effectiveCountdownTarget = content.countdownTarget ?? this.earliestGameDateTime();
    return { ...content, effectiveCountdownTarget };
  }

  setLanding(partial: Partial<LandingContent>): Landing {
    const current = parseStoredLanding(
      (
        this.db.prepare("SELECT value FROM settings WHERE key = 'landing'").get() as
          | { value: string }
          | undefined
      )?.value,
    );
    const next: LandingContent = { ...current };

    if (partial.headline !== undefined) {
      if (typeof partial.headline !== 'string') throw new Error('headline must be a string');
      next.headline = clampText(partial.headline.trim(), MAX_LANDING_HEADLINE_CHARS);
    }
    if (partial.body !== undefined) {
      if (typeof partial.body !== 'string') throw new Error('body must be a string');
      next.body = clampText(partial.body.trim(), MAX_LANDING_BODY_CHARS);
    }
    if (partial.countdownLabel !== undefined) {
      if (typeof partial.countdownLabel !== 'string') throw new Error('countdownLabel must be a string');
      next.countdownLabel = clampText(partial.countdownLabel.trim(), MAX_LANDING_LABEL_CHARS);
    }
    if (partial.imageUrl !== undefined) {
      next.imageUrl = normalizeLandingImageUrl(partial.imageUrl);
    }
    if (partial.countdownTarget !== undefined) {
      next.countdownTarget = normalizeCountdownTarget(partial.countdownTarget);
    }

    this.db
      .prepare(
        "INSERT INTO settings (key, value) VALUES ('landing', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(JSON.stringify(next));
    return this.getLanding();
  }

  getTheme(): Theme {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = 'theme'").get() as
      | { value: string }
      | undefined;
    return resolveTheme(parseStoredTheme(row?.value));
  }

  setTheme(input: unknown): Theme {
    const next: ThemeInput = normalizeThemeInput(input);
    this.db
      .prepare(
        "INSERT INTO settings (key, value) VALUES ('theme', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(JSON.stringify(next));
    return this.getTheme();
  }

  isMaintenance(): boolean {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = 'maintenance'").get() as
      | { value: string }
      | undefined;
    return row?.value === 'on';
  }

  setMaintenance(on: boolean): boolean {
    const value = on ? 'on' : 'off';
    this.db
      .prepare(
        "INSERT INTO settings (key, value) VALUES ('maintenance', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(value);
    return on;
  }

  getSheetsSettings(): SheetsSettings {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = 'sheets'").get() as
      | { value: string }
      | undefined;
    return parseSheetsSettings(row?.value, this.defaultSpreadsheetId());
  }

  setSheetsSettings(partial: Partial<SheetsSettings>): SheetsSettings {
    const next = { ...this.getSheetsSettings(), ...partial };
    if (partial.spreadsheetId !== undefined) {
      const id = String(partial.spreadsheetId ?? '').trim();
      next.spreadsheetId = id || this.defaultSpreadsheetId();
    }
    this.db
      .prepare(
        "INSERT INTO settings (key, value) VALUES ('sheets', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(JSON.stringify(next));
    return next;
  }

  /**
   * Account members on a roster, unregistered `players` rows, and free agents.
   * Manager-only accounts and admins are omitted.
   */
  collectSheetPlayers(): SheetPlayerInput[] {
    const teams = this.getTeams();
    const seen = new Set<string>();
    const players: SheetPlayerInput[] = [];

    for (const team of teams) {
      for (const member of this.getTeamMembers(team.id)) {
        if (seen.has(member.id)) continue;
        seen.add(member.id);
        players.push({
          id: member.id,
          name: member.name,
          number: member.number,
          position: member.position,
          teamId: team.id,
          teamName: team.name,
        });
      }
      for (const roster of this.getRoster(team.id)) {
        if (seen.has(roster.id)) continue;
        seen.add(roster.id);
        players.push({
          id: roster.id,
          name: roster.name,
          number: roster.number,
          position: roster.position,
          teamId: team.id,
          teamName: team.name,
        });
      }
    }

    for (const agent of this.getFreeAgents()) {
      if (seen.has(agent.id)) continue;
      seen.add(agent.id);
      players.push({
        id: agent.id,
        name: agent.name,
        number: agent.number ?? null,
        position: agent.position,
        teamId: null,
        teamName: null,
      });
    }

    const stats = this.getPlayerStatsMap(players.map((player) => player.id));
    return players.map((player) => ({
      ...player,
      stats: stats.get(player.id) ?? emptyBattingLine(),
    }));
  }

  buildPlayerStatsWorkbook(updatedAt = new Date().toISOString()): PlayerStatsWorkbook {
    const settings = this.getSheetsSettings();
    return buildPlayerStatsWorkbook({
      teams: this.getTeams(),
      players: this.collectSheetPlayers(),
      spreadsheetId: settings.spreadsheetId,
      updatedAt,
    });
  }

  /** Earliest scheduled game as a naive local datetime, or null if none. */
  private earliestGameDateTime(): string | null {
    const rows = this.db.prepare('SELECT date, time FROM games').all() as Array<{ date: string; time: string }>;
    let earliest: string | null = null;
    for (const row of rows) {
      const combined = combineGameDateTime(row.date, row.time);
      if (!combined) continue;
      if (!earliest || combined < earliest) earliest = combined;
    }
    return earliest;
  }

  /**
   * Replace the season schedule with a freshly generated regular-season set
   * (one Wednesday-night round per week) built from the current teams.
   */
  generateSchedule(options: GenerateOptions = {}): Game[] {
    const teams = this.db.prepare('SELECT id, name, photoUrl FROM teams ORDER BY rowid').all() as TeamRow[];
    if (teams.length < 2) {
      throw new Error('Need at least two teams to generate a schedule');
    }
    const games = generateRoundRobin(teams.map(teamFromRow), {
      ...options,
      location: options.location ?? this.defaultLocation(),
    });
    const insert = this.db.prepare(
      `INSERT INTO games (id, date, homeTeamId, awayTeamId, homeScore, awayScore, played, field, time, location, week)
       VALUES (@id, @date, @homeTeamId, @awayTeamId, @homeScore, @awayScore, @played, @field, @time, @location, @week)`,
    );
    const tx = this.db.transaction(() => {
      this.db.prepare('DELETE FROM game_plate_appearances').run();
      this.db.prepare('DELETE FROM game_events').run();
      this.db.prepare('DELETE FROM game_scorers').run();
      this.db.prepare('DELETE FROM game_audit').run();
      this.db.prepare('DELETE FROM game_logs').run();
      this.db.prepare('DELETE FROM game_lineups').run();
      this.db.prepare('DELETE FROM games').run();
      this.db.prepare('DELETE FROM check_ins').run();
      this.db.prepare('DELETE FROM checkin_reminders').run();
      for (const game of games) {
        insert.run({ ...game, played: game.played ? 1 : 0 });
      }
    });
    tx();
    return this.getSchedule();
  }

  addPlayer(input: Omit<Player, 'id'>): Player {
    if (!this.getTeam(input.teamId)) {
      throw new Error(`Unknown team: ${input.teamId}`);
    }
    const playerName = requiredText(input.name, 'Player name', MAX_NAME_CHARS);
    const playerPosition = typeof input.position === 'string' ? input.position.trim() : '';
    if (playerPosition.length > MAX_POSITION_CHARS) {
      throw new Error(`Position must be ${MAX_POSITION_CHARS} characters or fewer`);
    }
    const player: Player = {
      id: `p${Date.now()}${Math.floor(Math.random() * 1000)}`,
      teamId: input.teamId,
      name: playerName,
      number: Number(input.number) || 0,
      position: playerPosition || 'Utility',
    };
    this.db
      .prepare(
        'INSERT INTO players (id, teamId, name, number, position) VALUES (@id, @teamId, @name, @number, @position)',
      )
      .run(player);
    return player;
  }

  recordResult(gameId: string, homeScore: number, awayScore: number, userId?: string): Game {
    const game = this.getGame(gameId);
    if (!game) {
      throw new Error(`Unknown game: ${gameId}`);
    }
    if (
      !Number.isInteger(homeScore) ||
      !Number.isInteger(awayScore) ||
      homeScore < 0 ||
      awayScore < 0 ||
      homeScore > MAX_FINAL_SCORE ||
      awayScore > MAX_FINAL_SCORE
    ) {
      throw new Error(`Scores must be whole numbers from 0 to ${MAX_FINAL_SCORE}`);
    }
    const now = new Date().toISOString();
    const awayLine = bumpInningLine(emptyLine(), 1, awayScore);
    const homeLine = bumpInningLine(emptyLine(), 1, homeScore);
    const tx = this.db.transaction(() => {
      this.db
        .prepare('UPDATE games SET homeScore = ?, awayScore = ?, played = 1 WHERE id = ?')
        .run(homeScore, awayScore, gameId);
      this.ensureGameLog(gameId);
      this.db
        .prepare(
          'UPDATE game_logs SET awayLine = ?, homeLine = ?, updatedAt = ?, updatedByUserId = ? WHERE gameId = ?',
        )
        .run(JSON.stringify(awayLine), JSON.stringify(homeLine), now, userId ?? null, gameId);
    });
    tx();
    game.homeScore = homeScore;
    game.awayScore = awayScore;
    game.played = true;
    return game;
  }

  getGameLog(gameId: string): GameLog | undefined {
    const row = this.db.prepare('SELECT * FROM game_logs WHERE gameId = ?').get(gameId) as GameLogRow | undefined;
    return row ? gameLogFromRow(row) : undefined;
  }

  getGameLogs(): Map<string, GameLog> {
    const rows = this.db.prepare('SELECT * FROM game_logs').all() as GameLogRow[];
    return new Map(rows.map((row) => [row.gameId, gameLogFromRow(row)]));
  }

  getGameBox(game: Game, log?: GameLog | null): GameBoxScore {
    return boxFromParts(game.homeScore, game.awayScore, log ?? this.getGameLog(game.id));
  }

  listLineupCandidates(teamId: string): LineupPlayer[] {
    const members = this.getTeamMembers(teamId).map(
      (m): LineupPlayer => ({
        id: m.id,
        name: m.name,
        number: m.number,
        position: m.position,
      }),
    );
    const seen = new Set(members.map((m) => m.id));
    const extras = this.getRoster(teamId)
      .filter((p) => !seen.has(p.id))
      .map(
        (p): LineupPlayer => ({
          id: p.id,
          name: p.name,
          number: p.number,
          position: p.position,
        }),
      );
    return [...members, ...extras];
  }

  getLineupSlots(gameId: string, teamId: string): { slots: LineupPlayer[]; saved: boolean } {
    const candidates = this.listLineupCandidates(teamId);
    const byId = new Map(candidates.map((c) => [c.id, c]));
    const row = this.db
      .prepare('SELECT playerIds FROM game_lineups WHERE gameId = ? AND teamId = ?')
      .get(gameId, teamId) as { playerIds: string } | undefined;
    const savedIds = parsePlayerIds(row?.playerIds);
    const slots = savedIds.map((id) => byId.get(id)).filter((slot): slot is LineupPlayer => Boolean(slot));
    if (slots.length > 0) return { slots, saved: true };
    return { slots: candidates, saved: false };
  }

  buildGameLineup(
    game: Game,
    teamId: string,
    user?: PublicUser | null,
    nowMs = Date.now(),
    statsByPlayer?: Map<string, PlayerBattingLine>,
  ): GameLineup {
    const { slots: rawSlots, saved } = this.getLineupSlots(game.id, teamId);
    const slots = rawSlots.map((slot) => ({
      ...slot,
      stats: statsByPlayer?.get(slot.id) ?? emptyBattingLine(),
    }));
    const log = this.getGameLog(game.id);
    const index =
      teamId === game.homeTeamId ? (log?.homeBatterIndex ?? 0) : teamId === game.awayTeamId ? (log?.awayBatterIndex ?? 0) : 0;
    const atBat = slots.length ? slots[wrapBatterIndex(index, slots.length)] : null;
    const onDeck = slots.length ? slots[wrapBatterIndex(index + 1, slots.length)] : null;
    const scheduledMs = scheduledStartMs(game.date, game.time);
    const isAdmin = user?.role === 'admin';
    const ownsTeam = Boolean(user && (isAdmin || (user.role === 'manager' && user.teamId === teamId)));
    return {
      teamId,
      slots,
      atBat,
      onDeck,
      canEdit: ownsTeam && canEditLineup(scheduledMs, nowMs, isAdmin),
      locksAt: lineupLocksAt(scheduledMs),
      saved,
    };
  }

  setGameLineup(gameId: string, teamId: string, playerIds: string[], userId: string): void {
    const game = this.getGame(gameId);
    if (!game) throw new Error(`Unknown game: ${gameId}`);
    if (teamId !== game.homeTeamId && teamId !== game.awayTeamId) {
      throw new Error('Team is not playing in this game');
    }
    const allowed = new Set(this.listLineupCandidates(teamId).map((p) => p.id));
    const ids = parsePlayerIds(playerIds);
    if (ids.length === 0) throw new Error('Lineup needs at least one player');
    if (new Set(ids).size !== ids.length) throw new Error('Lineup cannot list the same player twice');
    const unknown = ids.find((id) => !allowed.has(id));
    if (unknown) throw new Error('Every lineup player must be on this team');
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO game_lineups (gameId, teamId, playerIds, updatedAt, updatedByUserId)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(gameId, teamId) DO UPDATE SET
           playerIds = excluded.playerIds,
           updatedAt = excluded.updatedAt,
           updatedByUserId = excluded.updatedByUserId`,
      )
      .run(gameId, teamId, JSON.stringify(ids), now, userId);
  }

  private lineupLength(gameId: string, teamId: string): number {
    return this.getLineupSlots(gameId, teamId).slots.length;
  }

  private stepOutsAndBatters(
    log: GameLog,
    awayLen: number,
    homeLen: number,
    delta: number,
  ): {
    inning: number;
    half: InningHalf;
    outs: number;
    awayBatterIndex: number;
    homeBatterIndex: number;
  } {
    let inning = log.currentInning;
    let half = log.currentHalf;
    let outs = log.currentOuts;
    let awayBatterIndex = log.awayBatterIndex;
    let homeBatterIndex = log.homeBatterIndex;
    const step = Math.trunc(delta);
    if (step > 0) {
      for (let i = 0; i < step; i += 1) {
        if (half === 'top') awayBatterIndex = stepBatterIndex(awayBatterIndex, awayLen, 1);
        else homeBatterIndex = stepBatterIndex(homeBatterIndex, homeLen, 1);
        const next = stepHalfInning(inning, half, outs, 1);
        inning = next.inning;
        half = next.half;
        outs = next.outs;
      }
    } else {
      for (let i = 0; i < -step; i += 1) {
        const next = stepHalfInning(inning, half, outs, -1);
        inning = next.inning;
        half = next.half;
        outs = next.outs;
        if (half === 'top') awayBatterIndex = stepBatterIndex(awayBatterIndex, awayLen, -1);
        else homeBatterIndex = stepBatterIndex(homeBatterIndex, homeLen, -1);
      }
    }
    return { inning, half, outs, awayBatterIndex, homeBatterIndex };
  }

  startLiveGame(gameId: string, userId: string, now = new Date()): GameLog {
    const game = this.getGame(gameId);
    if (!game) {
      throw new Error(`Unknown game: ${gameId}`);
    }
    const iso = now.toISOString();
    const tx = this.db.transaction(() => {
      this.ensureGameLog(gameId);
      const existing = this.getGameLog(gameId);
      if (existing?.liveStartedAt) return;
      this.db
        .prepare(
          'UPDATE game_logs SET liveStartedAt = ?, updatedAt = ?, updatedByUserId = ? WHERE gameId = ?',
        )
        .run(iso, iso, userId, gameId);
    });
    tx();
    return this.getGameLog(gameId)!;
  }

  /** True once a scorer has called the game final. Returns false when it was already final. */
  finalizeGame(gameId: string, userId: string, now = new Date()): boolean {
    if (!this.getGame(gameId)) {
      throw new Error(`Unknown game: ${gameId}`);
    }
    let changed = false;
    const tx = this.db.transaction(() => {
      this.ensureGameLog(gameId);
      if (this.getGameLog(gameId)?.finalizedAt) return;
      const iso = now.toISOString();
      this.db
        .prepare('UPDATE game_logs SET finalizedAt = ?, updatedAt = ?, updatedByUserId = ? WHERE gameId = ?')
        .run(iso, iso, userId, gameId);
      changed = true;
    });
    tx();
    return changed;
  }

  /** Takes a game back out of final so the score can be fixed. */
  reopenGame(gameId: string, userId: string, now = new Date()): boolean {
    if (!this.getGame(gameId)) {
      throw new Error(`Unknown game: ${gameId}`);
    }
    const log = this.getGameLog(gameId);
    if (!log?.finalizedAt) return false;
    const iso = now.toISOString();
    this.db
      .prepare('UPDATE game_logs SET finalizedAt = NULL, updatedAt = ?, updatedByUserId = ? WHERE gameId = ?')
      .run(iso, userId, gameId);
    return true;
  }

  bumpScoreStat(gameId: string, side: ScoreSide, stat: ScoreStat, delta: number, userId: string): Game {
    const game = this.getGame(gameId);
    if (!game) {
      throw new Error(`Unknown game: ${gameId}`);
    }
    if (side !== 'home' && side !== 'away') {
      throw new Error('side must be home or away');
    }
    if (stat !== 'runs' && stat !== 'hits' && stat !== 'walks' && stat !== 'outs') {
      throw new Error('stat must be runs, hits, walks, or outs');
    }
    const step = Math.trunc(delta);
    if (!Number.isFinite(step) || step === 0) {
      return game;
    }
    checkScoreStep(step);
    const now = new Date().toISOString();
    const tx = this.db.transaction(() => {
      this.ensureGameLog(gameId);
      if (stat === 'runs') {
        const log = this.getGameLog(gameId)!;
        this.writeInningRun(gameId, side, log.currentInning, step, now, userId);
      } else {
        const column =
          stat === 'hits'
            ? side === 'home'
              ? 'homeHits'
              : 'awayHits'
            : stat === 'walks'
              ? side === 'home'
                ? 'homeWalks'
                : 'awayWalks'
            : side === 'home'
              ? 'homeOuts'
              : 'awayOuts';
        const log = this.getGameLog(gameId)!;
        const next = clampStat(Number(log[column]) + step);
        this.db.prepare(`UPDATE game_logs SET ${column} = ? WHERE gameId = ?`).run(next, gameId);
        if (stat === 'hits' || stat === 'walks') {
          const length = this.lineupLength(gameId, side === 'home' ? game.homeTeamId : game.awayTeamId);
          const indexCol = side === 'home' ? 'homeBatterIndex' : 'awayBatterIndex';
          const paResult: StoredPlayResult = stat === 'hits' ? 'single' : 'walk';
          let index = log[indexCol];
          if (step > 0) {
            for (let i = 0; i < step; i += 1) {
              this.creditBatter(game, side, paResult, index, log.currentInning, log.currentHalf);
              index = stepBatterIndex(index, length, 1);
            }
          } else {
            for (let i = 0; i < -step; i += 1) {
              this.popLastPlateAppearance(gameId, paResult, side);
            }
          }
          const nextIndex = stepBatterIndex(log[indexCol], length, step);
          this.db.prepare(`UPDATE game_logs SET ${indexCol} = ? WHERE gameId = ?`).run(nextIndex, gameId);
          if (stat === 'hits') this.syncHitsFromPlays(gameId);
        }
      }
      this.db
        .prepare('UPDATE game_logs SET updatedAt = ?, updatedByUserId = ? WHERE gameId = ?')
        .run(now, userId, gameId);
    });
    tx();
    return this.getGame(gameId)!;
  }

  bumpCurrentOuts(gameId: string, delta: number, userId: string): GameLog {
    const game = this.getGame(gameId);
    if (!game) {
      throw new Error(`Unknown game: ${gameId}`);
    }
    const step = Math.trunc(delta);
    if (!Number.isFinite(step)) {
      throw new Error('delta must be a number');
    }
    checkScoreStep(step);
    const now = new Date().toISOString();
    const tx = this.db.transaction(() => {
      this.ensureGameLog(gameId);
      const log = this.getGameLog(gameId)!;
      const awayLen = this.lineupLength(gameId, game.awayTeamId);
      const homeLen = this.lineupLength(gameId, game.homeTeamId);
      if (step > 0) {
        let awayIndex = log.awayBatterIndex;
        let homeIndex = log.homeBatterIndex;
        let inning = log.currentInning;
        let half = log.currentHalf;
        let outs = log.currentOuts;
        for (let i = 0; i < step; i += 1) {
          const side = batterSide(half);
          this.creditBatter(game, side, 'out', side === 'home' ? homeIndex : awayIndex, inning, half);
          if (half === 'top') awayIndex = stepBatterIndex(awayIndex, awayLen, 1);
          else homeIndex = stepBatterIndex(homeIndex, homeLen, 1);
          const flipped = stepHalfInning(inning, half, outs, 1);
          inning = flipped.inning;
          half = flipped.half;
          outs = flipped.outs;
        }
      } else {
        for (let i = 0; i < -step; i += 1) {
          this.popLastPlateAppearance(gameId, 'out');
        }
      }
      const next = this.stepOutsAndBatters(log, awayLen, homeLen, step);
      const awayLine = lineForDisplay(log.awayLine, next.inning, log.homeLine);
      const homeLine = lineForDisplay(log.homeLine, next.inning, awayLine);
      this.db
        .prepare(
          `UPDATE game_logs SET currentOuts = ?, currentInning = ?, currentHalf = ?,
           awayBatterIndex = ?, homeBatterIndex = ?,
           awayLine = ?, homeLine = ?, updatedAt = ?, updatedByUserId = ? WHERE gameId = ?`,
        )
        .run(
          next.outs,
          next.inning,
          next.half,
          next.awayBatterIndex,
          next.homeBatterIndex,
          JSON.stringify(awayLine),
          JSON.stringify(homeLine),
          now,
          userId,
          gameId,
        );
    });
    tx();
    return this.getGameLog(gameId)!;
  }

  bumpInningRun(gameId: string, side: ScoreSide, inning: number, delta: number, userId: string): Game {
    const game = this.getGame(gameId);
    if (!game) {
      throw new Error(`Unknown game: ${gameId}`);
    }
    if (side !== 'home' && side !== 'away') {
      throw new Error('side must be home or away');
    }
    const step = Math.trunc(delta);
    if (!Number.isFinite(step) || step === 0) {
      return game;
    }
    checkScoreStep(step);
    if (!Number.isInteger(inning) || inning < 1 || inning > MAX_INNING) {
      throw new Error(`inning must be a whole number from 1 to ${MAX_INNING}`);
    }
    const now = new Date().toISOString();
    const tx = this.db.transaction(() => {
      this.ensureGameLog(gameId);
      this.writeInningRun(gameId, side, inning, step, now, userId);
    });
    tx();
    return this.getGame(gameId)!;
  }

  private writeInningRun(
    gameId: string,
    side: ScoreSide,
    inning: number,
    step: number,
    now: string,
    userId: string,
  ): void {
    const log = this.getGameLog(gameId)!;
    const target = Math.max(1, Math.trunc(inning) || log.currentInning);
    const awayLine =
      side === 'away' ? bumpInningLine(log.awayLine, target, step) : lineForDisplay(log.awayLine, target, log.homeLine);
    const homeLine =
      side === 'home' ? bumpInningLine(log.homeLine, target, step) : lineForDisplay(log.homeLine, target, awayLine);
    const awayRuns = sumLine(awayLine);
    const homeRuns = sumLine(homeLine);
    if (awayRuns === 0 && homeRuns === 0) {
      // Taking the last run back off the board must not leave a 0-0 tie in the standings.
      this.db
        .prepare('UPDATE games SET homeScore = NULL, awayScore = NULL, played = 0 WHERE id = ?')
        .run(gameId);
    } else {
      this.db
        .prepare('UPDATE games SET homeScore = ?, awayScore = ?, played = 1 WHERE id = ?')
        .run(homeRuns, awayRuns, gameId);
    }
    this.db
      .prepare(
        'UPDATE game_logs SET awayLine = ?, homeLine = ?, updatedAt = ?, updatedByUserId = ? WHERE gameId = ?',
      )
      .run(JSON.stringify(awayLine), JSON.stringify(homeLine), now, userId, gameId);
  }

  private ensureUserColumns(): void {
    const userCols = new Set(
      (this.db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>).map((c) => c.name),
    );
    if (!userCols.has('onRoster')) {
      this.db.exec('ALTER TABLE users ADD COLUMN onRoster INTEGER NOT NULL DEFAULT 1');
    }
    const extras: Array<[string, string]> = [
      ['skillLevel', 'TEXT'],
      ['phone', 'TEXT'],
      ['sharePhone', 'INTEGER NOT NULL DEFAULT 0'],
      ['waiverUrl', 'TEXT'],
      ['waiverStatus', "TEXT NOT NULL DEFAULT 'none'"],
      ['waiverReviewedBy', 'TEXT'],
      ['waiverReviewedAt', 'TEXT'],
    ];
    for (const [name, spec] of extras) {
      if (!userCols.has(name)) {
        this.db.exec(`ALTER TABLE users ADD COLUMN ${name} ${spec}`);
      }
    }
    const pendingCols = new Set(
      (this.db.prepare('PRAGMA table_info(pending_managers)').all() as Array<{ name: string }>).map((c) => c.name),
    );
    if (!pendingCols.has('onRoster')) {
      this.db.exec('ALTER TABLE pending_managers ADD COLUMN onRoster INTEGER NOT NULL DEFAULT 1');
    }
  }

  private ensureFaInvitesTable(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS fa_invites (
        id TEXT PRIMARY KEY,
        fromUserId TEXT NOT NULL,
        teamId TEXT NOT NULL,
        toUserId TEXT NOT NULL,
        gameId TEXT,
        week INTEGER,
        status TEXT NOT NULL,
        createdAt TEXT NOT NULL
      )
    `);
  }

  private ensurePlateAppearancesTable(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS game_plate_appearances (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        gameId TEXT NOT NULL,
        playerId TEXT NOT NULL,
        teamId TEXT NOT NULL,
        side TEXT NOT NULL,
        result TEXT NOT NULL,
        inning INTEGER,
        half TEXT,
        createdAt TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_pa_player ON game_plate_appearances (playerId);
      CREATE INDEX IF NOT EXISTS idx_pa_game ON game_plate_appearances (gameId);
    `);
    const master = this.db
      .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'game_plate_appearances'`)
      .get() as { sql: string } | undefined;
    const cols = new Set(
      (this.db.prepare('PRAGMA table_info(game_plate_appearances)').all() as Array<{ name: string }>).map((c) => c.name),
    );
    const restrictive = Boolean(master?.sql?.includes('CHECK') && !master.sql.includes('single'));
    if (restrictive || !cols.has('inning') || !cols.has('half')) {
      this.rebuildPlateAppearancesTable();
    } else {
      this.db.prepare(`UPDATE game_plate_appearances SET result = 'single' WHERE result = 'hit'`).run();
    }
  }

  private rebuildPlateAppearancesTable(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS game_plate_appearances_v2 (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        gameId TEXT NOT NULL,
        playerId TEXT NOT NULL,
        teamId TEXT NOT NULL,
        side TEXT NOT NULL,
        result TEXT NOT NULL,
        inning INTEGER,
        half TEXT,
        createdAt TEXT NOT NULL
      );
      INSERT INTO game_plate_appearances_v2 (id, gameId, playerId, teamId, side, result, inning, half, createdAt)
      SELECT id, gameId, playerId, teamId, side,
        CASE result WHEN 'hit' THEN 'single' ELSE result END,
        NULL, NULL, createdAt
      FROM game_plate_appearances;
      DROP TABLE game_plate_appearances;
      ALTER TABLE game_plate_appearances_v2 RENAME TO game_plate_appearances;
      CREATE INDEX IF NOT EXISTS idx_pa_player ON game_plate_appearances (playerId);
      CREATE INDEX IF NOT EXISTS idx_pa_game ON game_plate_appearances (gameId);
    `);
  }

  private lineupSlots(gameId: string, teamId: string): LineupPlayer[] {
    return this.getLineupSlots(gameId, teamId).slots;
  }

  private recordPlateAppearance(
    gameId: string,
    playerId: string,
    teamId: string,
    side: ScoreSide,
    result: StoredPlayResult,
    inning?: number | null,
    half?: InningHalf | null,
  ): void {
    this.db
      .prepare(
        `INSERT INTO game_plate_appearances (gameId, playerId, teamId, side, result, inning, half, createdAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(gameId, playerId, teamId, side, result, inning ?? null, half ?? null, new Date().toISOString());
  }

  private popLastPlateAppearance(gameId: string, result: StoredPlayResult, side?: ScoreSide): void {
    const results =
      result === 'single'
        ? ['single', 'hit', 'double', 'triple', 'homer']
        : result === 'out'
          ? ['out', 'strikeout']
          : [result];
    const placeholders = results.map(() => '?').join(', ');
    const row = side
      ? (this.db
          .prepare(
            `SELECT id FROM game_plate_appearances
             WHERE gameId = ? AND result IN (${placeholders}) AND side = ?
             ORDER BY id DESC LIMIT 1`,
          )
          .get(gameId, ...results, side) as { id: number } | undefined)
      : (this.db
          .prepare(
            `SELECT id FROM game_plate_appearances
             WHERE gameId = ? AND result IN (${placeholders})
             ORDER BY id DESC LIMIT 1`,
          )
          .get(gameId, ...results) as { id: number } | undefined);
    if (row) this.db.prepare('DELETE FROM game_plate_appearances WHERE id = ?').run(row.id);
  }

  private creditBatter(
    game: Game,
    side: ScoreSide,
    result: StoredPlayResult,
    batterIndex: number,
    inning?: number | null,
    half?: InningHalf | null,
  ): void {
    const teamId = side === 'home' ? game.homeTeamId : game.awayTeamId;
    const slots = this.lineupSlots(game.id, teamId);
    if (slots.length === 0) return;
    const batter = slots[wrapBatterIndex(batterIndex, slots.length)];
    if (batter) this.recordPlateAppearance(game.id, batter.id, teamId, side, result, inning, half);
  }

  private syncHitsFromPlays(gameId: string): void {
    const rows = this.db
      .prepare(`SELECT side, result FROM game_plate_appearances WHERE gameId = ?`)
      .all(gameId) as Array<{ side: string; result: string }>;
    let homeHits = 0;
    let awayHits = 0;
    for (const row of rows) {
      const result = normalizePlayResult(row.result) ?? row.result;
      if (!isHitResult(result)) continue;
      if (row.side === 'home') homeHits += 1;
      else awayHits += 1;
    }
    this.db.prepare('UPDATE game_logs SET homeHits = ?, awayHits = ? WHERE gameId = ?').run(homeHits, awayHits, gameId);
  }

  listGamePlays(gameId: string): GamePlay[] {
    const rows = this.db
      .prepare(
        `SELECT pa.id, pa.playerId, pa.teamId, pa.side, pa.result, pa.inning, pa.half, pa.createdAt,
                COALESCE(u.name, p.name, 'Unknown') AS name
         FROM game_plate_appearances pa
         LEFT JOIN users u ON u.id = pa.playerId
         LEFT JOIN players p ON p.id = pa.playerId
         WHERE pa.gameId = ?
         ORDER BY pa.id ASC`,
      )
      .all(gameId) as Array<{
      id: number;
      playerId: string;
      teamId: string;
      side: string;
      result: string;
      inning: number | null;
      half: string | null;
      createdAt: string;
      name: string;
    }>;
    return rows.map((row) => ({
      id: row.id,
      playerId: row.playerId,
      name: row.name,
      result: (normalizePlayResult(row.result) ?? 'out') as StoredPlayResult,
      side: row.side === 'home' ? 'home' : 'away',
      inning: row.inning == null ? null : Math.max(1, clampStat(row.inning) || 1),
      half: row.half === 'bottom' ? 'bottom' : row.half === 'top' ? 'top' : null,
      createdAt: row.createdAt,
    }));
  }

  recordPlay(gameId: string, rawResult: unknown, userId: string): Game {
    const play = normalizePlayResult(rawResult);
    if (!play || !isLivePlayResult(play)) {
      throw new Error('Play must be single, double, triple, homer, out, or strikeout');
    }
    const game = this.getGame(gameId);
    if (!game) throw new Error(`Unknown game: ${gameId}`);
    const now = new Date().toISOString();
    const tx = this.db.transaction(() => {
      this.ensureGameLog(gameId);
      const log = this.getGameLog(gameId)!;
      const side = batterSide(log.currentHalf);
      const teamId = side === 'home' ? game.homeTeamId : game.awayTeamId;
      const slots = this.lineupSlots(gameId, teamId);
      if (slots.length === 0) {
        throw new Error("Set the batting team's lineup before recording plays.");
      }
      const awayLen = this.lineupLength(gameId, game.awayTeamId);
      const homeLen = this.lineupLength(gameId, game.homeTeamId);
      const index = side === 'home' ? log.homeBatterIndex : log.awayBatterIndex;
      this.creditBatter(game, side, play, index, log.currentInning, log.currentHalf);
      if (isHitResult(play)) {
        const length = side === 'home' ? homeLen : awayLen;
        const indexCol = side === 'home' ? 'homeBatterIndex' : 'awayBatterIndex';
        const nextIndex = stepBatterIndex(index, length, 1);
        this.db
          .prepare(`UPDATE game_logs SET ${indexCol} = ?, updatedAt = ?, updatedByUserId = ? WHERE gameId = ?`)
          .run(nextIndex, now, userId, gameId);
        this.syncHitsFromPlays(gameId);
      } else {
        const next = this.stepOutsAndBatters(log, awayLen, homeLen, 1);
        const awayLine = lineForDisplay(log.awayLine, next.inning, log.homeLine);
        const homeLine = lineForDisplay(log.homeLine, next.inning, awayLine);
        this.db
          .prepare(
            `UPDATE game_logs SET currentOuts = ?, currentInning = ?, currentHalf = ?,
             awayBatterIndex = ?, homeBatterIndex = ?,
             awayLine = ?, homeLine = ?, updatedAt = ?, updatedByUserId = ? WHERE gameId = ?`,
          )
          .run(
            next.outs,
            next.inning,
            next.half,
            next.awayBatterIndex,
            next.homeBatterIndex,
            JSON.stringify(awayLine),
            JSON.stringify(homeLine),
            now,
            userId,
            gameId,
          );
      }
    });
    tx();
    return this.getGame(gameId)!;
  }

  // ---- Who is keeping the book, and a record of what they did ----

  private ensureScorerTables(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS game_scorers (
        gameId TEXT PRIMARY KEY,
        userId TEXT NOT NULL,
        name TEXT NOT NULL,
        takenAt TEXT NOT NULL,
        lastActionAt TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS game_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        gameId TEXT NOT NULL,
        at TEXT NOT NULL,
        userId TEXT,
        name TEXT NOT NULL,
        action TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_audit_game ON game_audit (gameId);
    `);
  }

  getScorer(gameId: string): { userId: string; name: string; takenAt: string; lastActionAt: string } | null {
    const row = this.db.prepare('SELECT userId, name, takenAt, lastActionAt FROM game_scorers WHERE gameId = ?').get(gameId) as
      | { userId: string; name: string; takenAt: string; lastActionAt: string }
      | undefined;
    return row ?? null;
  }

  /** Puts the book in this person's hands (replacing whoever had it). */
  setScorer(gameId: string, userId: string, name: string): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO game_scorers (gameId, userId, name, takenAt, lastActionAt) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(gameId) DO UPDATE SET userId = excluded.userId, name = excluded.name,
           takenAt = excluded.takenAt, lastActionAt = excluded.lastActionAt`,
      )
      .run(gameId, userId, name, now, now);
  }

  touchScorer(gameId: string): void {
    this.db.prepare('UPDATE game_scorers SET lastActionAt = ? WHERE gameId = ?').run(new Date().toISOString(), gameId);
  }

  clearScorer(gameId: string): void {
    this.db.prepare('DELETE FROM game_scorers WHERE gameId = ?').run(gameId);
  }

  addAudit(gameId: string, user: { id: string; name: string }, action: string): void {
    this.db
      .prepare('INSERT INTO game_audit (gameId, at, userId, name, action) VALUES (?, ?, ?, ?, ?)')
      .run(gameId, new Date().toISOString(), user.id, user.name, action.slice(0, 300));
  }

  listAudit(gameId: string): Array<{ id: number; at: string; name: string; action: string }> {
    return this.db
      .prepare('SELECT id, at, name, action FROM game_audit WHERE gameId = ? ORDER BY id DESC LIMIT 500')
      .all(gameId) as Array<{ id: number; at: string; name: string; action: string }>;
  }

  /** True when this person told the league they are coming to the games that week. */
  isCheckedIn(userId: string, week: number): boolean {
    const row = this.db.prepare("SELECT 1 AS ok FROM check_ins WHERE userId = ? AND week = ? AND status = 'in'").get(userId, week) as
      | { ok: number }
      | undefined;
    return Boolean(row);
  }

  private ensureGameEventsTable(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS game_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        gameId TEXT NOT NULL,
        batterId TEXT NOT NULL,
        teamId TEXT NOT NULL,
        result TEXT NOT NULL,
        batterTo TEXT NOT NULL,
        moves TEXT NOT NULL,
        rbi INTEGER,
        errors INTEGER NOT NULL DEFAULT 0,
        createdAt TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_events_game ON game_events (gameId);
    `);
    const columns = (this.db.prepare('PRAGMA table_info(game_events)').all() as Array<{ name: string }>).map((c) => c.name);
    if (!columns.includes('fielders')) this.db.exec("ALTER TABLE game_events ADD COLUMN fielders TEXT NOT NULL DEFAULT '[]'");
    if (!columns.includes('ball')) this.db.exec('ALTER TABLE game_events ADD COLUMN ball TEXT');
  }

  // ---- Scorebook: plays with runners, replayed to give the score ----

  listBookEvents(gameId: string): BookEvent[] {
    const rows = this.db
      .prepare('SELECT * FROM game_events WHERE gameId = ? ORDER BY id ASC')
      .all(gameId) as Array<{
      id: number;
      batterId: string;
      teamId: string;
      result: string;
      batterTo: string;
      moves: string;
      rbi: number | null;
      errors: number;
      fielders: string;
      ball: string | null;
    }>;
    return rows.map((row) => ({
      id: row.id,
      batterId: row.batterId,
      teamId: row.teamId,
      result: row.result as BookEvent['result'],
      batterTo: (['1', '2', '3'].includes(row.batterTo) ? Number(row.batterTo) : row.batterTo) as Dest,
      moves: JSON.parse(row.moves) as RunnerMove[],
      rbi: row.rbi,
      errors: row.errors,
      fielders: JSON.parse(row.fielders || '[]') as number[],
      ball: (row.ball as BookEvent['ball']) ?? null,
    }));
  }

  bookActive(gameId: string): boolean {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM game_events WHERE gameId = ?').get(gameId) as { n: number };
    return row.n > 0;
  }

  private bookTeams(game: Game): { away: string; home: string } {
    return { away: game.awayTeamId, home: game.homeTeamId };
  }

  private playerNames(ids: string[]): Map<string, string> {
    const names = new Map<string, string>();
    const unique = [...new Set(ids)];
    if (unique.length === 0) return names;
    const marks = unique.map(() => '?').join(',');
    for (const row of this.db.prepare(`SELECT id, name FROM users WHERE id IN (${marks})`).all(...unique) as Array<{ id: string; name: string }>) {
      names.set(row.id, row.name);
    }
    for (const row of this.db.prepare(`SELECT id, name FROM players WHERE id IN (${marks})`).all(...unique) as Array<{ id: string; name: string }>) {
      if (!names.has(row.id)) names.set(row.id, row.name);
    }
    return names;
  }

  /** The scorebook for a game as the app shows it, or null when the game is not scored this way. */
  getScorebook(game: Game): ScorebookView | null {
    const events = this.listBookEvents(game.id);
    if (events.length === 0) return null;
    try {
      const { state, pas } = replayBook(events, this.bookTeams(game));
      const names = this.playerNames(events.map((e) => e.batterId));
      const byId = new Map(pas.map((p) => [p.id, p]));
      const side = battingSide(state.half);
      const teamId = side === 'home' ? game.homeTeamId : game.awayTeamId;
      const slots = this.lineupSlots(game.id, teamId);
      const count = side === 'home' ? state.homePas : state.awayPas;
      const nextBatter = slots.length ? slots[wrapBatterIndex(count, slots.length)] : null;
      return {
        inning: state.inning,
        half: state.half,
        outs: state.outs,
        bases: state.bases.map((id) => {
          if (id === null) return null;
          const pa = byId.get(id)!;
          return { paId: id, batterId: pa.batterId, name: names.get(pa.batterId) ?? 'Unknown' };
        }),
        pas: pas.map((pa) => ({ ...pa, name: names.get(pa.batterId) ?? 'Unknown' })),
        awayHits: state.awayHits,
        homeHits: state.homeHits,
        awayErrors: state.awayErrors,
        homeErrors: state.homeErrors,
        awayLob: state.awayLob,
        homeLob: state.homeLob,
        nextBatter,
      };
    } catch {
      return null;
    }
  }

  /** True when the game already has a score from the simple pad or the old play pad. */
  hasHandScoring(game: Game): boolean {
    const log = this.getGameLog(game.id);
    const plays = this.db.prepare('SELECT COUNT(*) AS n FROM game_plate_appearances WHERE gameId = ?').get(game.id) as { n: number };
    if (plays.n > 0) return true;
    if (game.played) return true;
    if (!log) return false;
    return sumLine(log.awayLine) > 0 || sumLine(log.homeLine) > 0 || log.currentOuts > 0 || log.currentInning > 1 || log.currentHalf === 'bottom';
  }

  /** Writes everything the rest of the app reads (line score, outs, standings, player stats) from the plays. */
  private rebuildFromEvents(game: Game, userId: string): void {
    const events = this.listBookEvents(game.id);
    const { state, pas } = replayBook(events, this.bookTeams(game));
    const now = new Date().toISOString();
    this.ensureGameLog(game.id);
    const awayLine = padLine(state.awayLine);
    const homeLine = padLine(state.homeLine);
    const awayLen = this.lineupLength(game.id, game.awayTeamId);
    const homeLen = this.lineupLength(game.id, game.homeTeamId);
    this.db
      .prepare(
        `UPDATE game_logs SET awayLine = ?, homeLine = ?, currentInning = ?, currentHalf = ?, currentOuts = ?,
         awayBatterIndex = ?, homeBatterIndex = ?, awayHits = ?, homeHits = ?, updatedAt = ?, updatedByUserId = ?
         WHERE gameId = ?`,
      )
      .run(
        JSON.stringify(awayLine),
        JSON.stringify(homeLine),
        state.inning,
        state.half,
        state.outs,
        awayLen > 0 ? state.awayPas % awayLen : 0,
        homeLen > 0 ? state.homePas % homeLen : 0,
        state.awayHits,
        state.homeHits,
        now,
        userId,
        game.id,
      );
    const awayRuns = sumLine(awayLine);
    const homeRuns = sumLine(homeLine);
    if (awayRuns === 0 && homeRuns === 0) {
      this.db.prepare('UPDATE games SET homeScore = NULL, awayScore = NULL, played = 0 WHERE id = ?').run(game.id);
    } else {
      this.db.prepare('UPDATE games SET homeScore = ?, awayScore = ?, played = 1 WHERE id = ?').run(homeRuns, awayRuns, game.id);
    }
    // Player stats read plate appearances, so they are rewritten from the plays too. A sacrifice fly is not an at-bat.
    this.db.prepare('DELETE FROM game_plate_appearances WHERE gameId = ?').run(game.id);
    for (const pa of pas) {
      const stored = storedResultFor(pa);
      if (stored) this.recordPlateAppearance(game.id, pa.batterId, pa.teamId, pa.side, stored, pa.inning, pa.half);
    }
  }

  recordBookPlay(gameId: string, input: BookPlayInput, userId: string): Game {
    const game = this.getGame(gameId);
    if (!game) throw new Error(`Unknown game: ${gameId}`);
    try {
      const tx = this.db.transaction(() => {
        const events = this.listBookEvents(gameId);
        if (events.length === 0 && this.hasHandScoring(game)) {
          throw new ScorebookError(
            'This game already has a score from Simple scoring. Finish it there, or take the score back to 0–0 first.',
          );
        }
        const { state } = replayBook(events, this.bookTeams(game));
        const side = battingSide(state.half);
        const teamId = side === 'home' ? game.homeTeamId : game.awayTeamId;
        const slots = this.lineupSlots(gameId, teamId);
        if (slots.length === 0) {
          throw new ScorebookError("Set the batting team's lineup before recording plays.");
        }
        const batter = slots[wrapBatterIndex(side === 'home' ? state.homePas : state.awayPas, slots.length)];
        const done = completeInput(input, state.bases);
        this.db
          .prepare(
            `INSERT INTO game_events (gameId, batterId, teamId, result, batterTo, moves, rbi, errors, fielders, ball, createdAt)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(gameId, batter.id, teamId, input.result, String(done.batterTo), JSON.stringify(done.moves), done.rbi, done.errors, JSON.stringify(done.fielders), done.ball, new Date().toISOString());
        this.rebuildFromEvents(game, userId); // replays, so a play that cannot happen rolls everything back
      });
      tx();
    } catch (err) {
      if (err instanceof ScorebookError) throw new Error(err.message);
      throw err;
    }
    return this.getGame(gameId)!;
  }

  editBookPlay(gameId: string, eventId: number, input: BookPlayInput, userId: string): Game {
    const game = this.getGame(gameId);
    if (!game) throw new Error(`Unknown game: ${gameId}`);
    try {
      const tx = this.db.transaction(() => {
        const events = this.listBookEvents(gameId);
        const index = events.findIndex((e) => e.id === eventId);
        if (index < 0) throw new ScorebookError('That play was not found');
        const before = replayBook(events.slice(0, index), this.bookTeams(game)).state;
        const done = completeInput(input, before.bases);
        this.db
          .prepare('UPDATE game_events SET result = ?, batterTo = ?, moves = ?, rbi = ?, errors = ?, fielders = ?, ball = ? WHERE id = ? AND gameId = ?')
          .run(input.result, String(done.batterTo), JSON.stringify(done.moves), done.rbi, done.errors, JSON.stringify(done.fielders), done.ball, eventId, gameId);
        this.rebuildFromEvents(game, userId);
      });
      tx();
    } catch (err) {
      if (err instanceof ScorebookError) throw new Error(err.message);
      throw err;
    }
    return this.getGame(gameId)!;
  }

  /** Takes back the most recent play. */
  undoBookPlay(gameId: string, userId: string): Game {
    const game = this.getGame(gameId);
    if (!game) throw new Error(`Unknown game: ${gameId}`);
    const tx = this.db.transaction(() => {
      const last = this.db.prepare('SELECT id FROM game_events WHERE gameId = ? ORDER BY id DESC LIMIT 1').get(gameId) as { id: number } | undefined;
      if (!last) return;
      this.db.prepare('DELETE FROM game_events WHERE id = ?').run(last.id);
      this.rebuildFromEvents(game, userId);
    });
    tx();
    return this.getGame(gameId)!;
  }

  undoLastPlay(gameId: string, userId: string): Game {
    const game = this.getGame(gameId);
    if (!game) throw new Error(`Unknown game: ${gameId}`);
    const last = this.db
      .prepare(
        `SELECT id, side, result FROM game_plate_appearances WHERE gameId = ? ORDER BY id DESC LIMIT 1`,
      )
      .get(gameId) as { id: number; side: string; result: string } | undefined;
    if (!last) return game;
    const result = normalizePlayResult(last.result) ?? last.result;
    const side: ScoreSide = last.side === 'home' ? 'home' : 'away';
    const now = new Date().toISOString();
    const tx = this.db.transaction(() => {
      this.ensureGameLog(gameId);
      this.db.prepare('DELETE FROM game_plate_appearances WHERE id = ?').run(last.id);
      const log = this.getGameLog(gameId)!;
      const awayLen = this.lineupLength(gameId, game.awayTeamId);
      const homeLen = this.lineupLength(gameId, game.homeTeamId);
      if (isOutResult(result)) {
        const next = this.stepOutsAndBatters(log, awayLen, homeLen, -1);
        const awayLine = lineForDisplay(log.awayLine, next.inning, log.homeLine);
        const homeLine = lineForDisplay(log.homeLine, next.inning, awayLine);
        this.db
          .prepare(
            `UPDATE game_logs SET currentOuts = ?, currentInning = ?, currentHalf = ?,
             awayBatterIndex = ?, homeBatterIndex = ?,
             awayLine = ?, homeLine = ?, updatedAt = ?, updatedByUserId = ? WHERE gameId = ?`,
          )
          .run(
            next.outs,
            next.inning,
            next.half,
            next.awayBatterIndex,
            next.homeBatterIndex,
            JSON.stringify(awayLine),
            JSON.stringify(homeLine),
            now,
            userId,
            gameId,
          );
      } else if (isHitResult(result) || result === 'walk') {
        const length = side === 'home' ? homeLen : awayLen;
        const indexCol = side === 'home' ? 'homeBatterIndex' : 'awayBatterIndex';
        const nextIndex = stepBatterIndex(log[indexCol], length, -1);
        if (result === 'walk') {
          const walksCol = side === 'home' ? 'homeWalks' : 'awayWalks';
          const nextWalks = clampStat(Number(log[walksCol]) - 1);
          this.db
            .prepare(`UPDATE game_logs SET ${walksCol} = ?, ${indexCol} = ? WHERE gameId = ?`)
            .run(nextWalks, nextIndex, gameId);
        } else {
          this.db.prepare(`UPDATE game_logs SET ${indexCol} = ? WHERE gameId = ?`).run(nextIndex, gameId);
        }
        this.db
          .prepare('UPDATE game_logs SET updatedAt = ?, updatedByUserId = ? WHERE gameId = ?')
          .run(now, userId, gameId);
      }
      this.syncHitsFromPlays(gameId);
    });
    tx();
    return this.getGame(gameId)!;
  }

  private ensureGameLogColumns(): void {
    const cols = new Set(
      (this.db.prepare('PRAGMA table_info(game_logs)').all() as Array<{ name: string }>).map((c) => c.name),
    );
    const extras: Array<[string, string]> = [
      ['awayLine', "TEXT NOT NULL DEFAULT '[0,0,0,0,0,0,0]'"],
      ['homeLine', "TEXT NOT NULL DEFAULT '[0,0,0,0,0,0,0]'"],
      ['currentInning', 'INTEGER NOT NULL DEFAULT 1'],
      ['currentHalf', "TEXT NOT NULL DEFAULT 'top'"],
      ['awayBatterIndex', 'INTEGER NOT NULL DEFAULT 0'],
      ['homeBatterIndex', 'INTEGER NOT NULL DEFAULT 0'],
      ['homeBeers', 'INTEGER NOT NULL DEFAULT 0'],
      ['awayBeers', 'INTEGER NOT NULL DEFAULT 0'],
      ['finalizedAt', 'TEXT'],
    ];
    for (const [name, spec] of extras) {
      if (!cols.has(name)) {
        this.db.exec(`ALTER TABLE game_logs ADD COLUMN ${name} ${spec}`);
      }
    }
  }

  private ensureGameLog(gameId: string): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO game_logs (
          gameId, homeHits, awayHits, homeWalks, awayWalks, homeOuts, awayOuts,
          currentOuts, awayLine, homeLine, currentInning, currentHalf,
          liveStartedAt, updatedAt, updatedByUserId
        ) VALUES (?, 0, 0, 0, 0, 0, 0, 0, ?, ?, 1, 'top', NULL, ?, NULL)`,
      )
      .run(gameId, JSON.stringify(emptyLine()), JSON.stringify(emptyLine()), new Date().toISOString());
  }

  getStandings(): StandingRow[] {
    const rows = new Map<string, StandingRow>();
    for (const team of this.db.prepare('SELECT id, name FROM teams').all() as Array<{ id: string; name: string }>) {
      rows.set(team.id, {
        teamId: team.id,
        teamName: team.name,
        wins: 0,
        losses: 0,
        ties: 0,
        runsFor: 0,
        runsAgainst: 0,
        gamesPlayed: 0,
      });
    }

    const games = this.db
      .prepare(
        'SELECT homeTeamId, awayTeamId, homeScore, awayScore, played FROM games',
      )
      .all() as Array<{
      homeTeamId: string;
      awayTeamId: string;
      homeScore: number | null;
      awayScore: number | null;
      played: number;
    }>;

    for (const game of games) {
      if (Number(game.played) !== 1 || game.homeScore === null || game.awayScore === null) continue;
      const home = rows.get(game.homeTeamId);
      const away = rows.get(game.awayTeamId);
      if (!home || !away) continue;

      home.gamesPlayed += 1;
      away.gamesPlayed += 1;
      home.runsFor += game.homeScore;
      home.runsAgainst += game.awayScore;
      away.runsFor += game.awayScore;
      away.runsAgainst += game.homeScore;

      if (game.homeScore > game.awayScore) {
        home.wins += 1;
        away.losses += 1;
      } else if (game.homeScore < game.awayScore) {
        away.wins += 1;
        home.losses += 1;
      } else {
        home.ties += 1;
        away.ties += 1;
      }
    }

    return [...rows.values()].sort((a, b) => {
      if (b.wins !== a.wins) return b.wins - a.wins;
      const aDiff = a.runsFor - a.runsAgainst;
      const bDiff = a.runsFor - a.runsAgainst;
      if (bDiff !== aDiff) return bDiff - aDiff;
      return a.teamName.localeCompare(b.teamName);
    });
  }

  createTeam(name: string): Team {
    const trimmed = requiredText(name, 'Team name', MAX_TEAM_NAME_CHARS);
    const id =
      trimmed
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || `team${Date.now()}`;
    const existing = this.db.prepare('SELECT id FROM teams WHERE id = ?').get(id);
    if (existing) {
      throw new Error('A team with a similar name already exists');
    }
    const limit = this.getTeamLimit();
    if (limit !== null && this.countTeams() >= limit) {
      throw new Error(`Your league is set to ${limit} teams. Raise the number of teams to add another.`);
    }
    const team: Team = { id, name: trimmed };
    this.db.prepare('INSERT INTO teams (id, name, photoUrl) VALUES (?, ?, NULL)').run(id, trimmed);
    return team;
  }

  /** Update a team's display name. The id stays stable so player/game refs remain valid. */
  renameTeam(teamId: string, name: string): Team {
    const trimmed = requiredText(name, 'Team name', MAX_TEAM_NAME_CHARS);
    const team = this.getTeam(teamId);
    if (!team) throw new Error(`Unknown team: ${teamId}`);
    this.db.prepare('UPDATE teams SET name = ? WHERE id = ?').run(trimmed, teamId);
    team.name = trimmed;
    return team;
  }

  /** Set or clear a team's photo (data:image URL, max 800000 chars). */
  setTeamPhoto(teamId: string, photoUrl: string | null): Team {
    const team = this.getTeam(teamId);
    if (!team) throw new Error(`Unknown team: ${teamId}`);
    const normalized = normalizePhotoUrl(photoUrl);
    this.db.prepare('UPDATE teams SET photoUrl = ? WHERE id = ?').run(normalized, teamId);
    if (normalized) team.photoUrl = normalized;
    else delete team.photoUrl;
    return team;
  }

  removePlayer(playerId: string): void {
    const result = this.db.prepare('DELETE FROM players WHERE id = ?').run(playerId);
    if (result.changes === 0) {
      throw new Error(`Unknown player: ${playerId}`);
    }
  }

  /**
   * One-step manager sign-up for a commissioner: creates the team and gives the
   * manager their spot. If the email already has an account (player or manager)
   * they are promoted now; otherwise the spot is held and claimed when someone
   * signs up with that email.
   */
  addTeamWithManager(input: {
    teamName: string;
    managerName: string;
    managerEmail: string;
    onRoster?: boolean;
  }): { team: Team; status: 'promoted' | 'invited'; email: string } {
    const email = (input.managerEmail ?? '').trim().toLowerCase();
    const managerName = (input.managerName ?? '').trim();
    if (!managerName) throw new Error('Manager name is required');
    if (managerName.length > 80) throw new Error('Manager name must be 80 characters or fewer');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('A valid manager email is required');
    const existing = this.getUserByEmail(email);
    if (existing && existing.role !== 'player' && existing.role !== 'manager') {
      throw new Error('That email belongs to the league administrator');
    }
    const plays = input.onRoster !== false;
    let result: { team: Team; status: 'promoted' | 'invited'; email: string } | undefined;
    const tx = this.db.transaction(() => {
      const team = this.createTeam(input.teamName);
      if (existing) {
        this.setUserRole(existing.id, 'manager', team.id, plays);
        this.db.prepare('DELETE FROM manager_invites WHERE email = ?').run(email);
        result = { team, status: 'promoted', email };
      } else {
        this.db
          .prepare(
            `INSERT INTO manager_invites (email, name, teamId, onRoster, createdAt) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(email) DO UPDATE SET name = excluded.name, teamId = excluded.teamId,
               onRoster = excluded.onRoster, createdAt = excluded.createdAt`,
          )
          .run(email, managerName, team.id, plays ? 1 : 0, new Date().toISOString());
        result = { team, status: 'invited', email };
      }
    });
    tx();
    return result as { team: Team; status: 'promoted' | 'invited'; email: string };
  }

  /** How many finished games are on the schedule (a new schedule would erase them). */
  countAllPlayedGames(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM games WHERE played = 1').get() as { n: number };
    return row.n;
  }

  /** How many finished games involve this team (they count toward standings). */
  countPlayedGames(teamId: string): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS n FROM games WHERE played = 1 AND (homeTeamId = ? OR awayTeamId = ?)')
      .get(teamId, teamId) as { n: number };
    return row.n;
  }

  /**
   * Remove a team, its roster, its games (and their scoring data), chat,
   * requests and reserved manager spots. Accounts are kept: managers become
   * players and everyone on the team becomes a free agent.
   */
  deleteTeam(teamId: string): void {
    if (!this.getTeam(teamId)) throw new Error(`Unknown team: ${teamId}`);
    const tx = this.db.transaction(() => {
      const gameIds = (
        this.db.prepare('SELECT id FROM games WHERE homeTeamId = ? OR awayTeamId = ?').all(teamId, teamId) as Array<{
          id: string;
        }>
      ).map((g) => g.id);
      for (const id of gameIds) this.removeGameRows(id);
      this.db
        .prepare("UPDATE users SET role = 'player', teamId = NULL, onRoster = 1 WHERE role = 'manager' AND teamId = ?")
        .run(teamId);
      this.db.prepare("UPDATE users SET teamId = NULL WHERE role = 'player' AND teamId = ?").run(teamId);
      this.db.prepare('DELETE FROM players WHERE teamId = ?').run(teamId);
      this.db.prepare('DELETE FROM messages WHERE teamId = ?').run(teamId);
      this.db.prepare('DELETE FROM join_requests WHERE teamId = ?').run(teamId);
      this.db.prepare('DELETE FROM fa_invites WHERE teamId = ?').run(teamId);
      this.db.prepare('DELETE FROM pending_managers WHERE teamId = ?').run(teamId);
      this.db.prepare('DELETE FROM manager_invites WHERE teamId = ?').run(teamId);
      this.db.prepare("DELETE FROM notices WHERE scope = 'team' AND teamId = ?").run(teamId);
      this.db.prepare('DELETE FROM teams WHERE id = ?').run(teamId);
    });
    tx();
  }

  private removeGameRows(gameId: string): void {
    this.db.prepare('DELETE FROM game_plate_appearances WHERE gameId = ?').run(gameId);
    this.db.prepare('DELETE FROM game_events WHERE gameId = ?').run(gameId);
    this.db.prepare('DELETE FROM game_scorers WHERE gameId = ?').run(gameId);
    this.db.prepare('DELETE FROM game_audit WHERE gameId = ?').run(gameId);
    this.db.prepare('DELETE FROM game_logs WHERE gameId = ?').run(gameId);
    this.db.prepare('DELETE FROM game_lineups WHERE gameId = ?').run(gameId);
    this.db.prepare('DELETE FROM fa_invites WHERE gameId = ?').run(gameId);
    this.db.prepare('DELETE FROM games WHERE id = ?').run(gameId);
  }

  private validateGameFields(input: {
    date?: unknown;
    time?: unknown;
    field?: unknown;
    location?: unknown;
    week?: unknown;
  }): { date?: string; time?: string; field?: string; location?: string; week?: number } {
    const out: { date?: string; time?: string; field?: string; location?: string; week?: number } = {};
    if (input.date !== undefined) {
      const date = String(input.date);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
        throw new Error('Date must be a real YYYY-MM-DD date');
      }
      out.date = date;
    }
    for (const key of ['time', 'field', 'location'] as const) {
      if (input[key] === undefined) continue;
      const value = String(input[key]).trim();
      if (!value) throw new Error(`${key[0].toUpperCase()}${key.slice(1)} is required`);
      if (value.length > 60) throw new Error(`${key[0].toUpperCase()}${key.slice(1)} must be 60 characters or fewer`);
      out[key] = value;
    }
    if (input.week !== undefined) {
      const week = Number(input.week);
      if (!Number.isInteger(week) || week < 1 || week > 60) throw new Error('Week must be a whole number from 1 to 60');
      out.week = week;
    }
    return out;
  }

  /** Add one game by hand. */
  addGame(input: {
    date: string;
    time: string;
    field: string;
    location?: string;
    week?: number;
    homeTeamId: string;
    awayTeamId: string;
  }): Game {
    if (!this.getTeam(input.homeTeamId) || !this.getTeam(input.awayTeamId)) throw new Error('Pick two teams');
    if (input.homeTeamId === input.awayTeamId) throw new Error('A team cannot play itself');
    const f = this.validateGameFields({
      date: input.date,
      time: input.time,
      field: input.field,
      location: input.location ?? this.defaultLocation(),
      week: input.week,
    });
    if (!f.date || !f.time || !f.field) throw new Error('Date, time and field are required');
    let week = f.week;
    if (week === undefined) {
      const row = this.db.prepare('SELECT MAX(week) AS w FROM games').get() as { w: number | null };
      week = row.w ?? 1;
    }
    const game: Game = {
      id: `g${Date.now()}${Math.floor(Math.random() * 1000)}`,
      date: f.date,
      homeTeamId: input.homeTeamId,
      awayTeamId: input.awayTeamId,
      homeScore: null,
      awayScore: null,
      played: false,
      field: f.field,
      time: f.time,
      location: f.location ?? this.defaultLocation(),
      week,
    };
    this.db
      .prepare(
        `INSERT INTO games (id, date, homeTeamId, awayTeamId, homeScore, awayScore, played, field, time, location, week)
         VALUES (@id, @date, @homeTeamId, @awayTeamId, NULL, NULL, 0, @field, @time, @location, @week)`,
      )
      .run(game);
    return game;
  }

  /** Change a game's date, time, field, location or week, and (before it is played) its teams. */
  updateGame(
    gameId: string,
    input: {
      date?: string;
      time?: string;
      field?: string;
      location?: string;
      week?: number;
      homeTeamId?: string;
      awayTeamId?: string;
    },
  ): Game {
    const game = this.getGame(gameId);
    if (!game) throw new Error(`Unknown game: ${gameId}`);
    const f = this.validateGameFields(input);
    const home = input.homeTeamId ?? game.homeTeamId;
    const away = input.awayTeamId ?? game.awayTeamId;
    if (home !== game.homeTeamId || away !== game.awayTeamId) {
      if (game.played) throw new Error('A game that has been played cannot change teams');
      if (!this.getTeam(home) || !this.getTeam(away)) throw new Error('Pick two teams');
      if (home === away) throw new Error('A team cannot play itself');
    }
    const next = { ...game, ...f, homeTeamId: home, awayTeamId: away };
    this.db
      .prepare(
        `UPDATE games SET date = @date, time = @time, field = @field, location = @location, week = @week,
           homeTeamId = @homeTeamId, awayTeamId = @awayTeamId WHERE id = @id`,
      )
      .run(next);
    return next;
  }

  /** Delete one game and everything logged for it. */
  deleteGame(gameId: string): void {
    if (!this.getGame(gameId)) throw new Error(`Unknown game: ${gameId}`);
    const tx = this.db.transaction(() => this.removeGameRows(gameId));
    tx();
  }

  // ---- Notices (league-wide from the commissioner, team-wide from managers) --

  addNotice(input: {
    scope: 'league' | 'team';
    teamId?: string | null;
    authorId: string;
    authorName: string;
    text: string;
  }): Notice {
    const text = (input.text ?? '').trim();
    if (!text) throw new Error('Write a message to send');
    if (text.length > NOTICE_MAX_LENGTH) throw new Error(`Messages can be up to ${NOTICE_MAX_LENGTH} characters`);
    if (input.scope === 'team' && (!input.teamId || !this.getTeam(input.teamId))) throw new Error('Unknown team');
    const notice: Notice = {
      id: `n${Date.now()}${Math.floor(Math.random() * 1000)}`,
      scope: input.scope,
      teamId: input.scope === 'team' ? (input.teamId as string) : null,
      authorId: input.authorId,
      authorName: input.authorName,
      text,
      createdAt: new Date().toISOString(),
    };
    this.db
      .prepare(
        `INSERT INTO notices (id, scope, teamId, authorId, authorName, text, createdAt)
         VALUES (@id, @scope, @teamId, @authorId, @authorName, @text, @createdAt)`,
      )
      .run(notice);
    return notice;
  }

  /** Notices sent in the last 24 hours by one person (a simple spam cap). */
  countRecentNotices(authorId: string, now = Date.now()): number {
    const since = new Date(now - 24 * 60 * 60 * 1000).toISOString();
    const row = this.db
      .prepare('SELECT COUNT(*) AS n FROM notices WHERE authorId = ? AND createdAt >= ?')
      .get(authorId, since) as { n: number };
    return row.n;
  }

  /** League-wide notices plus this team's notices, newest first. */
  listNoticesFor(teamId: string | null, limit = 30): Notice[] {
    return this.db
      .prepare(
        `SELECT id, scope, teamId, authorId, authorName, text, createdAt FROM notices
         WHERE scope = 'league' OR (scope = 'team' AND teamId = ? AND ? IS NOT NULL)
         ORDER BY createdAt DESC, rowid DESC LIMIT ?`,
      )
      .all(teamId, teamId, limit) as Notice[];
  }

  getNotice(id: string): Notice | undefined {
    return this.db
      .prepare('SELECT id, scope, teamId, authorId, authorName, text, createdAt FROM notices WHERE id = ?')
      .get(id) as Notice | undefined;
  }

  deleteNotice(id: string): void {
    this.db.prepare('DELETE FROM notices WHERE id = ?').run(id);
  }

  // ---- Phone and browser alerts (web push) ------------------------------------

  /** Saves a device for alerts. One device belongs to one person; each person keeps their newest few. */
  addPushSubscription(userId: string, sub: { endpoint: string; p256dh: string; auth: string }, maxPerUser = 5): void {
    this.db
      .prepare(
        `INSERT INTO push_subscriptions (endpoint, userId, p256dh, auth, createdAt)
         VALUES (@endpoint, @userId, @p256dh, @auth, @createdAt)
         ON CONFLICT(endpoint) DO UPDATE SET userId = excluded.userId, p256dh = excluded.p256dh, auth = excluded.auth`,
      )
      .run({ ...sub, userId, createdAt: new Date().toISOString() });
    this.db
      .prepare(
        `DELETE FROM push_subscriptions WHERE userId = ? AND endpoint NOT IN (
           SELECT endpoint FROM push_subscriptions WHERE userId = ? ORDER BY createdAt DESC, rowid DESC LIMIT ?)`,
      )
      .run(userId, userId, maxPerUser);
  }

  /** Forgets one device, but only if it belongs to this person. */
  removePushSubscription(userId: string, endpoint: string): boolean {
    return this.db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND userId = ?').run(endpoint, userId).changes > 0;
  }

  /** Used when a device reports it is gone. */
  forgetPushEndpoint(endpoint: string): void {
    this.db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint);
  }

  hasPushSubscription(userId: string, endpoint: string): boolean {
    return Boolean(this.db.prepare('SELECT 1 FROM push_subscriptions WHERE endpoint = ? AND userId = ?').get(endpoint, userId));
  }

  countPushSubscriptions(userId: string): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions WHERE userId = ?').get(userId) as { n: number }).n;
  }

  listPushSubscriptionsFor(userIds: string[]): { userId: string; endpoint: string; p256dh: string; auth: string }[] {
    if (userIds.length === 0) return [];
    const marks = userIds.map(() => '?').join(',');
    return this.db
      .prepare(`SELECT userId, endpoint, p256dh, auth FROM push_subscriptions WHERE userId IN (${marks})`)
      .all(...userIds) as { userId: string; endpoint: string; p256dh: string; auth: string }[];
  }

  /** True when the person turned off alerts. Notices still show on their home screen. */
  isNoticeMuted(userId: string): boolean {
    const row = this.db.prepare('SELECT muted FROM notice_prefs WHERE userId = ?').get(userId) as
      | { muted: number }
      | undefined;
    return row?.muted === 1;
  }

  setNoticeMuted(userId: string, muted: boolean): void {
    this.db
      .prepare(
        'INSERT INTO notice_prefs (userId, muted) VALUES (?, ?) ON CONFLICT(userId) DO UPDATE SET muted = excluded.muted',
      )
      .run(userId, muted ? 1 : 0);
  }

  getPlayer(playerId: string): Player | undefined {
    const row = this.db
      .prepare('SELECT id, teamId, name, number, position FROM players WHERE id = ?')
      .get(playerId) as PlayerRow | undefined;
    return row ? playerFromRow(row) : undefined;
  }

  getGame(gameId: string): Game | undefined {
    const row = this.db
      .prepare(
        'SELECT id, date, homeTeamId, awayTeamId, homeScore, awayScore, played, field, time, location, week FROM games WHERE id = ?',
      )
      .get(gameId) as GameRow | undefined;
    return row ? gameFromRow(row) : undefined;
  }

  // ---- Users & auth ------------------------------------------------------

  listUsers(): PublicUser[] {
    const rows = this.db.prepare('SELECT * FROM users').all() as UserRow[];
    return rows
      .map(userFromRow)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(toPublicUser);
  }

  getUserById(id: string): User | undefined {
    const row = this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined;
    return row ? userFromRow(row) : undefined;
  }

  getUserByEmail(email: string): User | undefined {
    const normalized = email.trim().toLowerCase();
    const row = this.db.prepare('SELECT * FROM users WHERE email = ?').get(normalized) as UserRow | undefined;
    return row ? userFromRow(row) : undefined;
  }

  /** Email, name and password hash of every account (used to link accounts across leagues). */
  listCredentials(): { email: string; name: string; passwordHash: string }[] {
    return this.db.prepare('SELECT email, name, passwordHash FROM users').all() as {
      email: string;
      name: string;
      passwordHash: string;
    }[];
  }

  /** The stored password hash for an email, if the account exists. */
  getPasswordHash(email: string): string | undefined {
    return this.getUserByEmail(email)?.passwordHash;
  }

  /** Make this league's copy of a password match the shared login. Returns false if there is no such account. */
  setPasswordHashByEmail(email: string, passwordHash: string): boolean {
    const user = this.getUserByEmail(email);
    if (!user) return false;
    if (user.passwordHash === passwordHash) return true;
    user.passwordHash = passwordHash;
    this.updateUserRow(user);
    return true;
  }

  /**
   * `passwordHash` is for adding someone who already has a shared login: their
   * existing hash is kept and `password` is not needed.
   */
  registerUser(input: {
    email: string;
    name: string;
    password?: string;
    passwordHash?: string;
    role?: Role;
    teamId?: string | null;
  }): PublicUser {
    const email = (typeof input.email === 'string' ? input.email : '').trim().toLowerCase();
    if (email.length > MAX_EMAIL_CHARS || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      throw new Error('A valid email is required');
    }
    const name = requiredText(input.name, 'Name', MAX_NAME_CHARS);
    if (!input.passwordHash && (typeof input.password !== 'string' || input.password.length < 8)) {
      throw new Error('Password must be at least 8 characters');
    }
    if (typeof input.password === 'string' && input.password.length > MAX_PASSWORD_CHARS) {
      throw new Error(`Password must be ${MAX_PASSWORD_CHARS} characters or fewer`);
    }
    if (this.getUserByEmail(email)) throw new Error('An account with that email already exists');

    const user: User = {
      id: `u${Date.now()}${Math.floor(Math.random() * 1000)}`,
      email,
      name,
      role: input.role ?? 'player',
      teamId: input.role === 'manager' ? input.teamId ?? null : null,
      onRoster: true,
      passwordHash: input.passwordHash ?? hashPassword(input.password as string),
      createdAt: new Date().toISOString(),
      sharePhone: false,
      waiverStatus: 'none',
    };

    const pending = this.db
      .prepare('SELECT teamId, onRoster FROM manager_invites WHERE email = ?')
      .get(email) as { teamId: string; onRoster: number } | undefined;
    this.db.prepare('DELETE FROM pending_managers WHERE email = ?').run(email);
    this.db.prepare('DELETE FROM manager_invites WHERE email = ?').run(email);

    this.insertUserRow(user);
    // A commissioner reserved this email for a team's manager spot: claim it.
    if (pending && !input.role && this.getTeam(pending.teamId)) {
      try {
        return this.setUserRole(user.id, 'manager', pending.teamId, pending.onRoster !== 0);
      } catch {
        // Team already has its managers; the person stays a regular player.
      }
    }
    return toPublicUser(user);
  }

  authenticate(email: string, password: string): PublicUser | null {
    const user = this.getUserByEmail(email ?? '');
    if (!user) return null;
    if (!verifyPassword(password ?? '', user.passwordHash)) return null;
    return toPublicUser(user);
  }

  /**
   * Assign a role. Managers can only be promoted from an existing player
   * account (or reassigned if they are already a manager). They are pinned
   * to a team and, by default, play for that same team. Pass `onRoster: false`
   * for manager-only (off the roster).
   */
  setUserRole(userId: string, role: Role, teamId: string | null = null, onRoster?: boolean): PublicUser {
    const user = this.getUserById(userId);
    if (!user) throw new Error('Unknown user');
    if (role === 'admin') {
      if (user.role === 'admin') return toPublicUser(user);
      throw new Error('Admin access cannot be granted');
    }
    if (role === 'manager') {
      if (user.role !== 'player' && user.role !== 'manager') {
        throw new Error('Managers can only be promoted from a player account');
      }
      if (!teamId || !this.getTeam(teamId)) throw new Error('A valid team is required for managers');
      const alreadyHere = user.role === 'manager' && user.teamId === teamId;
      if (!alreadyHere && this.getTeamManagers(teamId).length >= MANAGERS_PER_TEAM) {
        throw new Error(`This team already has ${MANAGERS_PER_TEAM} managers`);
      }
      user.teamId = teamId;
      user.onRoster = onRoster === undefined ? (user.role === 'manager' ? user.onRoster !== false : true) : onRoster;
    } else {
      user.teamId = null;
      user.onRoster = true;
    }
    user.role = role;
    this.updateUserRow(user);
    return toPublicUser(user);
  }

  toPublicUser(user: User): PublicUser {
    return toPublicUser(user);
  }

  /**
   * Set a player account's team association. Only player-role users can be
   * attached to (or detached from) a team this way.
   */
  setUserTeam(userId: string, teamId: string | null): PublicUser {
    const user = this.getUserById(userId);
    if (!user) throw new Error('Unknown user');
    if (user.role === 'manager') {
      throw new Error('Managers play for the team they manage');
    }
    if (user.role !== 'player') {
      throw new Error('Only player accounts can join a team');
    }
    if (teamId !== null) {
      if (typeof teamId !== 'string' || !teamId) throw new Error('Unknown team');
      if (!this.getTeam(teamId)) throw new Error(`Unknown team: ${teamId}`);
    }
    user.teamId = teamId;
    this.updateUserRow(user);
    return toPublicUser(user);
  }

  /**
   * Upcoming/in-progress week: smallest scheduled week whose game date is >=
   * the Pacific league date. Weeks flip Thursday at 12:01 AM Pacific so
   * Wednesday night games stay up until then. After the season ends, returns
   * the last week. No games → null.
   */
  getCurrentWeek(now: Date = new Date()): CurrentWeek | null {
    const rows = this.db
      .prepare('SELECT week, MIN(date) AS date FROM games GROUP BY week ORDER BY week ASC')
      .all() as Array<{ week: number; date: string }>;
    if (rows.length === 0) return null;
    const today = leagueDateKey(now);
    const upcoming = rows.find((row) => row.date >= today);
    if (upcoming) return { week: upcoming.week, date: upcoming.date };
    const last = rows[rows.length - 1];
    return { week: last.week, date: last.date };
  }

  getCheckInsForWeek(week: number): Map<string, CheckInStatus> {
    const rows = this.db
      .prepare('SELECT userId, week, status FROM check_ins WHERE week = ?')
      .all(week) as CheckInRow[];
    const map = new Map<string, CheckInStatus>();
    for (const row of rows) {
      if (row.status === 'in' || row.status === 'out') {
        map.set(row.userId, row.status);
      }
    }
    return map;
  }

  getUserCheckIns(userId: string): Map<number, CheckInStatus> {
    const rows = this.db
      .prepare('SELECT week, status FROM check_ins WHERE userId = ?')
      .all(userId) as CheckInRow[];
    const map = new Map<number, CheckInStatus>();
    for (const row of rows) {
      if (row.status === 'in' || row.status === 'out') {
        map.set(row.week, row.status);
      }
    }
    return map;
  }

  /**
   * Account members of a team for attendance: player-role users with
   * `teamId === team` plus playing managers. Manager-only accounts are
   * excluded. Manual placeholder roster rows have no account and are excluded
   * (same set as `getTeamMembers`).
   */
  getTeamAttendance(teamId: string, week: number): TeamAttendance {
    const members = this.accountMemberIdsByTeam().get(teamId) ?? [];
    return tallyAttendance(members, this.getCheckInsForWeek(week));
  }

  /**
   * Attendance for both sides of every game, keyed by `${teamId}:${week}`.
   * Loads account members and check-ins once so schedule payloads stay O(1)
   * extra queries regardless of weeks/teams.
   */
  getAttendanceForGames(
    games: Array<{ homeTeamId: string; awayTeamId: string; week: number }>,
  ): Map<string, TeamAttendance> {
    const membersByTeam = this.accountMemberIdsByTeam();
    const checkInsByWeek = this.checkInsByWeek();
    const out = new Map<string, TeamAttendance>();
    for (const game of games) {
      for (const teamId of [game.homeTeamId, game.awayTeamId]) {
        const key = `${teamId}:${game.week}`;
        if (out.has(key)) continue;
        const members = membersByTeam.get(teamId) ?? [];
        const checkIns = checkInsByWeek.get(game.week) ?? new Map<string, CheckInStatus>();
        out.set(key, members.length === 0 ? { ...EMPTY_ATTENDANCE } : tallyAttendance(members, checkIns));
      }
    }
    return out;
  }

  /** Account members who play for a team (names only), for attendance reminders. */
  getPlayingMemberNames(teamId: string): { id: string; name: string }[] {
    const ids = new Set(this.accountMemberIdsByTeam().get(teamId) ?? []);
    return (this.db.prepare('SELECT * FROM users').all() as UserRow[])
      .map(userFromRow)
      .filter((u) => ids.has(u.id))
      .map((u) => ({ id: u.id, name: u.name }));
  }

  hasCheckInReminder(userId: string, week: number): boolean {
    return Boolean(this.db.prepare('SELECT 1 FROM checkin_reminders WHERE userId = ? AND week = ?').get(userId, week));
  }

  markCheckInReminder(userId: string, week: number): void {
    this.db
      .prepare('INSERT OR IGNORE INTO checkin_reminders (userId, week, sentAt) VALUES (?, ?, ?)')
      .run(userId, week, new Date().toISOString());
  }

  /** Playing player + manager account ids grouped by teamId. */
  private accountMemberIdsByTeam(): Map<string, string[]> {
    const rows = this.db.prepare('SELECT * FROM users').all() as UserRow[];
    const byTeam = new Map<string, string[]>();
    for (const user of rows.map(userFromRow)) {
      if (!userOnRoster(user) || !user.teamId) continue;
      const list = byTeam.get(user.teamId) ?? [];
      list.push(user.id);
      byTeam.set(user.teamId, list);
    }
    return byTeam;
  }

  private checkInsByWeek(): Map<number, Map<string, CheckInStatus>> {
    const rows = this.db.prepare('SELECT userId, week, status FROM check_ins').all() as CheckInRow[];
    const byWeek = new Map<number, Map<string, CheckInStatus>>();
    for (const row of rows) {
      if (row.status !== 'in' && row.status !== 'out') continue;
      let weekMap = byWeek.get(row.week);
      if (!weekMap) {
        weekMap = new Map();
        byWeek.set(row.week, weekMap);
      }
      weekMap.set(row.userId, row.status);
    }
    return byWeek;
  }

  /**
   * Set (or clear) a user's check-in for a scheduled week. The user must exist
   * and already be on a team; `week` must appear on the schedule.
   */
  setCheckIn(userId: string, week: number, status: CheckInStatus | null): CheckInStatus | null {
    const user = this.getUserById(userId);
    if (!user) throw new Error('Unknown user');
    if (!user.teamId) throw new Error('You must be on a team to check in');
    if (!userOnRoster(user)) throw new Error('Manager-only accounts are not on the roster');
    if (!Number.isInteger(week)) throw new Error('week is not a scheduled week');
    const scheduled = this.db.prepare('SELECT 1 AS ok FROM games WHERE week = ? LIMIT 1').get(week) as
      | { ok: number }
      | undefined;
    if (!scheduled) throw new Error('week is not a scheduled week');
    if (status !== 'in' && status !== 'out' && status !== null) {
      throw new Error("status must be 'in', 'out', or null");
    }

    if (status === null) {
      this.db.prepare('DELETE FROM check_ins WHERE userId = ? AND week = ?').run(userId, week);
      return null;
    }

    this.db
      .prepare(
        `INSERT INTO check_ins (userId, week, status) VALUES (?, ?, ?)
         ON CONFLICT(userId, week) DO UPDATE SET status = excluded.status`,
      )
      .run(userId, week, status);
    return status;
  }

  /**
   * Playing accounts on this team, public-safe (no email). Playing managers
   * sort first; manager-only accounts are omitted (they still appear as
   * `getTeamManager`). Then by number, then name.
   * `checkIn` is the member's RSVP for the current week (null = no response).
   */
  getTeamMembers(teamId: string): TeamMember[] {
    const current = this.getCurrentWeek();
    const checkIns = current ? this.getCheckInsForWeek(current.week) : new Map<string, CheckInStatus>();
    const rows = this.db.prepare('SELECT * FROM users').all() as UserRow[];
    return rows
      .map(userFromRow)
      .filter((u) => userOnRoster(u) && u.teamId === teamId)
      .map(
        (u): TeamMember => ({
          id: u.id,
          name: u.name,
          number: u.number ?? null,
          position: u.position,
          photoUrl: u.photoUrl,
          isManager: u.role === 'manager',
          checkIn: checkIns.get(u.id) ?? null,
          skillLevel: u.skillLevel ?? null,
          waiverStatus: u.waiverStatus,
        }),
      )
      .sort((a, b) => {
        if (a.isManager !== b.isManager) return a.isManager ? -1 : 1;
        const aHas = a.number != null;
        const bHas = b.number != null;
        if (aHas && bHas && a.number !== b.number) return a.number! - b.number!;
        if (aHas && !bHas) return -1;
        if (!aHas && bHas) return 1;
        return a.name.localeCompare(b.name);
      });
  }

  /** All player-role accounts as a picker list (no email). */
  listPlayerAccounts(): PlayerAccount[] {
    const rows = this.db.prepare('SELECT * FROM users').all() as UserRow[];
    return rows
      .map(userFromRow)
      .filter((u) => u.role === 'player')
      .map((u) => ({ id: u.id, name: u.name, teamId: u.teamId }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Manager-role users assigned to this team. Name only — never email. */
  getTeamManagers(teamId: string): TeamManagerSummary[] {
    const rows = this.db.prepare('SELECT * FROM users ORDER BY rowid').all() as UserRow[];
    return rows
      .map(userFromRow)
      .filter((u) => u.role === 'manager' && u.teamId === teamId)
      .map((u) => ({ name: u.name, onRoster: u.onRoster !== false }));
  }

  /** First manager on this team, or null. Name only — never email. */
  getTeamManager(teamId: string): TeamManagerSummary | null {
    return this.getTeamManagers(teamId)[0] ?? null;
  }

  /**
   * Promote existing player accounts (or reassign current managers) to
   * `teamId`. Unknown emails and non-player accounts are skipped — managers
   * are never created at signup.
   */
  authorizeManagers(
    emails: string[],
    teamId: string,
    onRoster = true,
  ): { promoted: string[]; skipped: string[] } {
    if (!this.getTeam(teamId)) throw new Error(`Unknown team: ${teamId}`);
    const plays = onRoster !== false;
    const promoted: string[] = [];
    const skipped: string[] = [];
    const seen = new Set<string>();

    const tx = this.db.transaction(() => {
      for (const raw of emails) {
        const email = (raw ?? '').trim().toLowerCase();
        if (!email) continue;
        if (seen.has(email)) continue;
        seen.add(email);

        const existing = this.getUserByEmail(email);
        if (!existing || (existing.role !== 'player' && existing.role !== 'manager')) {
          skipped.push(email);
          continue;
        }
        const alreadyHere = existing.role === 'manager' && existing.teamId === teamId;
        if (!alreadyHere && this.getTeamManagers(teamId).length >= MANAGERS_PER_TEAM) {
          skipped.push(email);
          continue;
        }
        this.setUserRole(existing.id, 'manager', teamId, plays);
        this.db.prepare('DELETE FROM pending_managers WHERE email = ?').run(email);
        promoted.push(email);
      }
    });
    tx();
    return { promoted, skipped };
  }

  /** Active managers for the admin list. Pending email invites are unused. */
  listManagerAuthorizations(): ManagerAuthorization[] {
    const rows: ManagerAuthorization[] = [];

    const users = (this.db.prepare('SELECT * FROM users').all() as UserRow[]).map(userFromRow);
    for (const user of users) {
      if (user.role !== 'manager' || !user.teamId) continue;
      const team = this.getTeam(user.teamId);
      rows.push({
        email: user.email,
        teamId: user.teamId,
        teamName: team?.name ?? user.teamId,
        status: 'active',
        onRoster: user.onRoster !== false,
      });
    }

    const pending = this.db
      .prepare('SELECT email, name, teamId, onRoster FROM manager_invites')
      .all() as Array<{ email: string; name: string; teamId: string; onRoster: number }>;
    for (const row of pending) {
      const team = this.getTeam(row.teamId);
      if (!team) continue;
      rows.push({
        email: row.email,
        teamId: row.teamId,
        teamName: team.name,
        status: 'pending',
        onRoster: row.onRoster !== 0,
        name: row.name || undefined,
      });
    }

    return rows.sort((a, b) => a.email.localeCompare(b.email));
  }

  /**
   * Drop a pending authorization. If an active manager uses this email, demote
   * them to player while keeping their teamId (they remain on the roster).
   */
  revokeManagerAuthorization(email: string): { ok: true } {
    const normalized = (email ?? '').trim().toLowerCase();
    this.db.prepare('DELETE FROM pending_managers WHERE email = ?').run(normalized);
    this.db.prepare('DELETE FROM manager_invites WHERE email = ?').run(normalized);
    const user = this.getUserByEmail(normalized);
    if (user && user.role === 'manager') {
      user.role = 'player';
      this.updateUserRow(user);
    }
    return { ok: true };
  }

  /**
   * Update the signed-in user's own profile. Name is required; position, jersey
   * number, and photoUrl are optional. photoUrl must be a data:image URL ≤ 800000 chars.
   */
  updateProfile(
    userId: string,
    input: {
      name: string;
      position?: string;
      number?: number | null;
      photoUrl?: string | null;
      onRoster?: boolean;
      skillLevel?: SkillLevel | null;
      phone?: string | null;
      sharePhone?: boolean;
      waiverUrl?: string | null;
    },
  ): PublicUser {
    const user = this.getUserById(userId);
    if (!user) throw new Error('Unknown user');
    const name = requiredText(input.name, 'Name', MAX_NAME_CHARS);
    user.name = name;
    if (input.onRoster !== undefined) {
      if (user.role !== 'manager') throw new Error('Only managers can change roster status');
      user.onRoster = input.onRoster !== false;
    }
    if (input.position !== undefined) {
      const position = (typeof input.position === 'string' ? input.position : '').trim();
      if (position.length > MAX_POSITION_CHARS) {
        throw new Error(`Position must be ${MAX_POSITION_CHARS} characters or fewer`);
      }
      if (position) user.position = position;
      else delete user.position;
    }
    if (input.number !== undefined) {
      user.number = normalizeJerseyNumber(input.number);
    }
    if (input.photoUrl !== undefined) {
      const photo = normalizePhotoUrl(input.photoUrl);
      if (photo) user.photoUrl = photo;
      else delete user.photoUrl;
    }
    if (input.skillLevel !== undefined) {
      user.skillLevel = normalizeSkillLevel(input.skillLevel);
    }
    if (input.phone !== undefined) {
      user.phone = normalizePhone(input.phone);
    }
    if (input.sharePhone !== undefined) {
      user.sharePhone = input.sharePhone === true;
    }
    if (input.waiverUrl !== undefined) {
      const waiver = normalizeWaiverUrl(input.waiverUrl);
      user.waiverUrl = waiver;
      if (waiver) {
        user.waiverStatus = 'pending';
        user.waiverReviewedBy = null;
        user.waiverReviewedAt = null;
      } else {
        user.waiverStatus = 'none';
        user.waiverReviewedBy = null;
        user.waiverReviewedAt = null;
      }
    }
    this.updateUserRow(user);
    return toPublicUser(user);
  }

  getPlayerStats(userId: string): PlayerStats {
    return this.getPlayerStatsMap([userId]).get(userId) ?? emptyBattingLine();
  }

  getPlayerStatsMap(playerIds: string[]): Map<string, PlayerBattingLine> {
    const unique = [...new Set(playerIds.filter(Boolean))];
    const map = new Map<string, PlayerBattingLine>();
    for (const id of unique) map.set(id, emptyBattingLine());
    if (unique.length === 0) return map;
    const placeholders = unique.map(() => '?').join(', ');
    const rows = this.db
      .prepare(
        `SELECT playerId, gameId, result FROM game_plate_appearances WHERE playerId IN (${placeholders})`,
      )
      .all(...unique) as Array<{ playerId: string; gameId: string; result: string }>;
    const byPlayer = new Map<string, Array<{ gameId: string; result: string }>>();
    for (const row of rows) {
      const list = byPlayer.get(row.playerId) ?? [];
      list.push({ gameId: row.gameId, result: row.result });
      byPlayer.set(row.playerId, list);
    }
    for (const [id, list] of byPlayer) {
      map.set(id, tallyBattingLine(list));
    }
    return map;
  }

  getPublicPlayer(userId: string, viewer?: PublicUser | null): PublicPlayerProfile | null {
    const user = this.getUserById(userId);
    if (!user || user.role === 'admin') return null;
    const team = user.teamId ? this.getTeam(user.teamId) : undefined;
    const review = canReviewWaiver(viewer, user);
    const seePhone = canSeePhone(viewer, user);
    return {
      id: user.id,
      name: user.name,
      number: user.number ?? null,
      position: user.position,
      photoUrl: user.photoUrl,
      skillLevel: user.skillLevel ?? null,
      teamId: user.teamId,
      teamName: team?.name ?? null,
      isManager: user.role === 'manager',
      waiverStatus: user.waiverStatus,
      waiverUrl: review || viewer?.id === user.id ? user.waiverUrl ?? null : null,
      canReviewWaiver: review,
      phone: seePhone ? user.phone ?? null : null,
      sharePhone: user.sharePhone === true,
      canSeePhone: seePhone,
      stats: this.getPlayerStats(user.id),
    };
  }

  reviewWaiver(actor: PublicUser, targetId: string, status: 'approved' | 'rejected'): PublicPlayerProfile {
    const target = this.getUserById(targetId);
    if (!target || target.role === 'admin') throw new Error('Unknown player');
    if (!canReviewWaiver(actor, target)) {
      throw new Error('You can only review waivers for your team or free agents');
    }
    if (!target.waiverUrl) throw new Error('This player has not uploaded a waiver');
    target.waiverStatus = status;
    target.waiverReviewedBy = actor.id;
    target.waiverReviewedAt = new Date().toISOString();
    this.updateUserRow(target);
    const profile = this.getPublicPlayer(target.id, actor);
    if (!profile) throw new Error('Unknown player');
    return profile;
  }

  listPendingWaivers(viewer: PublicUser): PublicPlayerProfile[] {
    const rows = this.db.prepare('SELECT * FROM users').all() as UserRow[];
    return rows
      .map(userFromRow)
      .filter((u) => u.role !== 'admin' && u.waiverStatus === 'pending' && canReviewWaiver(viewer, u))
      .map((u) => this.getPublicPlayer(u.id, viewer)!)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  private pendingInviteeIds(teamId: string): Set<string> {
    const rows = this.db
      .prepare("SELECT toUserId FROM fa_invites WHERE teamId = ? AND status = 'pending'")
      .all(teamId) as Array<{ toUserId: string }>;
    return new Set(rows.map((r) => r.toUserId));
  }

  private faInviteFromRow(row: FaInviteRow): FaInvite {
    const from = this.getUserById(row.fromUserId);
    const to = this.getUserById(row.toUserId);
    const team = this.getTeam(row.teamId);
    const game = row.gameId ? this.getGame(row.gameId) : undefined;
    return {
      id: row.id,
      fromUserId: row.fromUserId,
      fromName: from?.name ?? 'Manager',
      teamId: row.teamId,
      teamName: team?.name ?? row.teamId,
      toUserId: row.toUserId,
      toName: to?.name ?? 'Player',
      gameId: row.gameId,
      week: row.week,
      field: game?.field ?? null,
      time: game?.time ?? null,
      status: row.status as FaInviteStatus,
      createdAt: row.createdAt,
    };
  }

  listFaInvites(viewer: PublicUser): FaInvite[] {
    const rows =
      viewer.role === 'admin'
        ? (this.db.prepare('SELECT * FROM fa_invites ORDER BY createdAt DESC').all() as FaInviteRow[])
        : viewer.role === 'manager' && viewer.teamId
          ? (this.db
              .prepare('SELECT * FROM fa_invites WHERE teamId = ? OR toUserId = ? ORDER BY createdAt DESC')
              .all(viewer.teamId, viewer.id) as FaInviteRow[])
          : (this.db
              .prepare('SELECT * FROM fa_invites WHERE toUserId = ? ORDER BY createdAt DESC')
              .all(viewer.id) as FaInviteRow[]);
    return rows.map((row) => this.faInviteFromRow(row));
  }

  createFaInvite(actor: PublicUser, toUserId: string): FaInvite {
    if (actor.role !== 'manager' || !actor.teamId) {
      throw new Error('Only team managers can invite free agents');
    }
    const target = this.getUserById(toUserId);
    if (!target || target.role !== 'player') throw new Error('Unknown free agent');
    if (target.teamId) throw new Error('That player is already on a team');
    const existing = this.db
      .prepare("SELECT id FROM fa_invites WHERE teamId = ? AND toUserId = ? AND status = 'pending'")
      .get(actor.teamId, toUserId) as { id: string } | undefined;
    if (existing) throw new Error('You already invited this player');
    const weekGame = this.weekGamesByTeam().get(actor.teamId) ?? null;
    const id = `inv${Date.now()}${Math.floor(Math.random() * 1000)}`;
    const createdAt = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO fa_invites (id, fromUserId, teamId, toUserId, gameId, week, status, createdAt)
         VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`,
      )
      .run(id, actor.id, actor.teamId, toUserId, weekGame?.id ?? null, weekGame ? this.getCurrentWeek()?.week ?? null : null, createdAt);
    return this.faInviteFromRow(
      this.db.prepare('SELECT * FROM fa_invites WHERE id = ?').get(id) as FaInviteRow,
    );
  }

  respondFaInvite(actor: PublicUser, inviteId: string, accept: boolean): FaInvite {
    const row = this.db.prepare('SELECT * FROM fa_invites WHERE id = ?').get(inviteId) as FaInviteRow | undefined;
    if (!row) throw new Error('Invite not found');
    if (row.toUserId !== actor.id) throw new Error('This invite is not for you');
    if (row.status !== 'pending') throw new Error('This invite is no longer open');
    const target = this.getUserById(actor.id);
    if (!target) throw new Error('Unknown user');
    if (accept) {
      if (target.teamId && target.teamId !== row.teamId) {
        throw new Error('Leave your current team before accepting');
      }
      this.setUserTeam(actor.id, row.teamId);
      this.db.prepare("UPDATE fa_invites SET status = 'accepted' WHERE id = ?").run(inviteId);
    } else {
      this.db.prepare("UPDATE fa_invites SET status = 'declined' WHERE id = ?").run(inviteId);
    }
    return this.faInviteFromRow(
      this.db.prepare('SELECT * FROM fa_invites WHERE id = ?').get(inviteId) as FaInviteRow,
    );
  }

  cancelFaInvite(actor: PublicUser, inviteId: string): FaInvite {
    const row = this.db.prepare('SELECT * FROM fa_invites WHERE id = ?').get(inviteId) as FaInviteRow | undefined;
    if (!row) throw new Error('Invite not found');
    const owns = actor.role === 'admin' || (actor.role === 'manager' && actor.teamId === row.teamId);
    if (!owns) throw new Error('You can only cancel your team invites');
    if (row.status !== 'pending') throw new Error('This invite is no longer open');
    this.db.prepare("UPDATE fa_invites SET status = 'cancelled' WHERE id = ?").run(inviteId);
    return this.faInviteFromRow(
      this.db.prepare('SELECT * FROM fa_invites WHERE id = ?').get(inviteId) as FaInviteRow,
    );
  }

  // ---- Team join requests (player asks, manager/admin approves) ----------

  private joinRequestFromRow(row: JoinRequestRow): JoinRequest {
    const user = this.getUserById(row.userId);
    const team = this.getTeam(row.teamId);
    return {
      id: row.id,
      userId: row.userId,
      userName: user?.name ?? 'Player',
      teamId: row.teamId,
      teamName: team?.name ?? row.teamId,
      status: row.status as JoinRequestStatus,
      createdAt: row.createdAt,
    };
  }

  /** Pending requests the viewer may see: admin all, manager their team, player their own. */
  listJoinRequests(viewer: PublicUser): JoinRequest[] {
    const rows =
      viewer.role === 'admin'
        ? (this.db
            .prepare("SELECT * FROM join_requests WHERE status = 'pending' ORDER BY createdAt ASC")
            .all() as JoinRequestRow[])
        : viewer.role === 'manager' && viewer.teamId
          ? (this.db
              .prepare("SELECT * FROM join_requests WHERE status = 'pending' AND teamId = ? ORDER BY createdAt ASC")
              .all(viewer.teamId) as JoinRequestRow[])
          : (this.db
              .prepare("SELECT * FROM join_requests WHERE status = 'pending' AND userId = ? ORDER BY createdAt ASC")
              .all(viewer.id) as JoinRequestRow[]);
    return rows.map((row) => this.joinRequestFromRow(row));
  }

  /** A free agent asks to join a team. One open request per player at a time. */
  createJoinRequest(actor: PublicUser, teamId: string): JoinRequest {
    if (actor.role !== 'player') throw new Error('Only player accounts can request to join a team');
    const user = this.getUserById(actor.id);
    if (!user) throw new Error('Unknown user');
    if (user.teamId) throw new Error('Leave your current team before requesting another');
    if (typeof teamId !== 'string' || !teamId || !this.getTeam(teamId)) throw new Error('Unknown team');
    if (!this.isFreeAgencyOpen()) throw new Error('Free agency closed when playoffs begin');
    this.db
      .prepare("UPDATE join_requests SET status = 'cancelled' WHERE userId = ? AND status = 'pending'")
      .run(actor.id);
    const id = `jr${Date.now()}${Math.floor(Math.random() * 1000)}`;
    this.db
      .prepare("INSERT INTO join_requests (id, userId, teamId, status, createdAt) VALUES (?, ?, ?, 'pending', ?)")
      .run(id, actor.id, teamId, new Date().toISOString());
    return this.joinRequestFromRow(
      this.db.prepare('SELECT * FROM join_requests WHERE id = ?').get(id) as JoinRequestRow,
    );
  }

  /** The team's manager (or an admin) accepts or declines a request. */
  respondJoinRequest(actor: PublicUser, requestId: string, accept: boolean): JoinRequest {
    const row = this.db.prepare('SELECT * FROM join_requests WHERE id = ?').get(requestId) as
      | JoinRequestRow
      | undefined;
    if (!row) throw new Error('Request not found');
    const canDecide = actor.role === 'admin' || (actor.role === 'manager' && actor.teamId === row.teamId);
    if (!canDecide) throw new Error('You can only respond to requests for your own team');
    if (row.status !== 'pending') throw new Error('This request is no longer open');
    if (accept) {
      if (!this.isFreeAgencyOpen()) throw new Error('Free agency closed when playoffs begin');
      const user = this.getUserById(row.userId);
      if (!user) throw new Error('Unknown user');
      if (user.teamId) throw new Error('That player is already on a team');
      this.setUserTeam(row.userId, row.teamId);
      this.db.prepare("UPDATE join_requests SET status = 'accepted' WHERE id = ?").run(requestId);
      this.db
        .prepare("UPDATE join_requests SET status = 'cancelled' WHERE userId = ? AND status = 'pending'")
        .run(row.userId);
    } else {
      this.db.prepare("UPDATE join_requests SET status = 'declined' WHERE id = ?").run(requestId);
    }
    return this.joinRequestFromRow(
      this.db.prepare('SELECT * FROM join_requests WHERE id = ?').get(requestId) as JoinRequestRow,
    );
  }

  /** The requesting player withdraws their own pending request. */
  cancelJoinRequest(actor: PublicUser, requestId: string): JoinRequest {
    const row = this.db.prepare('SELECT * FROM join_requests WHERE id = ?').get(requestId) as
      | JoinRequestRow
      | undefined;
    if (!row) throw new Error('Request not found');
    if (row.userId !== actor.id) throw new Error('You can only cancel your own request');
    if (row.status !== 'pending') throw new Error('This request is no longer open');
    this.db.prepare("UPDATE join_requests SET status = 'cancelled' WHERE id = ?").run(requestId);
    return this.joinRequestFromRow(
      this.db.prepare('SELECT * FROM join_requests WHERE id = ?').get(requestId) as JoinRequestRow,
    );
  }

  /** Ensure an admin account exists (bootstrapped from env at startup). */
  ensureAdmin(email: string, name: string, password: string): PublicUser {
    return this.ensureUser({ email, name, password, role: 'admin', teamId: null });
  }

  /**
   * If this account still uses a known-public password (for example the dev
   * default), replace it. Returns true when the password was replaced.
   */
  replacePasswordIfMatches(email: string, knownPassword: string, newPassword: string): boolean {
    const user = this.getUserByEmail(email);
    if (!user || !verifyPassword(knownPassword, user.passwordHash)) return false;
    if (!newPassword || newPassword.length < 8) throw new Error('Password must be at least 8 characters');
    user.passwordHash = hashPassword(newPassword);
    this.updateUserRow(user);
    return true;
  }

  /**
   * Force an existing account's password (used for admin recovery at startup
   * when RESET_ADMIN_PASSWORD=true). Returns false if the account is missing.
   */
  setPasswordByEmail(email: string, newPassword: string): boolean {
    const user = this.getUserByEmail(email);
    if (!user) return false;
    if (!newPassword || newPassword.length < 8) throw new Error('Password must be at least 8 characters');
    user.passwordHash = hashPassword(newPassword);
    this.updateUserRow(user);
    return true;
  }

  /**
   * Create a user if missing, or align an existing account's role/teamId.
   * Passwords are hashed on create; an existing user's password is left alone.
   */
  ensureUser(input: {
    email: string;
    name: string;
    password: string;
    role: Role;
    teamId?: string | null;
  }): PublicUser {
    const desiredTeamId = input.role === 'manager' ? input.teamId ?? null : null;
    const existing = this.getUserByEmail(input.email);
    if (existing) {
      if (input.role === 'admin') {
        if (existing.role !== 'admin') {
          existing.role = 'admin';
          existing.teamId = null;
          existing.onRoster = true;
          this.updateUserRow(existing);
        }
        return toPublicUser(existing);
      }
      if (existing.role !== input.role || existing.teamId !== desiredTeamId) {
        return this.setUserRole(existing.id, input.role, desiredTeamId);
      }
      return toPublicUser(existing);
    }
    return this.registerUser({
      email: input.email,
      name: input.name,
      password: input.password,
      role: input.role,
      teamId: desiredTeamId,
    });
  }

  // ---- Team group chat ---------------------------------------------------

  getTeamMessages(teamId: string, limit = 200): TeamMessage[] {
    const cap = Number.isFinite(limit) ? Math.max(1, Math.min(Math.trunc(limit), 500)) : 200;
    const rows = this.db
      .prepare(
        `SELECT id, teamId, userId, authorName, text, createdAt
         FROM messages
         WHERE teamId = ?
         ORDER BY createdAt DESC, rowid DESC
         LIMIT ?`,
      )
      .all(teamId, cap) as MessageRow[];
    return rows.map(messageFromRow).reverse();
  }

  addTeamMessage(input: { teamId: string; userId: string; authorName: string; text: unknown }): TeamMessage {
    if (typeof input.text !== 'string') throw new Error('text is required');
    const text = clampText(input.text.trim(), MAX_MESSAGE_CHARS);
    if (!text) throw new Error('text is required');
    const authorName = clampText((input.authorName ?? '').trim() || 'Anonymous', 80);
    const message: TeamMessage = {
      id: newRowId('m'),
      teamId: input.teamId,
      userId: input.userId,
      authorName,
      text,
      createdAt: new Date().toISOString(),
    };
    this.db
      .prepare(
        `INSERT INTO messages (id, teamId, userId, authorName, text, createdAt)
         VALUES (@id, @teamId, @userId, @authorName, @text, @createdAt)`,
      )
      .run(message);
    return message;
  }

  // ---- TEST DATA (simulation) --------------------------------------------
  // Admin-only utility. Guests use the @sim.local domain so they are easy
  // to find and wipe without touching real/demo accounts or league config.

  private listSimUsers(): User[] {
    const rows = this.db
      .prepare('SELECT * FROM users WHERE email LIKE ?')
      .all(`%${SIM_EMAIL_DOMAIN}`) as UserRow[];
    return rows.map(userFromRow).filter((u) => u.email.endsWith(SIM_EMAIL_DOMAIN));
  }

  private emptyGenerateSummary(alreadySeeded: boolean): TestDataGenerateSummary {
    return {
      alreadySeeded,
      guestsCreated: 0,
      rosteredPlayers: 0,
      freeAgents: 0,
      checkIns: 0,
      messages: 0,
      gamesPlayed: 0,
      invites: 0,
    };
  }

  private seedSimGame(
    game: Game,
    guestsByTeam: Map<string, User[]>,
    homeScore: number,
    awayScore: number,
    rng: () => number,
    actorId: string,
  ): void {
    this.ensureGameLog(game.id);
    const lineups = new Map<string, User[]>();
    for (const side of ['home', 'away'] as const) {
      const teamId = side === 'home' ? game.homeTeamId : game.awayTeamId;
      const players = guestsByTeam.get(teamId) ?? [];
      if (players.length === 0) continue;
      const lineup = rotateLineup(players, game.week, FULL_LINEUP_SIZE);
      this.setGameLineup(
        game.id,
        teamId,
        lineup.map((player) => player.id),
        actorId,
      );
      lineups.set(teamId, lineup);
    }
    this.startLiveGame(game.id, actorId);

    const tally = {
      home: { hits: 0, walks: 0, outs: 0 },
      away: { hits: 0, walks: 0, outs: 0 },
    };
    for (let inning = 1; inning <= 7; inning += 1) {
      for (const half of ['top', 'bottom'] as const) {
        const side = half === 'top' ? 'away' : 'home';
        const teamId = side === 'home' ? game.homeTeamId : game.awayTeamId;
        const lineup = lineups.get(teamId) ?? [];
        if (lineup.length === 0) continue;
        const score = side === 'home' ? homeScore : awayScore;
        const targetHits = Math.max(1, Math.round(score / 7) + (rng() < 0.4 ? 1 : 0));
        let hits = 0;
        let outs = 0;
        let batter = (inning - 1) * 3;
        while (outs < 3) {
          const roll = rng();
          let result: StoredPlayResult;
          if (hits < targetHits && roll < 0.38) {
            result = pickSimHit(rng);
            hits += 1;
            tally[side].hits += 1;
          } else if (roll < 0.46) {
            result = 'walk';
            tally[side].walks += 1;
          } else {
            result = pickSimOut(rng);
            outs += 1;
            tally[side].outs += 1;
          }
          this.recordPlateAppearance(
            game.id,
            lineup[batter % lineup.length].id,
            teamId,
            side,
            result,
            inning,
            half,
          );
          batter += 1;
        }
      }
    }

    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE game_logs SET homeHits = ?, awayHits = ?, homeWalks = ?, awayWalks = ?,
         homeOuts = ?, awayOuts = ?, homeBeers = ?, awayBeers = ?,
         currentInning = 8, currentHalf = 'top', currentOuts = 0,
         liveStartedAt = COALESCE(liveStartedAt, ?), updatedAt = ?, updatedByUserId = ?
         WHERE gameId = ?`,
      )
      .run(
        tally.home.hits,
        tally.away.hits,
        tally.home.walks,
        tally.away.walks,
        tally.home.outs,
        tally.away.outs,
        6 + Math.floor(rng() * 18) + homeScore,
        6 + Math.floor(rng() * 18) + awayScore,
        now,
        now,
        actorId,
        game.id,
      );
  }

  private seedSimInvites(guests: User[]): number {
    const freeAgents = guests.filter((guest) => !guest.teamId);
    if (freeAgents.length === 0) return 0;
    const managers = this.listUsers().filter((user) => user.role === 'manager' && user.teamId);
    if (managers.length === 0) return 0;
    const week = this.getCurrentWeek();
    const weekGames = this.weekGamesByTeam();
    const insert = this.db.prepare(
      `INSERT INTO fa_invites (id, fromUserId, teamId, toUserId, gameId, week, status, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const statuses: Array<'pending' | 'declined' | 'cancelled'> = ['pending', 'declined', 'cancelled'];
    let invites = 0;
    for (let i = 0; i < freeAgents.length; i += 1) {
      const manager = managers[i % managers.length];
      if (!manager.teamId) continue;
      const weekGame = weekGames.get(manager.teamId) ?? null;
      insert.run(
        `inv-sim-${i + 1}`,
        manager.id,
        manager.teamId,
        freeAgents[i].id,
        weekGame?.id ?? null,
        week?.week ?? null,
        statuses[i % statuses.length],
        new Date().toISOString(),
      );
      invites += 1;
    }
    return invites;
  }

  /**
   * Seed a full 11-week season: 15-man rosters, free agents, profiles,
   * weekly check-ins/lineups, chat, FA invites, and scored play-by-play.
   * Idempotent: if any @sim.local guests already exist, nothing is duplicated.
   */
  generateTestData(): TestDataGenerateSummary {
    const existing = this.listSimUsers();
    if (existing.length > 0) {
      return this.emptyGenerateSummary(true);
    }

    const teams = this.getTeams();
    if (teams.length === 0) {
      throw new Error('Need at least one team to generate test data');
    }

    const rng = seededRng(SIM_RNG_SEED);
    const passwordHash = hashPassword(SIM_GUEST_PASSWORD);
    const createdAt = new Date().toISOString();

    const run = this.db.transaction(() => {
      if (this.getSchedule().length === 0) {
        this.generateSchedule({ weeks: DEFAULT_WEEKS });
      }

      const reviewer =
        this.listUsers().find((user) => user.role === 'admin') ??
        this.listUsers().find((user) => user.role === 'manager') ??
        null;

      const guests: User[] = [];
      let nextGuest = 1;
      const addGuest = (teamId: string | null, slotOnTeam: number): User => {
        const i = nextGuest;
        nextGuest += 1;
        const waiver = simWaiver(i);
        const phone = simPhone(i);
        const reviewed = waiver.waiverStatus === 'approved' || waiver.waiverStatus === 'rejected';
        const user: User = {
          id: `u-sim-guest-${i}`,
          email: `guest${i}${SIM_EMAIL_DOMAIN}`,
          name: simGuestName(i - 1),
          role: 'player',
          teamId,
          onRoster: true,
          passwordHash,
          createdAt,
          position: simPosition(slotOnTeam),
          number: simJersey(slotOnTeam),
          photoUrl: simPhotoUrl(i),
          skillLevel: simSkill(i),
          phone,
          sharePhone: simSharePhone(i, phone),
          waiverUrl: waiver.waiverUrl,
          waiverStatus: waiver.waiverStatus,
          waiverReviewedBy: reviewed ? reviewer?.id ?? null : null,
          waiverReviewedAt: reviewed ? createdAt : null,
        };
        this.insertUserRow(user);
        guests.push(user);
        return user;
      };

      const alreadyOnRoster = this.accountMemberIdsByTeam();
      for (const team of teams) {
        const already = (alreadyOnRoster.get(team.id) ?? []).length;
        const need = Math.max(0, SIM_GUESTS_PER_TEAM - already);
        for (let slot = 0; slot < need; slot += 1) {
          addGuest(team.id, already + slot);
        }
      }
      for (let slot = 0; slot < SIM_FREE_AGENT_COUNT; slot += 1) {
        addGuest(null, slot);
      }
      const rosteredCount = guests.filter((guest) => guest.teamId).length;

      const guestsByTeam = new Map<string, User[]>();
      for (const team of teams) {
        guestsByTeam.set(
          team.id,
          guests.filter((guest) => guest.teamId === team.id),
        );
      }

      let checkIns = 0;
      const weeks = [...new Set(this.getSchedule().map((game) => game.week))].sort((a, b) => a - b);
      for (const week of weeks) {
        for (const team of teams) {
          const roster = guestsByTeam.get(team.id) ?? [];
          const lineupIds = new Set(rotateLineup(roster, week, FULL_LINEUP_SIZE).map((player) => player.id));
          for (const player of roster) {
            this.setCheckIn(player.id, week, lineupIds.has(player.id) ? 'in' : 'out');
            checkIns += 1;
          }
        }
      }

      let messages = 0;
      for (const team of teams) {
        const teamGuests = guestsByTeam.get(team.id) ?? [];
        if (teamGuests.length === 0) continue;
        const count = 4 + Math.floor(rng() * 4); // 4–7
        for (let m = 0; m < count; m += 1) {
          const author = teamGuests[m % teamGuests.length];
          const text = SIM_CHAT_LINES[Math.floor(rng() * SIM_CHAT_LINES.length)];
          this.addTeamMessage({
            teamId: team.id,
            userId: author.id,
            authorName: author.name,
            text,
          });
          messages += 1;
        }
      }

      const skill = new Map(teams.map((team, index) => [team.id, teams.length - index]));
      const actorId = reviewer?.id ?? guests[0]?.id ?? 'u-sim-guest-1';
      let gamesPlayed = 0;
      for (const game of this.getSchedule()) {
        const homeSkill = skill.get(game.homeTeamId) ?? 4;
        const awaySkill = skill.get(game.awayTeamId) ?? 4;
        let homeScore = 4 + homeSkill + Math.floor(rng() * 6);
        let awayScore = 4 + awaySkill + Math.floor(rng() * 6);
        if (rng() < 0.1) {
          awayScore = homeScore;
        } else if (homeScore === awayScore) {
          homeScore += 1;
        }
        this.recordResult(game.id, homeScore, awayScore, actorId);
        this.seedSimGame(game, guestsByTeam, homeScore, awayScore, rng, actorId);
        gamesPlayed += 1;
      }

      const invites = this.seedSimInvites(guests);

      return {
        alreadySeeded: false,
        guestsCreated: guests.length,
        rosteredPlayers: rosteredCount,
        freeAgents: SIM_FREE_AGENT_COUNT,
        checkIns,
        messages,
        gamesPlayed,
        invites,
      } satisfies TestDataGenerateSummary;
    });

    return run();
  }

  /**
   * Remove every @sim.local guest (and their check-ins/messages) and reset
   * the season to unplayed. Demo/admin accounts, teams, landing, rules, and theme
   * are left alone.
   */
  clearTestData(): TestDataClearSummary {
    const run = this.db.transaction(() => {
      const simUsers = this.listSimUsers();
      const ids = simUsers.map((u) => u.id);
      let checkInsRemoved = 0;
      let messagesRemoved = 0;

      if (ids.length > 0) {
        const placeholders = ids.map(() => '?').join(',');
        checkInsRemoved = this.db
          .prepare(`DELETE FROM check_ins WHERE userId IN (${placeholders})`)
          .run(...ids).changes;
        messagesRemoved = this.db
          .prepare(`DELETE FROM messages WHERE userId IN (${placeholders})`)
          .run(...ids).changes;
        this.db.prepare(`DELETE FROM game_plate_appearances WHERE playerId IN (${placeholders})`).run(...ids);
        this.db
          .prepare(`DELETE FROM fa_invites WHERE fromUserId IN (${placeholders}) OR toUserId IN (${placeholders})`)
          .run(...ids, ...ids);
        this.db.prepare(`DELETE FROM users WHERE id IN (${placeholders})`).run(...ids);
      }

      const gamesReset = (
        this.db.prepare('SELECT COUNT(*) AS c FROM games').get() as { c: number }
      ).c;
      this.db.prepare('UPDATE games SET homeScore = NULL, awayScore = NULL, played = 0').run();
      this.db.prepare('DELETE FROM game_plate_appearances').run();
      this.db.prepare('DELETE FROM game_events').run();
      this.db.prepare('DELETE FROM game_scorers').run();
      this.db.prepare('DELETE FROM game_audit').run();
      this.db.prepare('DELETE FROM game_logs').run();
      this.db.prepare('DELETE FROM game_lineups').run();

      return {
        guestsRemoved: simUsers.length,
        checkInsRemoved,
        messagesRemoved,
        gamesReset,
      } satisfies TestDataClearSummary;
    });

    return run();
  }
}
