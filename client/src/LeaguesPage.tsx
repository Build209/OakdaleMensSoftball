import { useEffect, useState, type FormEvent } from 'react';
import { api } from './api';
import { US_STATE_OPTIONS } from './usStates';

/** Simple web address suggestion from a league name ("Friday Night" becomes "friday-night"). */
export function suggestSlug(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
}

export default function LeaguesPage() {
  const [signupOpen, setSignupOpen] = useState<boolean | null>(null);
  const [findSlug, setFindSlug] = useState('');
  const [findError, setFindError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugEdited, setSlugEdited] = useState(false);
  const [city, setCity] = useState('');
  const [state, setState] = useState('');
  const [fieldAddress, setFieldAddress] = useState('');
  const [description, setDescription] = useState('');
  const [adminName, setAdminName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<{ slug: string; name: string } | null>(null);

  useEffect(() => {
    api
      .getPlatform()
      .then((p) => setSignupOpen(p.signupOpen))
      .catch(() => setSignupOpen(false));
  }, []);

  async function onFind(e: FormEvent) {
    e.preventDefault();
    setFindError(null);
    const wanted = findSlug.trim().toLowerCase().replace(/^\/?(l\/)?/, '');
    if (!wanted) return;
    try {
      const league = await api.getLeague(wanted);
      window.location.assign(`/l/${league.slug}`);
    } catch {
      setFindError('No league found at that web address.');
    }
  }

  async function onCreate(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const league = await api.createLeague({
        name,
        slug: slug || undefined,
        adminName,
        adminEmail: email,
        adminPassword: password,
        city,
        state,
        fieldAddress,
        description: description.trim() || undefined,
      });
      setCreated(league);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (created) {
    return (
      <main className="leagues-page">
        <h1>{created.name} is ready</h1>
        <p>
          Open your league and sign in with the email and password you just chose. You are the commissioner, so you can
          add teams, set up the schedule and invite players from the Admin tab.
        </p>
        <p>
          <a className="landing-join-btn" href={`/l/${created.slug}`}>
            Open {created.name}
          </a>
        </p>
        <p className="muted-copy">
          Your league address: <strong>/l/{created.slug}</strong>
        </p>
      </main>
    );
  }

  return (
    <main className="leagues-page">
      <img className="leagues-page-logo" src="/logo-mark.svg" alt="Hometown League" width="96" height="96" />
      <h1>Softball leagues</h1>

      <section aria-labelledby="find-league">
        <h2 id="find-league">Find your league</h2>
        <form onSubmit={onFind}>
          <label>
            League web address
            <input
              value={findSlug}
              onChange={(e) => setFindSlug(e.target.value)}
              placeholder="friday-night-slowpitch"
              autoCapitalize="none"
              autoCorrect="off"
            />
          </label>
          <button type="submit">Go to league</button>
          {findError && <p className="error">{findError}</p>}
        </form>
      </section>

      <section aria-labelledby="start-league">
        <h2 id="start-league">Start a new league</h2>
        {signupOpen === null && <p className="muted-copy">Loading…</p>}
        {signupOpen === false && <p className="muted-copy">Starting new leagues is not open yet. Check back soon.</p>}
        {signupOpen && (
          <form onSubmit={onCreate}>
            <label>
              League name
              <input
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (!slugEdited) setSlug(suggestSlug(e.target.value));
                }}
                maxLength={80}
                required
              />
            </label>
            <label>
              Choose a web address
              <input
                value={slug}
                onChange={(e) => {
                  setSlugEdited(true);
                  setSlug(e.target.value.toLowerCase());
                }}
                autoCapitalize="none"
                autoCorrect="off"
                required
              />
            </label>
            <label>
              City
              <input value={city} onChange={(e) => setCity(e.target.value)} maxLength={60} required />
            </label>
            <label>
              State
              <select value={state} onChange={(e) => setState(e.target.value)} required>
                <option value="">Choose a state</option>
                {US_STATE_OPTIONS.map(([code, label]) => (
                  <option key={code} value={code}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Field address
              <input
                value={fieldAddress}
                onChange={(e) => setFieldAddress(e.target.value)}
                minLength={5}
                maxLength={160}
                autoComplete="street-address"
                placeholder="Park name and street address"
                required
              />
              <small className="muted-copy">Where your league plays. Every league needs one, and you can change it later.</small>
            </label>
            <label>
              About the league (optional)
              <input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                maxLength={120}
                placeholder="Sunday co-ed slowpitch"
              />
            </label>
            <label>
              Your name
              <input value={adminName} onChange={(e) => setAdminName(e.target.value)} required />
            </label>
            <label>
              Your email
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
            </label>
            <label>
              Password (at least 8 characters)
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                minLength={8}
                autoComplete="new-password"
                required
              />
            </label>
            <button type="submit" disabled={busy}>
              {busy ? 'Creating…' : 'Create league'}
            </button>
            {error && <p className="error">{error}</p>}
          </form>
        )}
      </section>
    </main>
  );
}
