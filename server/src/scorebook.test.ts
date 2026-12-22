import { describe, expect, it } from 'vitest';
import { completeInput, defaultMoves, describePlay, replay, ScorebookError } from './scorebook.js';
import type { BookEvent, BookPlayInput } from './scorebook.js';

const TEAMS = { away: 'A', home: 'H' };

/** Builds a game from plays, filling in the usual runner movement from the bases at that moment. */
function game(plays: Array<BookPlayInput & { who?: string }>) {
  const events: BookEvent[] = [];
  for (const play of plays) {
    const { pas, state } = replay(events, TEAMS);
    void pas;
    const side = state.half === 'top' ? 'away' : 'home';
    const done = completeInput(play, state.bases);
    events.push({
      ...play,
      ...done,
      id: events.length + 1,
      batterId: play.who ?? `${side}-${events.length + 1}`,
      teamId: TEAMS[side],
    });
  }
  return { events, ...replay(events, TEAMS) };
}

describe('scorebook replay', () => {
  it('starts empty in the top of the first', () => {
    const { state } = game([]);
    expect(state).toMatchObject({ inning: 1, half: 'top', outs: 0, bases: [null, null, null] });
  });

  it('three outs end the half-inning and bases clear', () => {
    const { state, pas } = game([{ result: 'single' }, { result: 'strikeout' }, { result: 'out' }, { result: 'out' }]);
    expect(state).toMatchObject({ inning: 1, half: 'bottom', outs: 0, bases: [null, null, null] });
    expect(state.awayLob).toBe(1);
    expect(pas[0].reached).toBe(1);
    expect(pas[3].outNumber).toBe(3);
  });

  it('a home run clears the bases and scores everybody, with RBIs', () => {
    const { state, pas } = game([{ result: 'single' }, { result: 'walk' }, { result: 'homer' }]);
    expect(state.awayLine[0]).toBe(3);
    expect(pas[2].rbi).toBe(3);
    expect(pas[2].scored).toBe(true);
    expect(pas[0].scored).toBe(true);
    expect(state.awayHits).toBe(2);
    expect(state.bases).toEqual([null, null, null]);
  });

  it('a walk only forces the runners behind it', () => {
    expect(defaultMoves('walk', [null, 'x', null])).toEqual([]);
    expect(defaultMoves('walk', ['x', null, 'z'])).toEqual([{ from: 1, to: 2 }]);
    expect(defaultMoves('walk', ['x', 'y', 'z'])).toEqual([
      { from: 1, to: 2 },
      { from: 2, to: 3 },
      { from: 3, to: 'score' },
    ]);
    const { state, pas } = game([{ result: 'single' }, { result: 'single' }, { result: 'single' }, { result: 'walk' }]);
    expect(state.awayLine[0]).toBe(1);
    expect(pas[3].rbi).toBe(1);
  });

  it('runs score on hits by default and a double puts a first-base runner on third', () => {
    expect(defaultMoves('double', ['x', null, null])).toEqual([{ from: 1, to: 3 }]);
    const { state } = game([{ result: 'single' }, { result: 'double' }]);
    expect(state.bases).toEqual([null, 2, 1]);
  });

  it('errors score runs without RBIs, and charge the other team', () => {
    const { state, pas } = game([{ result: 'triple' }, { result: 'error' }]);
    expect(state.awayLine[0]).toBe(1);
    expect(pas[1].rbi).toBe(0);
    expect(state.homeErrors).toBe(1);
    expect(state.awayErrors).toBe(0);
    expect(state.awayHits).toBe(1);
  });

  it('a sacrifice fly scores the runner from third and is an out with an RBI', () => {
    const { state, pas } = game([{ result: 'triple' }, { result: 'sac_fly' }]);
    expect(state.awayLine[0]).toBe(1);
    expect(state.outs).toBe(1);
    expect(pas[1].rbi).toBe(1);
  });

  it('a double play is two outs and no RBI', () => {
    const { state, pas } = game([{ result: 'single' }, { result: 'double_play' }]);
    expect(state.outs).toBe(2);
    expect(state.bases).toEqual([null, null, null]);
    expect(pas[1].rbi).toBe(0);
    expect(pas[0].out).toBe(true);
  });

  it('a fielder\'s choice puts the lead forced runner out and the batter on first', () => {
    const { state, pas } = game([{ result: 'single' }, { result: 'fielders_choice' }]);
    expect(state.outs).toBe(1);
    expect(state.bases[0]).toBe(2);
    expect(pas[0].out).toBe(true);
    expect(pas[1].reached).toBe(1);
  });

  it('the home team bats in the bottom and the inning counter moves on after it', () => {
    const { state } = game([
      { result: 'out' }, { result: 'out' }, { result: 'out' },
      { result: 'homer' }, { result: 'out' }, { result: 'out' }, { result: 'out' },
    ]);
    expect(state).toMatchObject({ inning: 2, half: 'top' });
    expect(state.homeLine).toEqual([1]);
    expect(state.awayLine).toEqual([]);
    expect(state.homeHits).toBe(1);
    expect(state.homePas).toBe(4);
    expect(state.awayPas).toBe(3);
  });

  it('counts a run that scores on the play for the third out when the scorer says so', () => {
    const { state } = game([
      { result: 'triple' },
      { result: 'out', moves: [{ from: 3, to: 'score' }] },
      { result: 'out' },
      { result: 'out' },
    ]);
    expect(state.awayLine[0]).toBe(1);
    expect(state.half).toBe('bottom');
  });

  it('a runner moved later shows the whole trip on their own at-bat', () => {
    const { pas } = game([
      { result: 'single' },
      { result: 'single' },
      { result: 'out', moves: [{ from: 1, to: 3 }, { from: 2, to: 'score' }] },
    ]);
    expect(pas[0].reached).toBe(4);
    expect(pas[0].scored).toBe(true);
    expect(pas[1].reached).toBe(3);
    expect(pas[1].scored).toBe(false);
  });
});

describe('scorebook rules', () => {
  const play = (plays: Array<BookPlayInput>) => () => game(plays);

  it('refuses a runner who is not on base', () => {
    expect(play([{ result: 'out', moves: [{ from: 2, to: 3 }] }])).toThrow(ScorebookError);
  });
  it('refuses two runners on one base', () => {
    expect(play([{ result: 'single' }, { result: 'single', moves: [{ from: 1, to: 1 }] }])).toThrow(/two runners/);
  });
  it('refuses a fourth out', () => {
    expect(
      play([{ result: 'out' }, { result: 'single' }, { result: 'single' }, { result: 'double_play', moves: [{ from: 1, to: 'out' }, { from: 2, to: 'out' }] }]),
    ).toThrow(/three outs/);
  });
  it('refuses a runner going backwards', () => {
    expect(play([{ result: 'double' }, { result: 'out', moves: [{ from: 2, to: 1 }] }])).toThrow(/lower base/);
  });
  it('refuses results that do not match what happened to the batter', () => {
    expect(play([{ result: 'strikeout', batterTo: 1 }])).toThrow(/out on this play/);
    expect(play([{ result: 'double', batterTo: 1 }])).toThrow(/second base/);
    expect(play([{ result: 'walk', batterTo: 'out' }])).toThrow(/reaches base/);
    expect(play([{ result: 'homer', batterTo: 2 }])).toThrow(/scores/);
  });
  it('limits RBIs to the runs that scored', () => {
    expect(play([{ result: 'single', rbi: 1 }])).toThrow(/RBIs/);
    const { pas } = game([{ result: 'single' }, { result: 'single', rbi: 0 }, { result: 'homer' }]);
    expect(pas[2].rbi).toBe(3);
    expect(pas[1].rbi).toBe(0);
  });
  it('rejects nonsense input', () => {
    expect(() => completeInput({ result: 'bunt' as never }, [])).toThrow(ScorebookError);
    expect(() => completeInput({ result: 'single', errors: 9 }, [])).toThrow(/Errors/);
    expect(() => completeInput({ result: 'single', moves: [{ from: 7 as never, to: 1 }] }, [])).toThrow(/not valid/);
    expect(() => completeInput({ result: 'single', batterTo: 'x' as never }, [])).toThrow(ScorebookError);
  });
  it('notices when an edit would shift later plays to the other team', () => {
    const { events } = game([{ result: 'out' }, { result: 'out' }, { result: 'out' }, { result: 'single' }]);
    // The first play was changed so the half-inning no longer ends after three outs.
    const edited = events.map((e) => (e.id === 1 ? { ...e, result: 'single' as const, batterTo: 1 as const, moves: [] } : e));
    expect(() => replay(edited, TEAMS)).toThrow(/other team/);
  });
});

describe('plain-words plays', () => {
  it('turns fielders into scorebook shorthand and plain words', () => {
    expect(describePlay('out', [6, 3], 'ground')).toEqual({ notation: '6-3', text: 'Grounded out, shortstop to first base' });
    expect(describePlay('out', [4, 6, 3], null).notation).toBe('4-6-3');
    expect(describePlay('out', [3], null)).toEqual({ notation: '3U', text: 'Grounded out, first base unassisted' });
    expect(describePlay('out', [8], null)).toEqual({ notation: 'F8', text: 'Flew out to center field' });
    expect(describePlay('out', [5], 'line')).toEqual({ notation: 'L5', text: 'Lined out to third base' });
    expect(describePlay('out', [], null)).toEqual({ notation: 'Out', text: 'Out' });
    expect(describePlay('double_play', [6, 4, 3], null).text).toBe('Double play, shortstop to second base to first base');
    expect(describePlay('single', [7], null)).toEqual({ notation: '1B', text: 'Single to left field' });
    expect(describePlay('strikeout', [], null)).toEqual({ notation: 'K', text: 'Struck out' });
  });

  it('rejects bad positions and ignores fielders on a walk', () => {
    expect(() => completeInput({ result: 'out', fielders: [0] }, [null, null, null])).toThrow(ScorebookError);
    expect(() => completeInput({ result: 'out', fielders: [6], ball: 'bunt' as never }, [null, null, null])).toThrow(ScorebookError);
    expect(completeInput({ result: 'walk', fielders: [6] }, [null, null, null]).fielders).toEqual([]);
  });
});
