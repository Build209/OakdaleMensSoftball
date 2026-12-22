import { useEffect, useMemo, useState } from 'react';
import {
  api,
  type BookBall,
  type BookDest,
  type BookMove,
  type BookPlayInput,
  type BookResult,
  type Game,
  type LineupPlayer,
  type ScoreSide,
  type ScorebookPa,
  type ScorebookView,
} from './api';

// The usual outcome for each result, so one tap is enough when nobody is on base and the sheet starts
// filled in when they are. These mirror the server's rules; the server decides what is stored.

export function defaultBatterTo(result: BookResult): BookDest {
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

type Occupied = [boolean, boolean, boolean];

export function defaultMoves(result: BookResult, on: Occupied): BookMove[] {
  const runners = ([1, 2, 3] as const).filter((b) => on[b - 1]);
  const forced = (): Map<1 | 2 | 3, BookDest> => {
    const moves = new Map<1 | 2 | 3, BookDest>();
    let chain = true;
    for (const base of [1, 2, 3] as const) {
      if (!on[base - 1]) {
        chain = false;
        continue;
      }
      if (chain) moves.set(base, base === 3 ? 'score' : ((base + 1) as BookDest));
    }
    return moves;
  };
  switch (result) {
    case 'homer':
    case 'triple':
      return runners.map((from) => ({ from, to: 'score' as const }));
    case 'single':
    case 'error':
      return runners.map((from) => ({ from, to: from === 3 ? ('score' as const) : ((from + 1) as BookDest) }));
    case 'double':
      return runners.map((from) => ({ from, to: from >= 2 ? ('score' as const) : (3 as BookDest) }));
    case 'walk':
      return [...forced()].map(([from, to]) => ({ from, to }));
    case 'fielders_choice': {
      const moves = forced();
      const lead = Math.max(0, ...moves.keys());
      return [...moves].map(([from, to]) => ({ from, to: from === lead ? ('out' as const) : to }));
    }
    case 'sac_fly':
      return on[2] ? [{ from: 3, to: 'score' }] : [];
    case 'double_play':
      return on[0] ? [{ from: 1, to: 'out' }] : [];
    default:
      return [];
  }
}

const RESULT_BUTTONS: Array<{ result: BookResult; label: string; aria: string; tone: string }> = [
  { result: 'single', label: '1B', aria: 'Single', tone: 'hit' },
  { result: 'double', label: '2B', aria: 'Double', tone: 'hit' },
  { result: 'triple', label: '3B', aria: 'Triple', tone: 'hit' },
  { result: 'homer', label: 'HR', aria: 'HR', tone: 'hit' },
  { result: 'walk', label: 'BB', aria: 'Walk', tone: 'reach' },
  { result: 'error', label: 'E', aria: 'Error', tone: 'reach' },
  { result: 'fielders_choice', label: 'FC', aria: 'Fielder’s choice', tone: 'reach' },
  { result: 'strikeout', label: 'K', aria: 'K', tone: 'out' },
  { result: 'out', label: 'Out', aria: 'Out', tone: 'out' },
  { result: 'sac_fly', label: 'SF', aria: 'Sac fly', tone: 'out' },
  { result: 'double_play', label: 'DP', aria: 'Double play', tone: 'out' },
];

const RESULT_NAMES: Record<BookResult, string> = {
  single: 'Single',
  double: 'Double',
  triple: 'Triple',
  homer: 'Home run',
  walk: 'Walk',
  strikeout: 'Strikeout',
  out: 'Out',
  error: 'Reached on error',
  fielders_choice: 'Fielder’s choice',
  sac_fly: 'Sac fly',
  double_play: 'Double play',
};

const RESULT_SHORT: Record<BookResult, string> = {
  single: '1B',
  double: '2B',
  triple: '3B',
  homer: 'HR',
  walk: 'BB',
  strikeout: 'K',
  out: 'Out',
  error: 'E',
  fielders_choice: 'FC',
  sac_fly: 'SF',
  double_play: 'DP',
};

const BASE_NAME = { 1: '1st', 2: '2nd', 3: '3rd' } as const;

function destLabel(dest: BookDest, from: number): string {
  if (dest === 'score') return 'Scores';
  if (dest === 'out') return 'Out';
  if (dest === from) return `Stays on ${BASE_NAME[from as 1 | 2 | 3]}`;
  return `To ${BASE_NAME[dest]}`;
}

function playerLabel(p?: LineupPlayer | null): string {
  if (!p) return '';
  return p.number != null ? `#${p.number} ${p.name}` : p.name;
}


const POSITIONS: Array<{ n: number; name: string; short: string; x: number; y: number }> = [
  { n: 1, name: 'Pitcher', short: 'P', x: 50, y: 62 },
  { n: 2, name: 'Catcher', short: 'C', x: 50, y: 92 },
  { n: 3, name: 'First base', short: '1B', x: 79, y: 64 },
  { n: 4, name: 'Second base', short: '2B', x: 64, y: 44 },
  { n: 5, name: 'Third base', short: '3B', x: 21, y: 64 },
  { n: 6, name: 'Shortstop', short: 'SS', x: 36, y: 44 },
  { n: 7, name: 'Left field', short: 'LF', x: 15, y: 20 },
  { n: 8, name: 'Center field', short: 'CF', x: 50, y: 10 },
  { n: 9, name: 'Right field', short: 'RF', x: 85, y: 20 },
  { n: 10, name: 'Extra fielder', short: 'EF', x: 50, y: 28 },
];

const POSITION_ALIASES: Record<string, number> = {
  p: 1, pitcher: 1, c: 2, catcher: 2, '1b': 3, 'first base': 3, first: 3, '2b': 4, 'second base': 4, second: 4,
  '3b': 5, 'third base': 5, third: 5, ss: 6, shortstop: 6, lf: 7, 'left field': 7, cf: 8, 'center field': 8,
  'centre field': 8, rf: 9, 'right field': 9, sf: 10, rcf: 10, lcf: 10, ef: 10, 'short fielder': 10, 'extra fielder': 10,
  of: 8, outfield: 8, outfielder: 8,
};

/** Who plays where, from the defending lineup's usual positions. Only filled in when a position is clear. */
function namesByPosition(slots: LineupPlayer[] | undefined): Record<number, string> {
  const out: Record<number, string> = {};
  for (const slot of slots ?? []) {
    const n = POSITION_ALIASES[(slot.position ?? '').trim().toLowerCase()];
    if (n && !out[n]) out[n] = slot.name;
  }
  return out;
}

const BALL_LABELS: Array<{ ball: BookBall; label: string }> = [
  { ball: 'ground', label: 'Ground ball' },
  { ball: 'fly', label: 'Fly ball' },
  { ball: 'line', label: 'Line drive' },
];

function chainText(fielders: number[]): string {
  return fielders.map((n) => POSITIONS.find((p) => p.n === n)?.name ?? `Position ${n}`).join(' → ');
}

/**
 * Who handled the ball. A little field to tap, or a list of positions (with names where the lineup says who plays
 * there). Tap in the order the ball went: shortstop, then first base.
 */
function FielderPicker({
  fielders,
  ball,
  showBall,
  names,
  prompt,
  onChange,
}: {
  fielders: number[];
  ball: BookBall | null;
  showBall: boolean;
  names: Record<number, string>;
  prompt: string;
  onChange: (fielders: number[], ball: BookBall | null) => void;
}) {
  const [view, setView] = useState<'field' | 'list'>('field');
  const add = (n: number) => {
    if (fielders.length < 5) onChange([...fielders, n], ball);
  };
  const label = (n: number) => {
    const pos = POSITIONS.find((p) => p.n === n)!;
    return names[n] ? `${pos.name}, ${names[n]}` : pos.name;
  };
  return (
    <div className="fielder-picker">
      <p className="fielder-prompt">{prompt}</p>
      <div className="scoring-style" role="group" aria-label="How to pick fielders">
        <button type="button" className={view === 'field' ? 'is-on' : ''} aria-pressed={view === 'field'} onClick={() => setView('field')}>
          Field
        </button>
        <button type="button" className={view === 'list' ? 'is-on' : ''} aria-pressed={view === 'list'} onClick={() => setView('list')}>
          List
        </button>
      </div>
      {view === 'field' ? (
        <div className="fielder-field" role="group" aria-label="Fielding positions">
          <svg viewBox="0 0 100 100" className="fielder-field-bg" aria-hidden="true">
            <path d="M50 98 L2 40 A62 62 0 0 1 98 40 Z" className="fielder-grass" />
            <polygon points="50,90 74,66 50,42 26,66" className="fielder-dirt" />
          </svg>
          {POSITIONS.map((pos) => (
            <button
              key={pos.n}
              type="button"
              className={`fielder-spot${fielders.includes(pos.n) ? ' is-on' : ''}`}
              style={{ left: `${pos.x}%`, top: `${pos.y}%` }}
              aria-label={label(pos.n)}
              onClick={() => add(pos.n)}
            >
              <span>{pos.short}</span>
              {names[pos.n] && <small>{names[pos.n].split(' ')[0]}</small>}
            </button>
          ))}
        </div>
      ) : (
        <ul className="fielder-list" aria-label="Fielding positions list">
          {POSITIONS.map((pos) => (
            <li key={pos.n}>
              <button
                type="button"
                className={`fielder-row${fielders.includes(pos.n) ? ' is-on' : ''}`}
                aria-label={`${label(pos.n)} (list)`}
                onClick={() => add(pos.n)}
              >
                <span>{pos.name}</span>
                {names[pos.n] && <small>{names[pos.n]}</small>}
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="fielder-chain" aria-live="polite">
        {fielders.length ? chainText(fielders) : 'Nobody picked yet.'}
        {fielders.length > 0 && (
          <>
            {' '}
            <button type="button" className="link-btn" onClick={() => onChange(fielders.slice(0, -1), ball)}>
              Back
            </button>{' '}
            <button type="button" className="link-btn" onClick={() => onChange([], null)}>
              Clear
            </button>
          </>
        )}
      </p>
      {showBall && (
        <div className="scoring-style" role="group" aria-label="How the ball was hit">
          {BALL_LABELS.map((b) => (
            <button
              key={b.ball}
              type="button"
              className={ball === b.ball ? 'is-on' : ''}
              aria-pressed={ball === b.ball}
              onClick={() => onChange(fielders, ball === b.ball ? null : b.ball)}
            >
              {b.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Out or error with nobody to move: just ask who made the play, and let the scorer skip it. */
function FielderStep({
  result,
  batterName,
  names,
  busy,
  onSave,
  onCancel,
}: {
  result: BookResult;
  batterName: string;
  names: Record<number, string>;
  busy: boolean;
  onSave: (input: BookPlayInput) => void;
  onCancel: () => void;
}) {
  const [fielders, setFielders] = useState<number[]>([]);
  const [ball, setBall] = useState<BookBall | null>(null);
  const prompt = result === 'error' ? 'Who made the error?' : 'Who made the play? Tap in the order the ball went.';
  return (
    <div className="play-sheet" role="group" aria-label="Who made the play">
      <p className="play-sheet-title">
        {RESULT_NAMES[result]}: {batterName}
      </p>
      <FielderPicker
        fielders={fielders}
        ball={ball}
        showBall={result === 'out'}
        names={names}
        prompt={prompt}
        onChange={(f, b) => {
          setFielders(f);
          setBall(b);
        }}
      />
      <div className="play-sheet-actions">
        <button
          type="button"
          className="simple-btn simple-plus"
          disabled={busy}
          onClick={() => onSave({ result, fielders, ball: fielders.length ? ball : null })}
        >
          {fielders.length ? 'Save play' : 'Save without fielders'}
        </button>
        <button type="button" className="simple-btn simple-minus" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

interface SheetRunner {
  from: 1 | 2 | 3;
  name: string;
}

interface SheetValue {
  result: BookResult;
  batterTo: BookDest;
  dests: Record<number, BookDest>;
  errors: number;
  rbi: 'auto' | number;
  fielders: number[];
  ball: BookBall | null;
}

function initialSheet(result: BookResult, runners: SheetRunner[]): SheetValue {
  const on: Occupied = [false, false, false];
  for (const r of runners) on[r.from - 1] = true;
  const dests: Record<number, BookDest> = {};
  for (const r of runners) dests[r.from] = r.from;
  for (const m of defaultMoves(result, on)) dests[m.from] = m.to;
  return { result, batterTo: defaultBatterTo(result), dests, errors: result === 'error' ? 1 : 0, rbi: 'auto', fielders: [], ball: null };
}

function scoredCount(value: SheetValue, runners: SheetRunner[]): number {
  return runners.filter((r) => value.dests[r.from] === 'score').length + (value.batterTo === 'score' ? 1 : 0);
}

function autoRbi(value: SheetValue, runners: SheetRunner[]): number {
  return value.result === 'error' || value.result === 'double_play' ? 0 : scoredCount(value, runners);
}

/** Where everybody went on a play. Starts filled in with the usual, so a scorer only fixes what was different. */
function PlaySheet({
  title,
  runners,
  start,
  busy,
  onSave,
  onCancel,
  allowResultChange,
  names,
}: {
  names: Record<number, string>;
  title: string;
  runners: SheetRunner[];
  start: SheetValue;
  busy: boolean;
  onSave: (input: BookPlayInput) => void;
  onCancel: () => void;
  allowResultChange: boolean;
}) {
  const [value, setValue] = useState<SheetValue>(start);
  const scored = scoredCount(value, runners);
  const rbiAuto = autoRbi(value, runners);
  const rbiOptions = Array.from({ length: scored + 1 }, (_, i) => i);

  function change(result: BookResult) {
    setValue(initialSheet(result, runners));
  }

  function save() {
    onSave({
      result: value.result,
      batterTo: value.batterTo,
      moves: runners.map((r) => ({ from: r.from, to: value.dests[r.from] })),
      rbi: value.rbi === 'auto' ? null : Math.min(value.rbi, scored),
      errors: value.errors,
      fielders: value.fielders,
      ball: value.fielders.length ? value.ball : null,
    });
  }

  const options = (from: number): BookDest[] => {
    const all: BookDest[] = [];
    for (const base of [1, 2, 3] as const) if (base >= from) all.push(base);
    return [...all, 'score', 'out'];
  };

  return (
    <div className="play-sheet" role="group" aria-label="Play details">
      <p className="play-sheet-title">{title}</p>
      {allowResultChange && (
        <label className="play-sheet-row">
          <span>Result</span>
          <select value={value.result} onChange={(e) => change(e.target.value as BookResult)} aria-label="Result">
            {RESULT_BUTTONS.map((b) => (
              <option key={b.result} value={b.result}>
                {RESULT_NAMES[b.result]}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="play-sheet-row">
        <span>Batter</span>
        <select
          value={String(value.batterTo)}
          onChange={(e) => {
            const raw = e.target.value;
            setValue({ ...value, batterTo: (raw === 'score' || raw === 'out' ? raw : Number(raw)) as BookDest });
          }}
          aria-label="Batter ends"
        >
          {options(1).map((d) => (
            <option key={String(d)} value={String(d)}>
              {d === 'score' ? 'Scores' : d === 'out' ? 'Out' : `Reaches ${BASE_NAME[d]}`}
            </option>
          ))}
        </select>
      </label>
      {runners.map((r) => (
        <label key={r.from} className="play-sheet-row">
          <span>
            {r.name} <small>on {BASE_NAME[r.from]}</small>
          </span>
          <select
            value={String(value.dests[r.from])}
            onChange={(e) => {
              const raw = e.target.value;
              setValue({
                ...value,
                dests: { ...value.dests, [r.from]: (raw === 'score' || raw === 'out' ? raw : Number(raw)) as BookDest },
              });
            }}
            aria-label={`${r.name} on ${BASE_NAME[r.from]}`}
          >
            {options(r.from).map((d) => (
              <option key={String(d)} value={String(d)}>
                {destLabel(d, r.from)}
              </option>
            ))}
          </select>
        </label>
      ))}
      {value.result !== 'strikeout' && value.result !== 'walk' && (
        <FielderPicker
          fielders={value.fielders}
          ball={value.ball}
          showBall={value.result === 'out' || value.result === 'sac_fly'}
          names={names}
          prompt={
            value.result === 'error'
              ? 'Who made the error? (optional)'
              : value.result === 'out' || value.result === 'double_play' || value.result === 'fielders_choice' || value.result === 'sac_fly'
                ? 'Who made the play? (optional)'
                : 'Where did the ball go? (optional)'
          }
          onChange={(fielders, ball) => setValue({ ...value, fielders, ball })}
        />
      )}
      <div className="play-sheet-pair">
        <label className="play-sheet-row">
          <span>RBI</span>
          <select
            value={String(value.rbi)}
            onChange={(e) => setValue({ ...value, rbi: e.target.value === 'auto' ? 'auto' : Number(e.target.value) })}
            aria-label="RBIs"
          >
            <option value="auto">Auto ({rbiAuto})</option>
            {rbiOptions.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <label className="play-sheet-row">
          <span>Errors</span>
          <select value={String(value.errors)} onChange={(e) => setValue({ ...value, errors: Number(e.target.value) })} aria-label="Errors">
            {[0, 1, 2, 3].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="play-sheet-runs" aria-live="polite">
        {scored === 0 ? 'No runs score.' : `${scored} run${scored === 1 ? '' : 's'} score.`}
      </p>
      <div className="play-sheet-actions">
        <button type="button" className="simple-btn simple-plus" disabled={busy} onClick={save}>
          Save play
        </button>
        <button type="button" className="simple-btn simple-minus" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/** A small diamond: the path the runner took, filled in when they scored. */
function Diamond({ pa }: { pa: ScorebookPa }) {
  const pts = [
    [20, 36],
    [35, 21],
    [20, 6],
    [5, 21],
    [20, 36],
  ];
  const legs = pa.reached;
  return (
    <svg className="sb-diamond" viewBox="0 0 40 40" aria-hidden="true">
      <polygon className={`sb-diamond-fill${pa.scored ? ' is-run' : ''}`} points="20,36 35,21 20,6 5,21" />
      {Array.from({ length: legs }, (_, i) => (
        <line
          key={i}
          className="sb-path"
          x1={pts[i][0]}
          y1={pts[i][1]}
          x2={pts[i + 1][0]}
          y2={pts[i + 1][1]}
        />
      ))}
    </svg>
  );
}

/** The pad a scorer uses: tap the result, say where runners went only when it matters. */
export function ScorebookPad({
  game,
  busy,
  onRun,
  editing,
  onEditDone,
}: {
  game: Game;
  busy: boolean;
  onRun: (action: () => Promise<Game>, ok?: string) => void;
  editing: ScorebookPa | null;
  onEditDone: () => void;
}) {
  const book = game.scorebook ?? null;
  const [pending, setPending] = useState<BookResult | null>(null);
  const [asking, setAsking] = useState<BookResult | null>(null);
  const side: ScoreSide = (book?.half ?? game.box?.currentHalf ?? 'top') === 'top' ? 'away' : 'home';
  const lineup = side === 'home' ? game.lineups?.home : game.lineups?.away;
  const defense = namesByPosition((side === 'home' ? game.lineups?.away : game.lineups?.home)?.slots);
  const batter = book?.nextBatter ?? lineup?.atBat ?? null;
  const half = book?.half ?? game.box?.currentHalf ?? 'top';
  const inning = book?.inning ?? game.box?.currentInning ?? 1;
  const outs = book?.outs ?? game.box?.currentOuts ?? 0;
  const bases = book?.bases ?? [null, null, null];
  const runners: SheetRunner[] = ([1, 2, 3] as const)
    .filter((b) => bases[b - 1])
    .map((b) => ({ from: b, name: bases[b - 1]!.name }));
  const lastPa = book?.pas.length ? book.pas[book.pas.length - 1] : null;

  useEffect(() => {
    setPending(null);
    setAsking(null);
  }, [book?.pas.length, game.id]);

  function tap(result: BookResult) {
    // Outs and errors ask who made the play. Strikeouts and walks never do.
    if (result === 'out' || (result === 'error' && runners.length === 0)) {
      setAsking(result);
    } else if (runners.length === 0 || result === 'strikeout') {
      onRun(() => api.recordBookPlay(game.id, { result }));
    } else {
      setPending(result);
    }
  }

  const editRunners: SheetRunner[] = useMemo(() => {
    if (!editing || !book) return [];
    return ([1, 2, 3] as const)
      .filter((b) => editing.basesBefore[b - 1] !== null)
      .map((b) => ({
        from: b,
        name: book.pas.find((p) => p.id === editing.basesBefore[b - 1])?.name ?? 'Runner',
      }));
  }, [editing, book]);

  if (editing) {
    const dests: Record<number, BookDest> = {};
    for (const r of editRunners) dests[r.from] = editing.moves.find((m) => m.from === r.from)?.to ?? r.from;
    const start: SheetValue = {
      result: editing.result,
      batterTo: editing.batterTo,
      dests,
      errors: editing.errors,
      rbi: 'auto',
      fielders: editing.fielders ?? [],
      ball: editing.ball ?? null,
    };
    return (
      <div className="scorebook-pad">
        <PlaySheet
          key={editing.id}
          title={`Fix play: ${editing.name} · ${half === 'top' || editing.half === 'top' ? 'Top' : 'Bot'} ${editing.inning}`}
          runners={editRunners}
          start={start}
          busy={busy}
          allowResultChange
          names={defense}
          onCancel={onEditDone}
          onSave={(input) =>
            onRun(async () => {
              const next = await api.editBookPlay(game.id, editing.id, input);
              onEditDone();
              return next;
            }, 'Play fixed.')
          }
        />
      </div>
    );
  }

  return (
    <div className="scorebook-pad" aria-label="Scorebook">
      <div className="scorebook-state">
        <svg className="base-diamond" viewBox="0 0 60 60" role="img" aria-label={`Runners on ${runners.map((r) => BASE_NAME[r.from]).join(', ') || 'none'}`}>
          <polygon points="30,52 52,30 30,8 8,30" className="base-diamond-field" />
          <rect x="24" y="2" width="12" height="12" transform="rotate(45 30 8)" className={`base${bases[1] ? ' is-on' : ''}`} />
          <rect x="46" y="24" width="12" height="12" transform="rotate(45 52 30)" className={`base${bases[0] ? ' is-on' : ''}`} />
          <rect x="2" y="24" width="12" height="12" transform="rotate(45 8 30)" className={`base${bases[2] ? ' is-on' : ''}`} />
        </svg>
        <div className="scorebook-state-text">
          <p className="simple-pad-inning">
            {half === 'bottom' ? 'Bottom' : 'Top'} {inning} · {outs} out{outs === 1 ? '' : 's'}
          </p>
          <p className="scorebook-batter">
            <span className="mlb-outs-label">Batter up</span>
            <strong>{playerLabel(batter) || 'Set the batting lineup'}</strong>
          </p>
          {runners.length > 0 && (
            <p className="scorebook-runners">On base: {runners.map((r) => `${r.name} (${BASE_NAME[r.from]})`).join(', ')}</p>
          )}
        </div>
      </div>
      {asking ? (
        <FielderStep
          key={asking}
          result={asking}
          batterName={batter?.name ?? 'Batter'}
          names={defense}
          busy={busy}
          onCancel={() => setAsking(null)}
          onSave={(input) => onRun(() => api.recordBookPlay(game.id, input))}
        />
      ) : pending ? (
        <PlaySheet
          key={pending}
          title={`${RESULT_NAMES[pending]}: ${batter?.name ?? 'Batter'}`}
          runners={runners}
          start={initialSheet(pending, runners)}
          busy={busy}
          allowResultChange={false}
          names={defense}
          onCancel={() => setPending(null)}
          onSave={(input) => onRun(() => api.recordBookPlay(game.id, input))}
        />
      ) : (
        <>
          <p className="scorebook-hint">
            {runners.length ? 'Runners on: hits, walks and errors ask where they went.' : 'Tap what happened.'}
          </p>
          <div className="book-buttons" role="group" aria-label="Record a play">
            {RESULT_BUTTONS.map((b) => (
              <button
                key={b.result}
                type="button"
                className={`book-btn book-${b.tone}`}
                disabled={busy || !batter}
                aria-label={`Record ${b.aria}`}
                onClick={() => tap(b.result)}
              >
                {b.label}
              </button>
            ))}
          </div>
        </>
      )}
      <button
        type="button"
        className="simple-btn simple-minus book-undo"
        disabled={busy || !lastPa}
        aria-label="Undo last play"
        onClick={() => onRun(() => api.undoBookPlay(game.id))}
      >
        {lastPa ? `Undo: ${lastPa.name} ${lastPa.notation || RESULT_SHORT[lastPa.result]}` : 'Undo last play'}
      </button>
    </div>
  );
}

function boxLine(pas: ScorebookPa[], id: string) {
  const mine = pas.filter((p) => p.batterId === id);
  const ab = mine.filter((p) => p.result !== 'walk' && p.result !== 'sac_fly').length;
  const hits = mine.filter((p) => ['single', 'double', 'triple', 'homer'].includes(p.result)).length;
  return {
    ab,
    r: mine.filter((p) => p.scored).length,
    h: hits,
    rbi: mine.reduce((sum, p) => sum + p.rbi, 0),
  };
}

/** The paper scorebook: one row per batter, one column per inning, a diamond for every plate appearance. */
export function ScorebookGrid({
  game,
  book,
  onEdit,
}: {
  game: Game;
  book: ScorebookView;
  /** Given when the viewer may fix plays; otherwise the grid is read-only. */
  onEdit?: (pa: ScorebookPa) => void;
}) {
  const [side, setSide] = useState<ScoreSide>(book.half === 'top' ? 'away' : 'home');
  const innings = Math.max(7, book.inning, ...book.pas.map((p) => p.inning));
  const lineup = (side === 'home' ? game.lineups?.home : game.lineups?.away)?.slots ?? [];
  const mine = book.pas.filter((p) => p.side === side);
  const order: Array<{ id: string; name: string; number: number | null }> = lineup.map((s) => ({ id: s.id, name: s.name, number: s.number }));
  for (const pa of mine) if (!order.some((o) => o.id === pa.batterId)) order.push({ id: pa.batterId, name: pa.name, number: null });
  const teamName = side === 'home' ? game.homeTeamName : game.awayTeamName;
  const line = (side === 'home' ? game.box?.homeLine : game.box?.awayLine) ?? [];
  const hits = side === 'home' ? book.homeHits : book.awayHits;
  const errors = side === 'home' ? book.homeErrors : book.awayErrors;
  const lob = side === 'home' ? book.homeLob : book.awayLob;

  return (
    <section className="scorebook-grid" aria-label="Scorebook">
      <div className="scoring-style" role="group" aria-label="Scorebook team">
        <button type="button" className={side === 'away' ? 'is-on' : ''} aria-pressed={side === 'away'} onClick={() => setSide('away')}>
          {game.awayTeamName}
        </button>
        <button type="button" className={side === 'home' ? 'is-on' : ''} aria-pressed={side === 'home'} onClick={() => setSide('home')}>
          {game.homeTeamName}
        </button>
      </div>
      <div className="sb-scroll">
        <table className="sb-table">
          <caption className="visually-hidden">{teamName} scorebook</caption>
          <thead>
            <tr>
              <th scope="col" className="sb-name">
                Batter
              </th>
              {Array.from({ length: innings }, (_, i) => (
                <th key={i} scope="col">
                  {i + 1}
                </th>
              ))}
              <th scope="col">AB</th>
              <th scope="col">R</th>
              <th scope="col">H</th>
              <th scope="col">RBI</th>
            </tr>
          </thead>
          <tbody>
            {order.map((player, index) => {
              const totals = boxLine(book.pas, player.id);
              return (
                <tr key={player.id}>
                  <th scope="row" className="sb-name">
                    <span className="sb-order">{index + 1}</span> {player.number != null ? `#${player.number} ` : ''}
                    {player.name}
                  </th>
                  {Array.from({ length: innings }, (_, i) => {
                    const cells = mine.filter((p) => p.batterId === player.id && p.inning === i + 1);
                    return (
                      <td key={i} className="sb-cell-td">
                        {cells.map((pa) => {
                          const inner = (
                            <>
                              <Diamond pa={pa} />
                              <span className="sb-res">{pa.notation || RESULT_SHORT[pa.result]}</span>
                              {pa.out && <span className="sb-out">{pa.outNumber}</span>}
                              {pa.rbi > 0 && <span className="sb-rbi">{pa.rbi > 1 ? `${pa.rbi}` : ''}•</span>}
                            </>
                          );
                          return onEdit ? (
                            <button
                              key={pa.id}
                              type="button"
                              className="sb-cell"
                              aria-label={`${pa.name}, inning ${pa.inning}: ${pa.text || RESULT_NAMES[pa.result]}. Fix this play`}
                              onClick={() => onEdit(pa)}
                            >
                              {inner}
                            </button>
                          ) : (
                            <span key={pa.id} className="sb-cell" aria-label={`${pa.name}, inning ${pa.inning}: ${pa.text || RESULT_NAMES[pa.result]}`}>
                              {inner}
                            </span>
                          );
                        })}
                      </td>
                    );
                  })}
                  <td>{totals.ab}</td>
                  <td>{totals.r}</td>
                  <td>{totals.h}</td>
                  <td>{totals.rbi}</td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row" className="sb-name">
                Runs
              </th>
              {Array.from({ length: innings }, (_, i) => (
                <td key={i}>{line[i] ?? 0}</td>
              ))}
              <td colSpan={4} />
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="sb-totals" aria-label="Team totals">
        {teamName}: {hits} H · {errors} E · {lob} LOB
      </p>
    </section>
  );
}
