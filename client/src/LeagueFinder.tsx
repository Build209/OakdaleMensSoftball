import { lazy, Suspense, useEffect, useState, type FormEvent } from 'react';
import { api, type LeagueSummary } from './api';
import { AuthModal } from './App';
import { useOptionalAuth } from './auth';
import LeagueAvatar from './LeagueAvatar';
import { leagueBrowsePath } from './league';
import { formatMiles, sortNearest, type Position } from './nearMe';

const WELCOME_MAX = 600;
const LeagueMap = lazy(() => import('./LeagueMap'));

/** The front page for someone with no league yet: welcome, find a league, or start one. */
export default function LeagueFinder() {
  const auth = useOptionalAuth();
  const signedInUser = auth?.user ?? null;
  const [authOpen, setAuthOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<LeagueSummary[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [welcome, setWelcome] = useState<string | null>(null);
  const [owner, setOwner] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [view, setView] = useState<'list' | 'map'>('list');
  // Where the person is, kept only in this page. It is never sent to the server or saved.
  const [me, setMe] = useState<Position | null>(null);
  const [locating, setLocating] = useState(false);
  const [locationNote, setLocationNote] = useState<string | null>(null);
  const canLocate = typeof navigator !== 'undefined' && Boolean(navigator.geolocation);

  useEffect(() => {
    api
      .getPlatform()
      .then((p) => {
        setWelcome(p.welcome ?? '');
        setOwner(Boolean(p.owner));
      })
      .catch(() => setWelcome(''));
    // Signing in or out changes whether this person is the platform owner.
  }, [signedInUser?.id]);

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

  // The phone asks for permission only now, when "Near me" is tapped.
  function findNearMe() {
    if (!canLocate) return;
    setLocating(true);
    setLocationNote(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setMe({ lat: pos.coords.latitude, lng: pos.coords.longitude });
        setLocating(false);
      },
      (err) => {
        setLocating(false);
        setLocationNote(
          err.code === 1
            ? 'Location is turned off for this app. You can still search by city or state, or turn location on in your phone settings.'
            : 'We could not find your location right now. You can still search by city or state.',
        );
      },
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 600000 },
    );
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (results && results.length === 1) choose(results[0]);
  }

  async function saveWelcome(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setSaveError(null);
    try {
      const res = await api.updateWelcome(draft);
      setWelcome(res.welcome);
      setEditing(false);
    } catch (err) {
      setSaveError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="league-finder-page">
      {auth && (
        <div className="league-finder-top">
          {signedInUser ? (
            <>
              <a className="league-finder-open" href="/?open=1">
                Open Oakdale
              </a>
              <button type="button" className="league-finder-signin" onClick={() => void auth.logout()}>
                Sign out
              </button>
            </>
          ) : (
            <button type="button" className="league-finder-signin" onClick={() => setAuthOpen(true)}>
              Sign in
            </button>
          )}
        </div>
      )}
      {authOpen && auth && (
        <AuthModal onClose={() => setAuthOpen(false)} initialMode="login" loginOnly leagueName="Oakdale Mens Softball League" />
      )}
      <main className="league-finder">
        <img className="league-finder-logo" src="/logo-mark.svg" alt="Hometown League" width="132" height="132" />

        {editing ? (
          <form className="league-finder-welcome-edit" onSubmit={saveWelcome}>
            <label>
              Welcome message
              <textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                maxLength={WELCOME_MAX}
                rows={5}
                autoFocus
              />
            </label>
            <p className="muted-copy">
              {draft.length}/{WELCOME_MAX}. Leave it empty to use the standard welcome.
            </p>
            <div className="league-finder-welcome-actions">
              <button type="submit" disabled={saving}>
                {saving ? 'Saving…' : 'Save welcome'}
              </button>
              <button type="button" onClick={() => setEditing(false)} disabled={saving}>
                Cancel
              </button>
            </div>
            {saveError && <p className="error">{saveError}</p>}
          </form>
        ) : (
          <>
            {welcome && <p className="league-finder-welcome">{welcome}</p>}
            {owner && (
              <p>
                <button
                  type="button"
                  className="league-finder-edit"
                  onClick={() => {
                    setDraft(welcome ?? '');
                    setSaveError(null);
                    setEditing(true);
                  }}
                >
                  Edit welcome message
                </button>
              </p>
            )}
          </>
        )}

        <h1>Find your league</h1>
        <form onSubmit={onSubmit} role="search">
          <label>
            Search leagues
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Name, city or state"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
            />
          </label>
        </form>
        {failed && <p className="error">Could not search right now. Check your connection and try again.</p>}
        {results && results.length > 0 && (
          <div className="league-finder-tools">
            <div className="league-finder-views" role="group" aria-label="How to show leagues">
              <button type="button" aria-pressed={view === 'list'} onClick={() => setView('list')}>
                List
              </button>
              <button type="button" aria-pressed={view === 'map'} onClick={() => setView('map')}>
                Map
              </button>
            </div>
            {canLocate && (
              <button
                type="button"
                className="league-finder-near"
                disabled={locating}
                onClick={() => (me ? setMe(null) : findNearMe())}
              >
                {locating ? 'Finding you…' : me ? 'Show A to Z' : 'Near me'}
              </button>
            )}
          </div>
        )}
        {locationNote && (
          <p className="muted-copy" role="status">
            {locationNote}
          </p>
        )}
        {me && (
          <p className="muted-copy">
            Nearest leagues first. Your location stays on this device; we do not send it or save it.
          </p>
        )}
        {results && results.length > 0 && view === 'map' && (
          <>
            <Suspense fallback={<p className="muted-copy">Loading map…</p>}>
              <LeagueMap leagues={results} onOpen={choose} me={me} />
            </Suspense>
            {results.some((l) => typeof l.lat !== 'number') && (
              <p className="muted-copy">
                Leagues whose city we could not place are only in the list: switch to List to see every league.
              </p>
            )}
          </>
        )}
        {results && results.length > 0 && view === 'list' && (
          <ul className="league-finder-results">
            {(me ? sortNearest(results, me) : results.map((league) => ({ league, miles: null }))).map(
              ({ league, miles }) => (
                <li key={league.slug}>
                  <button type="button" onClick={() => choose(league)}>
                    <LeagueAvatar name={league.name} logoUrl={league.logoUrl} size={36} />
                    <span className="league-finder-result-text">
                      {league.name}
                      {(league.city || league.state) && (
                        <small>{[league.city, league.state].filter(Boolean).join(', ')}</small>
                      )}
                    </span>
                    {miles !== null && <span className="league-finder-miles">{formatMiles(miles)}</span>}
                  </button>
                </li>
              ),
            )}
          </ul>
        )}
        {results && results.length === 0 && !failed && (
          <p className="muted-copy">
            {term
              ? 'No league found with that name. Check the spelling, or ask your commissioner for the exact name.'
              : 'No leagues yet.'}
          </p>
        )}

        <section className="league-finder-start" aria-labelledby="run-league">
          <h2 id="run-league">Don't see your local league? Create one here!</h2>
          <p className="muted-copy">See what you get when you put your league on the app.</p>
          <a className="league-finder-start-btn" href="/start-a-league">
            Create a league
          </a>
        </section>
      </main>
    </div>
  );
}
