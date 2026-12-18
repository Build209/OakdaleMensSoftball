import { describe, expect, it } from 'vitest';
import { leagueApiUrl, leagueSlugFromPath, stripLeaguePrefix, withLeaguePrefix } from './league';

describe('league paths', () => {
  it('finds the league in a path and leaves the original league alone', () => {
    expect(leagueSlugFromPath('/l/friday-night/teams')).toBe('friday-night');
    expect(leagueSlugFromPath('/l/friday-night')).toBe('friday-night');
    expect(leagueSlugFromPath('/l/friday-night/')).toBe('friday-night');
    expect(leagueSlugFromPath('/teams')).toBeNull();
    expect(leagueSlugFromPath('/')).toBeNull();
    expect(leagueSlugFromPath('/leagues')).toBeNull();
    expect(leagueSlugFromPath('/l/Bad_Slug/teams')).toBeNull();
  });

  it('removes and adds the league prefix', () => {
    expect(stripLeaguePrefix('/l/friday-night/teams/abc')).toBe('/teams/abc');
    expect(stripLeaguePrefix('/l/friday-night')).toBe('/');
    expect(stripLeaguePrefix('/teams')).toBe('/teams');
    expect(withLeaguePrefix('/teams', 'friday-night')).toBe('/l/friday-night/teams');
    expect(withLeaguePrefix('/', 'friday-night')).toBe('/l/friday-night');
    expect(withLeaguePrefix('/teams', null)).toBe('/teams');
    expect(withLeaguePrefix('/', null)).toBe('/');
  });

  it('points API calls at the right league', () => {
    expect(leagueApiUrl('/api/teams', 'friday-night')).toBe('/api/l/friday-night/teams');
    expect(leagueApiUrl('/api/auth/login', 'friday-night')).toBe('/api/l/friday-night/auth/login');
    expect(leagueApiUrl('/api/teams', null)).toBe('/api/teams');
    expect(leagueApiUrl('/other', 'friday-night')).toBe('/other');
  });
});
