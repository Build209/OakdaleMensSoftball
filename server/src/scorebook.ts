// Scorebook engine: a game is a list of plate appearances, and everything else (runs, outs, innings,
// who is on base, who bats next) is worked out by replaying that list. That is what lets a scorer fix
// any earlier play: change the play, replay, and the whole scorebook follows.

import type { InningHalf, ScoreSide } from './gameScoring.js';

export const BOOK_RESULTS = [
  'single',
  'double',
  'triple',
  'homer',
  'walk',
  'strikeout',
  'out',
  'error',
  'fielders_choice',
  'sac_fly',
  'double_play',
] as const;
export type BookResult = (typeof BOOK_RESULTS)[number];

/** Where a runner ends up: a base, home plate (a run), or out. */
export type Dest = 1 | 2 | 3 | 'score' | 'out';
export type Base = 1 | 2 | 3;

export interface RunnerMove {
  from: Base;
  to: Dest;
}

export interface BookPlayInput {
  result: BookResult;
  /** Where the batter ends up. Left out, it follows the result. */
  batterTo?: Dest;
  /** What happened to runners who were on base. Left out, they follow the usual rules for the result. */
  moves?: RunnerMove[];
  /** Runs batted in. Left out, it is the runs that scored, except on errors and double plays. */
  rbi?: number | null;
  /** Errors charged to the fielding team on this play. Left out, an error result is one error. */
  errors?: number;
}

export interface BookEvent extends BookPlayInput {
  id: number;
  batterId: string;
  teamId: string;
  batterTo: Dest;
  moves: RunnerMove[];
  rbi: number | null;
  errors: number;
}

export const MAX_ERRORS_PER_PLAY = 4;

export function isBookResult(value: unknown): value is BookResult {
  return typeof value === 'string' && (BOOK_RESULTS as readonly string[]).includes(value);
}

const DEST_RANK: Record<string, number> = { '1': 1, '2': 2, '3': 3, score: 4 };

export function isDest(value: unknown): value is Dest {
  return value === 1 || value === 2 || value === 3 || value === 'score' || value === 'out';
}

export function defaultBatterTo(result: BookResult): Dest {
  switch (result) {
    case 'single':
    case 'walk':
    case 'error':
    case 'fielders_choice':
      return 1;
    case 'double':
      return 2;
    case 'triple':
      return 3;
    case 'homer':
      return 'score';
    default:
      return 'out';
  }
}

/**
 * The usual outcome for runners already on base, as a starting point the scorer can change.
 * `bases` holds who is on first, second and third (any truthy value means occupied).
 */
export function defaultMoves(result: BookResult, bases: ReadonlyArray<unknown>): RunnerMove[] {
  const on: Base[] = ([1, 2, 3] as const).filter((b) => Boolean(bases[b - 1]));
  const forcedTo = (): Map<Base, Dest> => {
    // A walk or a ground ball only pushes the runners who are forced: first base, then the ones stacked behind it.
    const moves = new Map<Base, Dest>();
    let chain = true;
    for (const base of [1, 2, 3] as const) {
      if (!bases[base - 1]) {
        chain = false;
        continue;
      }
      if (!chain) continue;
      moves.set(base, base === 3 ? 'score' : ((base + 1) as Dest));
    }
    return moves;
  };
  switch (result) {
    case 'homer':
      return on.map((from) => ({ from, to: 'score' as const }));
    case 'single':
    case 'error':
      return on.map((from) => ({ from, to: from === 3 ? ('score' as const) : ((from + 1) as Dest) }));
    case 'double':
      return on.map((from) => ({ from, to: from >= 2 ? ('score' as const) : (3 as Dest) }));
    case 'triple':
      return on.map((from) => ({ from, to: 'score' as const }));
    case 'walk':
      return [...forcedTo()].map(([from, to]) => ({ from, to }));
    case 'fielders_choice': {
      const forced = forcedTo();
      const lead = Math.max(0, ...forced.keys()) as number;
      const moves: RunnerMove[] = [];
      for (const [from, to] of forced) moves.push({ from, to: from === lead ? 'out' : to });
      return moves;
    }
    case 'sac_fly':
      return bases[2] ? [{ from: 3, to: 'score' }] : [];
    case 'double_play':
      return bases[0] ? [{ from: 1, to: 'out' }] : [];
    default:
      return [];
  }
}

export interface ReplayPa {
  /** The play's id (events keep their id for life). */
  id: number;
  batterId: string;
  teamId: string;
  side: ScoreSide;
  inning: number;
  half: InningHalf;
  result: BookResult;
  outsBefore: number;
  /** Plate appearance ids that were on first, second and third before the play. */
  basesBefore: [number | null, number | null, number | null];
  /** How far this batter got around the bases: 0 none, 1 to 3 a base, 4 home. */
  reached: 0 | 1 | 2 | 3 | 4;
  scored: boolean;
  out: boolean;
  /** Which out of the half-inning this batter was, when they were retired. */
  outNumber: number | null;
  /** What happened to each runner who was on base, and to the batter, after the scorer's changes. */
  moves: RunnerMove[];
  batterTo: Dest;
  /** Runs that scored on this play (including the batter). */
  runsOnPlay: number;
  rbi: number;
  errors: number;
}

export interface ReplayState {
  inning: number;
  half: InningHalf;
  outs: number;
  bases: [number | null, number | null, number | null];
  awayLine: number[];
  homeLine: number[];
  awayHits: number;
  homeHits: number;
  /** Errors charged to each team's fielders. */
  awayErrors: number;
  homeErrors: number;
  /** Runners left on base at the end of each half-inning, away then home. */
  awayLob: number;
  homeLob: number;
  /** Plate appearances so far for each side, which is how the next batter in the order is found. */
  awayPas: number;
  homePas: number;
}

export interface ReplayResult {
  state: ReplayState;
  pas: ReplayPa[];
}

export class ScorebookError extends Error {}

function addRun(line: number[], inning: number): void {
  while (line.length < inning) line.push(0);
  line[inning - 1] += 1;
}

export function emptyState(): ReplayState {
  return {
    inning: 1,
    half: 'top',
    outs: 0,
    bases: [null, null, null],
    awayLine: [],
    homeLine: [],
    awayHits: 0,
    homeHits: 0,
    awayErrors: 0,
    homeErrors: 0,
    awayLob: 0,
    homeLob: 0,
    awayPas: 0,
    homePas: 0,
  };
}

/** Which team is batting right now: the away team in the top half, the home team in the bottom. */
export function battingSide(half: InningHalf): ScoreSide {
  return half === 'top' ? 'away' : 'home';
}

function rank(dest: Dest): number {
  return dest === 'out' ? -1 : DEST_RANK[String(dest)];
}

/** Checks one play against what is on base, then applies it. Throws ScorebookError when it cannot happen. */
export function replay(
  events: ReadonlyArray<BookEvent>,
  teams: { away: string; home: string },
): ReplayResult {
  const state = emptyState();
  const pas: ReplayPa[] = [];
  const byId = new Map<number, ReplayPa>();

  for (const event of events) {
    const side = battingSide(state.half);
    const label = `Play ${pas.length + 1}`;
    if (event.teamId !== teams[side]) {
      throw new ScorebookError(`${label} belongs to the other team, so this change would shift the plays after it.`);
    }
    if (!isBookResult(event.result)) throw new ScorebookError(`${label}: unknown result`);
    const errors = Math.trunc(event.errors);
    if (!Number.isInteger(errors) || errors < 0 || errors > MAX_ERRORS_PER_PLAY) {
      throw new ScorebookError(`${label}: errors must be 0 to ${MAX_ERRORS_PER_PLAY}`);
    }

    const batterTo = event.batterTo;
    if (!isDest(batterTo)) throw new ScorebookError(`${label}: the batter has to end on a base, score, or be out`);
    checkBatter(event.result, batterTo, label);

    // Who is on base, and what happens to them: the usual rule for the result, with the scorer's changes on top.
    // A change for a base nobody is standing on any more (because an earlier play was fixed) is ignored.
    const usual = new Map<Base, Dest>(defaultMoves(event.result, state.bases).map((m) => [m.from, m.to]));
    const changed = new Map<Base, Dest>();
    for (const move of event.moves) {
      if (![1, 2, 3].includes(move.from) || !isDest(move.to)) throw new ScorebookError(`${label}: a runner move is not valid`);
      if (changed.has(move.from)) throw new ScorebookError(`${label}: a runner is listed twice`);
      changed.set(move.from, move.to);
    }
    const destOf = new Map<Base, Dest>();
    for (const base of [1, 2, 3] as const) {
      if (!state.bases[base - 1]) continue;
      const to = changed.get(base) ?? usual.get(base) ?? base;
      if (to !== 'out' && rank(to) < base) throw new ScorebookError(`${label}: a runner cannot go back to a lower base`);
      destOf.set(base, to);
    }
    if (event.result === 'homer') {
      for (const [, to] of destOf) if (to !== 'score') throw new ScorebookError(`${label}: every runner scores on a home run`);
    }

    const next: [number | null, number | null, number | null] = [null, null, null];
    let outs = 0;
    let runs = 0;
    const scoredIds: number[] = [];
    const outIds: number[] = [];
    const place = (paId: number, to: Dest) => {
      if (to === 'out') {
        outs += 1;
        outIds.push(paId);
      } else if (to === 'score') {
        runs += 1;
        scoredIds.push(paId);
      } else {
        if (next[to - 1] !== null) throw new ScorebookError(`${label}: two runners cannot end up on ${ordinal(to)}`);
        next[to - 1] = paId;
      }
    };
    for (const [from, to] of destOf) place(state.bases[from - 1] as number, to);
    place(event.id, batterTo);

    if (state.outs + outs > 3) throw new ScorebookError(`${label}: that would be more than three outs in the inning`);

    const pa: ReplayPa = {
      id: event.id,
      batterId: event.batterId,
      teamId: event.teamId,
      side,
      inning: state.inning,
      half: state.half,
      result: event.result,
      outsBefore: state.outs,
      basesBefore: [...state.bases],
      reached: 0,
      scored: false,
      out: false,
      outNumber: null,
      moves: [...destOf].map(([from, to]) => ({ from, to })),
      batterTo,
      runsOnPlay: runs,
      rbi: 0,
      errors,
    };
    pas.push(pa);
    byId.set(pa.id, pa);

    // Runs, outs and progress for everyone who moved.
    const line = side === 'away' ? state.awayLine : state.homeLine;
    for (let i = 0; i < runs; i += 1) addRun(line, state.inning);
    for (const id of scoredIds) {
      const p = byId.get(id)!;
      p.reached = 4;
      p.scored = true;
    }
    for (const base of [1, 2, 3] as const) {
      const id = next[base - 1];
      if (id !== null) {
        const p = byId.get(id)!;
        p.reached = Math.max(p.reached, base) as ReplayPa['reached'];
      }
    }
    let outNumber = state.outs;
    for (const id of outIds) {
      outNumber += 1;
      const p = byId.get(id)!;
      p.out = true;
      p.outNumber = outNumber;
    }

    const rbiCap = scoredIds.length;
    const wanted = event.rbi;
    if (wanted !== null && wanted !== undefined) {
      if (!Number.isInteger(wanted) || wanted < 0 || wanted > rbiCap) {
        throw new ScorebookError(`${label}: RBIs must be a whole number from 0 to the ${rbiCap} run${rbiCap === 1 ? '' : 's'} that scored`);
      }
      pa.rbi = wanted;
    } else {
      pa.rbi = event.result === 'error' || event.result === 'double_play' ? 0 : rbiCap;
    }

    if (side === 'away') {
      state.awayPas += 1;
      state.homeErrors += errors;
    } else {
      state.homePas += 1;
      state.awayErrors += errors;
    }
    if (['single', 'double', 'triple', 'homer'].includes(event.result)) {
      if (side === 'away') state.awayHits += 1;
      else state.homeHits += 1;
    }

    state.outs += outs;
    state.bases = next;
    if (state.outs >= 3) {
      const left = next.filter((id) => id !== null).length;
      if (side === 'away') state.awayLob += left;
      else state.homeLob += left;
      state.outs = 0;
      state.bases = [null, null, null];
      if (state.half === 'top') {
        state.half = 'bottom';
      } else {
        state.half = 'top';
        state.inning += 1;
      }
    }
  }
  return { state, pas };
}

function checkBatter(result: BookResult, to: Dest, label: string): void {
  switch (result) {
    case 'strikeout':
    case 'out':
    case 'sac_fly':
    case 'double_play':
      if (to !== 'out') throw new ScorebookError(`${label}: the batter is out on this play`);
      return;
    case 'homer':
      if (to !== 'score') throw new ScorebookError(`${label}: the batter scores on a home run`);
      return;
    case 'single':
    case 'double':
    case 'triple': {
      const need = result === 'single' ? 1 : result === 'double' ? 2 : 3;
      if (to === 'out' || rank(to) < need) {
        throw new ScorebookError(`${label}: the batter has to reach at least ${ordinal(need as Base)} on a ${result}`);
      }
      return;
    }
    default:
      // walk, error, fielder's choice: reaching base, or going further on the throw.
      if (to === 'out' && result !== 'fielders_choice') {
        throw new ScorebookError(`${label}: the batter reaches base on this play`);
      }
  }
}

function ordinal(base: Base): string {
  return base === 1 ? 'first base' : base === 2 ? 'second base' : 'third base';
}

/** Fills in anything a client left out, so what is stored is always complete. */
export function completeInput(
  input: BookPlayInput,
  basesBefore: ReadonlyArray<unknown>,
): { batterTo: Dest; moves: RunnerMove[]; rbi: number | null; errors: number } {
  if (!isBookResult(input.result)) throw new ScorebookError('Pick a play result');
  const batterTo = input.batterTo === undefined ? defaultBatterTo(input.result) : input.batterTo;
  if (!isDest(batterTo)) throw new ScorebookError('The batter has to end on a base, score, or be out');
  const usual = new Map<number, Dest>(defaultMoves(input.result, basesBefore).map((m) => [m.from, m.to]));
  const moves: RunnerMove[] = [];
  if (input.moves !== undefined) {
    if (!Array.isArray(input.moves) || input.moves.length > 3) throw new ScorebookError('Runner moves are not valid');
    const seen = new Set<number>();
    for (const m of input.moves) {
      const from = Number((m as RunnerMove)?.from);
      const to = (m as RunnerMove)?.to;
      if (![1, 2, 3].includes(from) || !isDest(to)) throw new ScorebookError('A runner move is not valid');
      if (seen.has(from)) throw new ScorebookError('A runner is listed twice');
      seen.add(from);
      if (!basesBefore[from - 1]) throw new ScorebookError(`There is no runner on ${ordinal(from as Base)}`);
      // Only what differs from the usual outcome is kept, so fixing an earlier play carries through naturally.
      if (to !== (usual.get(from) ?? from)) moves.push({ from: from as Base, to });
    }
  }
  let rbi: number | null = null;
  if (input.rbi !== undefined && input.rbi !== null) {
    if (!Number.isInteger(input.rbi) || input.rbi < 0 || input.rbi > 4) throw new ScorebookError('RBIs must be a whole number from 0 to 4');
    rbi = input.rbi;
  }
  const errors = input.errors === undefined ? (input.result === 'error' ? 1 : 0) : input.errors;
  if (!Number.isInteger(errors) || errors < 0 || errors > MAX_ERRORS_PER_PLAY) {
    throw new ScorebookError(`Errors must be a whole number from 0 to ${MAX_ERRORS_PER_PLAY}`);
  }
  return { batterTo, moves, rbi, errors };
}
