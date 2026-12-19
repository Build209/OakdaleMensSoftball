import { describe, expect, it } from 'vitest';
import { spreadPins } from './mapPins';

const league = (slug: string, lat: number | null, lng: number | null) => ({
  slug,
  name: slug.toUpperCase(),
  city: 'X',
  state: 'CA',
  lat,
  lng,
});

describe('spreadPins', () => {
  it('puts a lone league right on its city', () => {
    const pins = spreadPins([league('a', 37.77, -120.85)]);
    expect(pins).toHaveLength(1);
    expect(pins[0].lat).toBe(37.77);
    expect(pins[0].lng).toBe(-120.85);
  });

  it('gives every league in one city its own pin, close together', () => {
    const pins = spreadPins([league('a', 37.64, -121), league('b', 37.64, -121), league('c', 37.64, -121)]);
    expect(pins).toHaveLength(3);
    expect(new Set(pins.map((p) => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`)).size).toBe(3);
    for (const p of pins) {
      expect(Math.abs(p.lat - 37.64)).toBeLessThan(0.03);
      expect(Math.abs(p.lng - -121)).toBeLessThan(0.03);
    }
  });

  it('keeps different cities apart and leaves out leagues with no position', () => {
    const pins = spreadPins([league('a', 37.77, -120.85), league('b', 37.96, -121.29), league('c', null, null)]);
    expect(pins.map((p) => p.league.slug).sort()).toEqual(['a', 'b']);
    expect(pins.find((p) => p.league.slug === 'a')!.lat).toBe(37.77);
  });

  it('places the same pins in the same spots every time', () => {
    const input = [league('b', 37.64, -121), league('a', 37.64, -121)];
    expect(spreadPins(input)).toEqual(spreadPins([...input].reverse()));
  });
});
