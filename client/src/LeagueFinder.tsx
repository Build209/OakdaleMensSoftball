import { useEffect, useState, type FormEvent } from 'react';
import { api, type LeagueSummary } from './api';
import { leagueBrowsePath } from './league';

/** The front page for someone with no league yet: search, pick, and only then see league pages. */
export default function LeagueFinder() {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<LeagueSummary[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [signupOpen, setSignupOpen] = useState(false);

  useEffect(() => {
    api
      .getPlatform()
      .then((p) => setSignupOpen(p.signupOpen))
      .catch(() => undefined);
  }, []);

  const term = query.trim();
  useEffect(() => {
    let cancelled = false;
    // The full A-Z list loads straight away; typing narrows it after a short pause.
    const timer = window.setTimeout(
      () => {
        api
          .searchLeagues(term)
          .then((found) => {
            if (cancelled) return;
            setResults(found);
            setFailed(false);
          })
          .catch(() => {
            if (!cancelled) setFailed(true);
          });
      },
      term ? 250 : 0,
    );
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [term]);

  // Opening a league is only browsing it. It becomes "yours" when you sign in or join there.
  function choose(league: LeagueSummary) {
    window.location.assign(leagueBrowsePath(league.slug));
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (results && results.length === 1) choose(results[0]);
  }

  return (
    <div className="league-finder-page">
      <main className="league-finder">
        <img className="league-finder-logo" src="/app-icon.svg" alt="" width="56" height="56" />
        <h1>Find your league</h1>
        <p className="muted-copy">
          Pick your league from the list, or search by name. Once you pick one, you will see its schedule, standings and
          teams.
        </p>
        <form onSubmit={onSubmit} role="search">
          <label>
            Search leagues
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search leagues"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              autoFocus
            />
          </label>
        </form>
        {failed && <p className="error">Could not search right now. Check your connection and try again.</p>}
        {results && results.length > 0 && (
          <ul className="league-finder-results">
            {results.map((league) => (
              <li key={league.slug}>
                <button type="button" onClick={() => choose(league)}>
                  {league.name}
                {(league.city || league.state) && (
                  <small>{[league.city, league.state].filter(Boolean).join(', ')}</small>
                )}
                </button>
              </li>
            ))}
          </ul>
        )}
        {results && results.length === 0 && !failed && (
          <p className="muted-copy">
            {term
              ? 'No league found with that name. Check the spelling, or ask your commissioner for the exact name.'
              : 'No leagues yet.'}
          </p>
        )}
        {signupOpen && (
          <p className="league-finder-start">
            Running a league? <a href="/leagues">Start one</a>
          </p>
        )}
      </main>
    </div>
  );
}
