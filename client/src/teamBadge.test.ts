import { describe, expect, it } from 'vitest';
import { teamInitials } from './App';

describe('teamInitials', () => {
  it('uses the first letters of the first two meaningful words', () => {
    expect(teamInitials('Camp Boys')).toBe('CB');
    expect(teamInitials('Here 4 Beer')).toBe('HB');
    expect(teamInitials('Nothin but Dingers')).toBe('ND');
    expect(teamInitials('Sig & Twisted')).toBe('ST');
  });

  it('handles one-word and odd names', () => {
    expect(teamInitials('Moonlighters')).toBe('MO');
    expect(teamInitials('  ')).toBe('?');
    expect(teamInitials('49ers')).toBe('49');
  });
});
