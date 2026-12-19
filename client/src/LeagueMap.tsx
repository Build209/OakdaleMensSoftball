import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { LeagueSummary } from './api';
import { spreadPins } from './mapPins';

const PIN_SVG =
  '<svg viewBox="0 0 24 32" width="26" height="34" aria-hidden="true"><path d="M12 0C5.4 0 0 5.2 0 11.7 0 20 12 32 12 32s12-12 12-20.3C24 5.2 18.6 0 12 0z" fill="#1d5c36" stroke="#fff" stroke-width="1.5"/><circle cx="12" cy="11.5" r="4.5" fill="#fff"/></svg>';

/** A map with one generic pin per league, dropped on its city. */
export default function LeagueMap({
  leagues,
  onOpen,
}: {
  leagues: LeagueSummary[];
  onOpen: (league: LeagueSummary) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const open = useRef(onOpen);
  open.current = onOpen;

  useEffect(() => {
    if (!host.current) return;
    const m = L.map(host.current, { scrollWheelZoom: false, worldCopyJump: true }).setView([39.5, -98.35], 4);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 18,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(m);
    layer.current = L.layerGroup().addTo(m);
    map.current = m;
    return () => {
      m.remove();
      map.current = null;
      layer.current = null;
    };
  }, []);

  useEffect(() => {
    const m = map.current;
    const group = layer.current;
    if (!m || !group) return;
    group.clearLayers();
    const pins = spreadPins(leagues);
    const icon = L.divIcon({ html: PIN_SVG, className: 'league-pin', iconSize: [26, 34], iconAnchor: [13, 34], popupAnchor: [0, -30] });
    for (const pin of pins) {
      const popup = document.createElement('div');
      popup.className = 'league-pin-popup';
      const title = document.createElement('strong');
      title.textContent = pin.league.name;
      const place = document.createElement('div');
      place.textContent = [pin.league.city, pin.league.state].filter(Boolean).join(', ');
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = 'View league';
      button.addEventListener('click', () => open.current(pin.league));
      popup.append(title, place, button);
      L.marker([pin.lat, pin.lng], { icon, title: pin.league.name, alt: pin.league.name }).bindPopup(popup).addTo(group);
    }
    if (pins.length > 0) {
      m.fitBounds(L.latLngBounds(pins.map((p) => [p.lat, p.lng] as [number, number])), { padding: [30, 30], maxZoom: 11 });
    }
  }, [leagues]);

  return <div ref={host} className="league-map" role="region" aria-label="Map of leagues" />;
}
