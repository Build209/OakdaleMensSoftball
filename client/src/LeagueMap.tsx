import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { LeagueSummary } from './api';
import { avatarColor, avatarLetter } from './LeagueAvatar';
import { spreadPins } from './mapPins';
import { distanceMiles, type Position } from './nearMe';

const PIN_SVG =
  '<svg viewBox="0 0 24 32" width="26" height="34" aria-hidden="true"><path d="M12 0C5.4 0 0 5.2 0 11.7 0 20 12 32 12 32s12-12 12-20.3C24 5.2 18.6 0 12 0z" fill="#1d5c36" stroke="#fff" stroke-width="1.5"/><circle cx="12" cy="11.5" r="4.5" fill="#fff"/></svg>';

/** The league's logo, or its first letter on a colored circle, built as plain page elements for the popup. */
function popupAvatar(league: LeagueSummary): HTMLElement {
  const letter = () => {
    const span = document.createElement('span');
    span.className = 'league-avatar league-avatar-letter';
    span.setAttribute('aria-hidden', 'true');
    span.style.cssText = `width:36px;height:36px;font-size:18px;background:${avatarColor(league.name)}`;
    span.textContent = avatarLetter(league.name);
    return span;
  };
  if (!league.logoUrl) return letter();
  const img = document.createElement('img');
  img.className = 'league-avatar';
  img.alt = '';
  img.style.cssText = 'width:36px;height:36px';
  img.src = league.logoUrl;
  img.addEventListener('error', () => img.replaceWith(letter()));
  return img;
}

/** How many of the nearest leagues to keep in view when the map is centered on the person. */
const NEAREST_IN_VIEW = 3;

/** A map with one generic pin per league, dropped on its city. `me` adds a "you are here" dot. */
export default function LeagueMap({
  leagues,
  onOpen,
  me,
}: {
  leagues: LeagueSummary[];
  onOpen: (league: LeagueSummary) => void;
  me?: Position | null;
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
      const head = document.createElement('div');
      head.className = 'league-pin-popup-head';
      const title = document.createElement('strong');
      title.textContent = pin.league.name;
      const place = document.createElement('div');
      place.textContent = [pin.league.city, pin.league.state].filter(Boolean).join(', ');
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = 'View league';
      button.addEventListener('click', () => open.current(pin.league));
      const text = document.createElement('div');
      text.append(title, place);
      if (pin.league.fieldAddress) {
        const field = document.createElement('div');
        field.className = 'league-pin-popup-field';
        field.textContent = `Plays at ${pin.league.fieldAddress}`;
        text.append(field);
      }
      head.append(popupAvatar(pin.league), text);
      popup.append(head, button);
      L.marker([pin.lat, pin.lng], { icon, title: pin.league.name, alt: pin.league.name }).bindPopup(popup).addTo(group);
    }
    // With a location, show the person and the nearest few leagues; otherwise show every league.
    let view: Array<[number, number]> = pins.map((p) => [p.lat, p.lng]);
    if (me) {
      const nearest = [...pins]
        .sort((a, b) => distanceMiles(me, a) - distanceMiles(me, b))
        .slice(0, NEAREST_IN_VIEW)
        .map((p) => [p.lat, p.lng] as [number, number]);
      view = [[me.lat, me.lng], ...nearest];
      L.circleMarker([me.lat, me.lng], {
        radius: 8,
        color: '#ffffff',
        weight: 3,
        fillColor: '#1a73e8',
        fillOpacity: 1,
      })
        .bindTooltip('You are here')
        .addTo(group);
    }
    if (view.length > 0) m.fitBounds(L.latLngBounds(view), { padding: [30, 30], maxZoom: 11 });
  }, [leagues, me]);

  return <div ref={host} className="league-map" role="region" aria-label="Map of leagues" />;
}
