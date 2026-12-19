import { useEffect, useState } from 'react';

/**
 * The original Oakdale league lives at the site root. Every other league lives
 * under /l/<slug>, with its API under /api/l/<slug>.
 */
const LEAGUE_PATH = /^\/l\/([a-z0-9]+(?:-[a-z0-9]+)*)(\/.*)?$/;

export function leagueSlugFromPath(pathname: string): string | null {
  const m = LEAGUE_PATH.exec(pathname);
  return m ? m[1] : null;
}

/** Page path without the /l/<slug> prefix ("/l/foo/teams" becomes "/teams"). */
export function stripLeaguePrefix(pathname: string): string {
  const m = LEAGUE_PATH.exec(pathname);
  if (!m) return pathname;
  return m[2] && m[2] !== '/' ? m[2] : '/';
}

/** Add the current league's prefix to an app path ("/teams" becomes "/l/foo/teams"). */
export function withLeaguePrefix(path: string, slug: string | null): string {
  if (!slug) return path;
  return path === '/' ? `/l/${slug}` : `/l/${slug}${path}`;
}

/** Point an API URL at the current league ("/api/teams" becomes "/api/l/foo/teams"). */
export function leagueApiUrl(url: string, slug: string | null): string {
  if (!slug || !url.startsWith('/api/')) return url;
  return `/api/l/${slug}/${url.slice('/api/'.length)}`;
}

export function currentLeagueSlug(): string | null {
  return typeof window === 'undefined' ? null : leagueSlugFromPath(window.location.pathname);
}

/** Current page path as the app sees it (league prefix removed). */
export function currentAppPath(): string {
  return stripLeaguePrefix(window.location.pathname);
}

export interface LeagueBrand {
  /** True for the original Oakdale league, whose wording stays as it was. */
  isDefault: boolean;
  /** League name for other leagues; null for Oakdale or while loading. */
  name: string | null;
}

/** Name of the league the page is showing, plus title and install-manifest wiring. */
export function useLeagueBrand(): LeagueBrand {
  const slug = currentLeagueSlug();
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    if (!slug) return;
    let cancelled = false;
    fetch(`/api/leagues/${slug}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { name?: string } | null) => {
        if (cancelled || !body?.name) return;
        setName(body.name);
        document.title = body.name;
        const link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
        if (link) link.href = `/api/l/${slug}/manifest.webmanifest`;
        const title = document.querySelector<HTMLMetaElement>('meta[name="apple-mobile-web-app-title"]');
        if (title) title.content = body.name.slice(0, 20);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [slug]);
  return { isDefault: !slug, name };
}

const LAST_LEAGUE_KEY = 'oakdale.lastLeague';
/** The original league lives at the site root and uses this slug. */
export const DEFAULT_LEAGUE = 'oakdale';

/** Where a league's pages live: Oakdale at the root, every other league under /l/<slug>. */
export function leagueHomePath(slug: string): string {
  return slug === DEFAULT_LEAGUE ? '/' : `/l/${slug}`;
}

/** Where the finder sends someone browsing a league. Oakdale needs a marker so the front page does not send them back to their own league. */
export function leagueBrowsePath(slug: string): string {
  return slug === DEFAULT_LEAGUE ? '/?open=1' : leagueHomePath(slug);
}

/** The league this device last used, so the front page can skip the finder. */
export function lastLeague(): string | null {
  try {
    const value = window.localStorage.getItem(LAST_LEAGUE_KEY);
    return value && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) ? value : null;
  } catch {
    return null;
  }
}

export function rememberLeague(slug: string): void {
  try {
    window.localStorage.setItem(LAST_LEAGUE_KEY, slug);
  } catch {
    /* private mode or storage blocked: the finder just shows again next time */
  }
}

/** Sent after the commissioner changes the league logo, so the page header shows the new one. */
export const LOGO_CHANGED_EVENT = 'league-logo-changed';

/** Sent after the commissioner changes the field address, so the home screen card updates. */
export const FIELD_ADDRESS_CHANGED_EVENT = 'league-field-address-changed';

/** A link that opens the address in the phone's map app or the browser map. */
export function directionsUrl(address: string): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;
}

/** The current league's public details, read straight from the league list (not through the league's own API). */
export async function fetchLeaguePublic(
  slug: string,
): Promise<{ name: string; logoUrl: string | null; fieldAddress: string | null } | null> {
  try {
    const res = await fetch(`/api/leagues/${encodeURIComponent(slug)}`);
    if (!res.ok) return null;
    const body = (await res.json()) as { name?: unknown; logoUrl?: unknown; fieldAddress?: unknown } | null;
    if (!body || typeof body.name !== 'string') return null;
    return {
      name: body.name,
      logoUrl: typeof body.logoUrl === 'string' ? body.logoUrl : null,
      fieldAddress: typeof body.fieldAddress === 'string' && body.fieldAddress ? body.fieldAddress : null,
    };
  } catch {
    return null;
  }
}

/** The logo of the league the page is showing, or null (show the letter). Updates when the logo changes. */
export function useLeagueLogoUrl(): string | null {
  const slug = currentLeagueSlug() ?? DEFAULT_LEAGUE;
  const [logoUrl, setLogoUrl] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    const load = () => {
      void fetchLeaguePublic(slug).then((league) => {
        if (!cancelled) setLogoUrl(league?.logoUrl ?? null);
      });
    };
    load();
    window.addEventListener(LOGO_CHANGED_EVENT, load);
    return () => {
      cancelled = true;
      window.removeEventListener(LOGO_CHANGED_EVENT, load);
    };
  }, [slug]);
  return logoUrl;
}
