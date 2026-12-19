import type { LeagueSummary } from './api';

export interface Pin {
  league: LeagueSummary;
  lat: number;
  lng: number;
}

/** About 1.2 km. Enough to see separate pins at city zoom, close enough to read as "same city". */
const RING_DEGREES = 0.011;

/**
 * One generic pin per league, dropped on its city. Leagues in the same city sit
 * in a small ring around the city's spot so the number of pins shows how many
 * leagues play there. A lone league sits right on the city.
 */
export function spreadPins(leagues: LeagueSummary[]): Pin[] {
  const groups = new Map<string, LeagueSummary[]>();
  for (const league of leagues) {
    if (typeof league.lat !== 'number' || typeof league.lng !== 'number') continue;
    const key = `${league.lat.toFixed(2)},${league.lng.toFixed(2)}`;
    groups.set(key, [...(groups.get(key) ?? []), league]);
  }
  const pins: Pin[] = [];
  for (const group of groups.values()) {
    const sorted = [...group].sort((a, b) => a.name.localeCompare(b.name));
    const { lat, lng } = sorted[0] as Required<Pick<LeagueSummary, 'lat' | 'lng'>> as { lat: number; lng: number };
    if (sorted.length === 1) {
      pins.push({ league: sorted[0], lat, lng });
      continue;
    }
    // More leagues need a wider ring so pins do not stack.
    const radius = RING_DEGREES * Math.max(1, Math.sqrt(sorted.length / 3));
    sorted.forEach((league, i) => {
      const angle = -Math.PI / 2 + (2 * Math.PI * i) / sorted.length;
      pins.push({
        league,
        lat: lat + radius * Math.sin(angle),
        // Longitude degrees are shorter away from the equator; keep the ring round.
        lng: lng + (radius * Math.cos(angle)) / Math.max(0.2, Math.cos((lat * Math.PI) / 180)),
      });
    });
  }
  return pins;
}
