import type { LeagueSummary } from './api';

export interface Position {
  lat: number;
  lng: number;
}

const EARTH_RADIUS_MILES = 3958.8;

/** Straight-line distance between two points on the map, in miles. */
export function distanceMiles(a: Position, b: Position): number {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_MILES * Math.asin(Math.min(1, Math.sqrt(h)));
}

export interface NearLeague {
  league: LeagueSummary;
  /** Miles from the person, or null when the league's city could not be placed on the map. */
  miles: number | null;
}

/**
 * Leagues nearest first. Leagues whose city could not be placed come last, still A to Z,
 * so nobody disappears from the list just because we could not find their city.
 */
export function sortNearest(leagues: LeagueSummary[], from: Position): NearLeague[] {
  const withDistance = leagues.map((league) => ({
    league,
    miles:
      typeof league.lat === 'number' && typeof league.lng === 'number'
        ? distanceMiles(from, { lat: league.lat, lng: league.lng })
        : null,
  }));
  return withDistance.sort((a, b) => {
    if (a.miles === null && b.miles === null) return a.league.name.localeCompare(b.league.name);
    if (a.miles === null) return 1;
    if (b.miles === null) return -1;
    return a.miles - b.miles || a.league.name.localeCompare(b.league.name);
  });
}

/** "Under 1 mi", "7 mi" or "120 mi": rounded so it never pretends to be exact. */
export function formatMiles(miles: number): string {
  if (miles < 1) return 'Under 1 mi';
  return `${Math.round(miles)} mi`;
}
