import cities from './usCities.json';

const BY_STATE = cities as unknown as Record<string, Record<string, [number, number]>>;

/** Same simplification the city list was built with: "St. Mary's" and "Saint Marys" match. */
function normalize(name: string): string {
  return name
    .toLowerCase()
    .replace(/\bsaint\b/g, 'st')
    .replace(/\bmount\b/g, 'mt')
    .replace(/\bfort\b/g, 'ft')
    .replace(/[^a-z0-9]+/g, '');
}

export interface Coordinates {
  lat: number;
  lng: number;
}

/**
 * Where a US city is, from the city and two-letter state a commissioner already
 * enters. City level only (never an address). Null when the city is not in the list.
 */
export function cityCoordinates(city: string | null | undefined, state: string | null | undefined): Coordinates | null {
  const code = (state ?? '').trim().toUpperCase();
  const table = BY_STATE[code];
  if (!table || !city) return null;
  const cleaned = city.replace(/,.*$/, '').trim();
  const hit = table[normalize(cleaned)];
  return hit ? { lat: hit[0], lng: hit[1] } : null;
}
