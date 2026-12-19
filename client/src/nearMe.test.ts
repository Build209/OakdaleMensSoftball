import { describe, expect, it } from 'vitest';
import type { LeagueSummary } from './api';
import { distanceMiles, formatMiles, sortNearest } from './nearMe';

const league = (slug: string, name: string, lat?: number, lng?: number): LeagueSummary => ({
  slug,
  name,
  lat: lat ?? null,
  lng: lng ?? null,
});

const OAKDALE = { lat: 37.77, lng: -120.85 };

describe('distanceMiles', () => {
  it('is zero for the same place and symmetric', () => {
    const modesto = { lat: 37.64, lng: -120.99 };
    expect(distanceMiles(OAKDALE, OAKDALE)).toBe(0);
    expect(distanceMiles(OAKDALE, modesto)).toBeCloseTo(distanceMiles(modesto, OAKDALE), 6);
  });

  it('gets a known distance about right (Oakdale to Stockton is roughly 30 miles)', () => {
    const stockton = { lat: 37.96, lng: -121.29 };
    const miles = distanceMiles(OAKDALE, stockton);
    expect(miles).toBeGreaterThan(25);
    expect(miles).toBeLessThan(35);
  });
});

describe('sortNearest', () => {
  it('puts the closest league first and unplaced leagues last, A to Z', () => {
    const leagues = [
      league('far', 'Far League', 34.05, -118.24),
      league('zed', 'Zed Unplaced'),
      league('near', 'Near League', 37.64, -120.99),
      league('abe', 'Abe Unplaced'),
    ];
    const sorted = sortNearest(leagues, OAKDALE).map((n) => n.league.slug);
    expect(sorted).toEqual(['near', 'far', 'abe', 'zed']);
  });

  it('does not change the list it was given', () => {
    const leagues = [league('b', 'B', 40, -120), league('a', 'A', 37.7, -120.8)];
    sortNearest(leagues, OAKDALE);
    expect(leagues.map((l) => l.slug)).toEqual(['b', 'a']);
  });
});

describe('formatMiles', () => {
  it('rounds so it does not pretend to be exact', () => {
    expect(formatMiles(0.4)).toBe('Under 1 mi');
    expect(formatMiles(7.4)).toBe('7 mi');
    expect(formatMiles(119.6)).toBe('120 mi');
  });
});
