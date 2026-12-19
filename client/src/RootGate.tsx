import { useEffect, useState, type ReactNode } from 'react';
import LeagueFinder from './LeagueFinder';
import { DEFAULT_LEAGUE, lastLeague, leagueHomePath, rememberLeague } from './league';

/**
 * Decides what the front page ("/") shows. Someone who has used a league before, or who is
 * already signed in to Oakdale, goes straight to it. Everyone else gets the league finder.
 * "/?find=1" always shows the finder (the Switch league link).
 */
export default function RootGate({ children }: { children: ReactNode }) {
  const [view, setView] = useState<'checking' | 'finder' | 'app'>('checking');

  useEffect(() => {
    if (new URLSearchParams(window.location.search).has('find')) {
      setView('finder');
      return;
    }
    const last = lastLeague();
    if (last && last !== DEFAULT_LEAGUE) {
      window.location.replace(leagueHomePath(last));
      return;
    }
    if (last === DEFAULT_LEAGUE) {
      setView('app');
      return;
    }
    // Nothing remembered: an Oakdale member who is already signed in should not see the finder.
    let cancelled = false;
    fetch('/api/auth/me', { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { user?: unknown } | null) => {
        if (cancelled) return;
        if (body?.user) {
          rememberLeague(DEFAULT_LEAGUE);
          setView('app');
        } else {
          setView('finder');
        }
      })
      // Offline: keep the app as it was rather than showing a finder that cannot search.
      .catch(() => !cancelled && setView('app'));
    return () => {
      cancelled = true;
    };
  }, []);

  if (view === 'checking') return null;
  return view === 'finder' ? <LeagueFinder /> : <>{children}</>;
}
