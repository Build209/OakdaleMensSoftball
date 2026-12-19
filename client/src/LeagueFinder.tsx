import { useEffect, useState, type FormEvent } from 'react';
import { api, type LeagueSummary } from './api';
import { leagueHomePath, rememberLeague } from './league';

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
    if (term.length < 2) {
      setResults(null);
      setFailed(false);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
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
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [term]);

  function choose(league: LeagueSummary) {
    rememberLeague(league.slug);
    window.location.assign(leagueHomePath(league.slug));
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
      <p className="muted-copy">Search by league name. Once you pick one, you will see its schedule, standings and teams.</p>
      <form onSubmit={onSubmit} role="search">
        <label>
          League name
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Start typing a league name"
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
              </button>
            </li>
          ))}
        </ul>
      )}
      {results && results.length === 0 && !failed && (
        <p className="muted-copy">No league found with that name. Check the spelling, or ask your commissioner for the exact name.</p>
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
