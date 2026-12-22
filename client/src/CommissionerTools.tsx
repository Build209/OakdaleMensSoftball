import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { api, type Game, type ManagerAuthorization, type Notice, type Team, type TeamMember, type User } from './api';
import { useAuth } from './auth';
import { fileToLogoDataUrl } from './image';
import { enablePush, forgetThisDevice, getPushStatus, type PushStatus } from './push';
import LeagueAvatar from './LeagueAvatar';
import {
  currentLeagueSlug,
  DEFAULT_LEAGUE,
  directionsUrl,
  fetchLeaguePublic,
  FIELD_ADDRESS_CHANGED_EVENT,
  LOGO_CHANGED_EVENT,
} from './league';

const NOTICE_MAX = 500;

function formatDay(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
}

function formatSent(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

/** Team count, one-step team + manager sign-up, and removing teams. Commissioner only. */
export function LeagueSetupPanel({ onChanged }: { onChanged?: () => void }) {
  const [teams, setTeams] = useState<Team[]>([]);
  const [managers, setManagers] = useState<ManagerAuthorization[]>([]);
  const [limit, setLimit] = useState<number | null>(null);
  const [limitDraft, setLimitDraft] = useState('');
  const [teamName, setTeamName] = useState('');
  const [managerName, setManagerName] = useState('');
  const [managerEmail, setManagerEmail] = useState('');
  const [alsoPlays, setAlsoPlays] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [needsForce, setNeedsForce] = useState(false);

  function load() {
    api.getTeams().then(setTeams).catch((e) => setError(e.message));
    api.listManagerEmails().then(setManagers).catch((e) => setError(e.message));
    api
      .getTeamLimit()
      .then((r) => {
        setLimit(r.limit);
        setLimitDraft((cur) => (cur === '' && r.limit ? String(r.limit) : cur));
      })
      .catch((e) => setError(e.message));
  }
  useEffect(load, []);

  const managersByTeam = useMemo(() => {
    const map = new Map<string, ManagerAuthorization[]>();
    for (const m of managers) map.set(m.teamId, [...(map.get(m.teamId) ?? []), m]);
    return map;
  }, [managers]);

  const full = limit !== null && teams.length >= limit;

  async function saveLimit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      const r = await api.setTeamLimit(Number(limitDraft));
      setLimit(r.limit);
      setMessage(`Your league is set to ${r.limit} teams.`);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function addTeam(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const r = await api.addTeamWithManager({ teamName, managerName, managerEmail, onRoster: alsoPlays });
      setMessage(
        r.status === 'promoted'
          ? `${teamName} added. ${managerName} already had an account and is now the manager.`
          : `${teamName} added. ${managerName} becomes the manager when they sign up with ${r.email}.`,
      );
      setTeamName('');
      setManagerName('');
      setManagerEmail('');
      load();
      onChanged?.();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function removeTeam(id: string, force: boolean) {
    setError(null);
    setMessage(null);
    try {
      await api.deleteTeam(id, force);
      setConfirmDelete(null);
      setNeedsForce(false);
      setMessage('Team deleted.');
      load();
      onChanged?.();
    } catch (err) {
      const text = (err as Error).message;
      setError(text);
      setNeedsForce(/finished game/.test(text));
    }
  }

  async function removeInvite(email: string) {
    setError(null);
    try {
      await api.revokeManagerEmail(email);
      load();
      onChanged?.();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <section className="commish-panel" id="setup-teams" aria-label="Teams and managers">
      <h3>Teams and managers</h3>

      <form className="add-row commish-limit" onSubmit={saveLimit}>
        <label className="field inline">
          How many teams will your league have?
          <input
            aria-label="Number of teams in the league"
            type="number"
            min={2}
            max={64}
            value={limitDraft}
            onChange={(e) => setLimitDraft(e.target.value)}
            required
          />
        </label>
        <button type="submit">{limit === null ? 'Set' : 'Update'}</button>
      </form>
      {limit !== null && (
        <p className="member-empty" data-testid="team-progress">
          {teams.length} of {limit} teams signed up.
          {full ? ' Your league is full.' : ` ${limit - teams.length} to go.`}
        </p>
      )}

      <h4>Sign up a team</h4>
      {full ? (
        <p className="member-empty">Your league is full. Raise the number of teams above to add another.</p>
      ) : (
        <form className="commish-form" onSubmit={addTeam}>
          <label className="field">
            Team name
            <input aria-label="Team name" value={teamName} onChange={(e) => setTeamName(e.target.value)} required />
          </label>
          <label className="field">
            Manager name
            <input
              aria-label="Manager name"
              value={managerName}
              onChange={(e) => setManagerName(e.target.value)}
              required
            />
          </label>
          <label className="field">
            Manager email
            <input
              aria-label="Manager email"
              type="email"
              value={managerEmail}
              onChange={(e) => setManagerEmail(e.target.value)}
              required
            />
          </label>
          <label className="checkbox-row">
            <input type="checkbox" checked={alsoPlays} onChange={(e) => setAlsoPlays(e.target.checked)} />
            Manager also plays on this team
          </label>
          <button type="submit" className="primary-btn" disabled={busy}>
            {busy ? 'Adding…' : 'Add team and manager'}
          </button>
          <p className="field-hint">
            The manager signs up in the app with this email and their own password, and lands on this team.
          </p>
        </form>
      )}

      {error && <p className="error">{error}</p>}
      {message && <p className="message">{message}</p>}

      <h4>Your teams</h4>
      {teams.length === 0 ? (
        <p className="member-empty">No teams yet.</p>
      ) : (
        <ul className="user-list commish-teams">
          {teams.map((t) => (
            <li key={t.id} className="user-row commish-team-row">
              <div className="user-row-main">
                <strong>{t.name}</strong>
                {(managersByTeam.get(t.id) ?? []).map((m) => (
                  <span key={m.email} className="member-meta">
                    {m.status === 'pending'
                      ? `${m.name ?? m.email} (${m.email}) — waiting for sign-up`
                      : `Manager: ${m.email}`}
                    {m.status === 'pending' && (
                      <button
                        type="button"
                        className="link-btn"
                        aria-label={`Cancel invite for ${m.email}`}
                        onClick={() => removeInvite(m.email)}
                      >
                        Cancel invite
                      </button>
                    )}
                  </span>
                ))}
              </div>
              {confirmDelete === t.id ? (
                <span className="commish-confirm">
                  <span>Delete {t.name}? Its roster, chat and games are removed.</span>
                  <button
                    type="button"
                    className="danger-btn"
                    aria-label={needsForce ? `Delete ${t.name} anyway` : `Yes, delete ${t.name}`}
                    onClick={() => removeTeam(t.id, needsForce)}
                  >
                    {needsForce ? 'Delete anyway' : 'Yes, delete'}
                  </button>
                  <button
                    type="button"
                    className="link-btn"
                    onClick={() => {
                      setConfirmDelete(null);
                      setNeedsForce(false);
                      setError(null);
                    }}
                  >
                    Keep
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  className="link-btn"
                  aria-label={`Delete ${t.name}`}
                  onClick={() => {
                    setConfirmDelete(t.id);
                    setNeedsForce(false);
                    setError(null);
                  }}
                >
                  Delete
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

interface GameDraft {
  date: string;
  time: string;
  field: string;
  location: string;
  week: string;
  homeTeamId: string;
  awayTeamId: string;
}

function draftFrom(g: Game): GameDraft {
  return {
    date: g.date,
    time: g.time,
    field: g.field,
    location: g.location,
    week: String(g.week),
    homeTeamId: g.homeTeamId,
    awayTeamId: g.awayTeamId,
  };
}

/** Build the season from the league's own days, fields and times, and fix single games. */
export function ScheduleTools({ onChanged, refresh = 0 }: { onChanged?: () => void; refresh?: number }) {
  const [teams, setTeams] = useState<Team[]>([]);
  const [games, setGames] = useState<Game[]>([]);
  const [limit, setLimit] = useState<number | null>(null);
  const [startDate, setStartDate] = useState('');
  const [weeks, setWeeks] = useState('10');
  const [location, setLocation] = useState('');
  const [fields, setFields] = useState('Field 1, Field 2');
  const [earlyTime, setEarlyTime] = useState('6:00 PM');
  const [lateTime, setLateTime] = useState('7:30 PM');
  const [confirmErase, setConfirmErase] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<GameDraft | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [newGame, setNewGame] = useState<GameDraft>({
    date: '',
    time: '6:00 PM',
    field: '',
    location: '',
    week: '',
    homeTeamId: '',
    awayTeamId: '',
  });

  function load() {
    api.getTeams().then(setTeams).catch((e) => setError(e.message));
    api.getSchedule().then(setGames).catch((e) => setError(e.message));
    api.getTeamLimit().then((r) => setLimit(r.limit)).catch(() => undefined);
  }
  useEffect(load, [refresh]);

  const playedCount = games.filter((g) => g.played).length;
  const teamName = useMemo(() => new Map(teams.map((t) => [t.id, t.name])), [teams]);
  const missingTeams = limit !== null && teams.length < limit;

  async function build(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setMessage(null);
    if (playedCount > 0 && !confirmErase) {
      setError('Tick the box to confirm that a new schedule erases the scores and stats already entered.');
      return;
    }
    setBusy(true);
    try {
      const fieldList = fields
        .split(',')
        .map((f) => f.trim())
        .filter(Boolean);
      const next = await api.generateScheduleWith({
        startDate,
        weeks: Number(weeks),
        location: location.trim() || undefined,
        fields: fieldList.length ? fieldList : undefined,
        earlyTime: earlyTime.trim() || undefined,
        lateTime: lateTime.trim() || undefined,
        confirmReplace: playedCount > 0 ? true : undefined,
      });
      setGames(next);
      setConfirmErase(false);
      setMessage(`Built ${next.length} games over ${weeks} weeks.`);
      onChanged?.();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function saveGame(id: string) {
    if (!draft) return;
    setError(null);
    const game = games.find((g) => g.id === id);
    const teamsChanged = game && (game.homeTeamId !== draft.homeTeamId || game.awayTeamId !== draft.awayTeamId);
    try {
      await api.updateGame(id, {
        date: draft.date,
        time: draft.time,
        field: draft.field,
        location: draft.location,
        week: Number(draft.week),
        ...(teamsChanged ? { homeTeamId: draft.homeTeamId, awayTeamId: draft.awayTeamId } : {}),
      });
      setEditing(null);
      setDraft(null);
      setMessage('Game updated.');
      load();
      onChanged?.();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function removeGame(id: string) {
    setError(null);
    try {
      await api.deleteGame(id);
      setRemoving(null);
      setMessage('Game removed.');
      load();
      onChanged?.();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function addGame(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api.addGame({
        date: newGame.date,
        time: newGame.time,
        field: newGame.field,
        location: newGame.location || undefined,
        week: newGame.week ? Number(newGame.week) : undefined,
        homeTeamId: newGame.homeTeamId,
        awayTeamId: newGame.awayTeamId,
      });
      setAdding(false);
      setMessage('Game added.');
      load();
      onChanged?.();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const byWeek = useMemo(() => {
    const groups = new Map<number, Game[]>();
    for (const g of games) groups.set(g.week, [...(groups.get(g.week) ?? []), g]);
    return [...groups.entries()].sort((a, b) => a[0] - b[0]);
  }, [games]);

  const teamOptions = (
    <>
      <option value="">Choose a team</option>
      {teams.map((t) => (
        <option key={t.id} value={t.id}>
          {t.name}
        </option>
      ))}
    </>
  );

  return (
    <section className="commish-panel" id="setup-schedule" aria-label="Schedule">
      <h3>Schedule</h3>
      {missingTeams && (
        <p className="member-empty">
          Only {teams.length} of your {limit} teams are signed up. Everyone on the schedule plays each other, so finish
          signing up teams first.
        </p>
      )}
      <form className="commish-form" onSubmit={build}>
        <label className="field">
          First game date (this sets your game day each week)
          <input
            aria-label="First game date"
            type="date"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            required
          />
        </label>
        <label className="field">
          Weeks in the season
          <input
            aria-label="Weeks in the season"
            type="number"
            min={1}
            max={30}
            value={weeks}
            onChange={(e) => setWeeks(e.target.value)}
            required
          />
        </label>
        <label className="field">
          Park or complex name
          <input
            aria-label="Park or complex name"
            value={location}
            maxLength={60}
            onChange={(e) => setLocation(e.target.value)}
          />
        </label>
        <label className="field">
          Fields (separate with commas)
          <input aria-label="Fields" value={fields} onChange={(e) => setFields(e.target.value)} />
        </label>
        <label className="field">
          First game time
          <input aria-label="First game time" value={earlyTime} onChange={(e) => setEarlyTime(e.target.value)} />
        </label>
        <label className="field">
          Second game time (used when there are more games than fields)
          <input aria-label="Second game time" value={lateTime} onChange={(e) => setLateTime(e.target.value)} />
        </label>
        {playedCount > 0 && (
          <label className="checkbox-row commish-warn">
            <input type="checkbox" checked={confirmErase} onChange={(e) => setConfirmErase(e.target.checked)} />
            Replace the whole schedule. This erases {playedCount} finished game{playedCount === 1 ? '' : 's'} and all
            scores and stats.
          </label>
        )}
        <button type="submit" className="primary-btn" disabled={busy || teams.length < 2}>
          {busy ? 'Building…' : games.length ? 'Replace schedule' : 'Build schedule'}
        </button>
        {teams.length < 2 && <p className="field-hint">Sign up at least two teams first.</p>}
      </form>

      {error && <p className="error">{error}</p>}
      {message && <p className="message">{message}</p>}

      <details className="commish-games">
        <summary>Edit games ({games.length})</summary>
        {!adding && (
          <button type="button" className="link-btn" onClick={() => setAdding(true)} disabled={teams.length < 2}>
            Add a game
          </button>
        )}
        {adding && (
          <form className="commish-form" onSubmit={addGame}>
            <label className="field">
              Date
              <input
                aria-label="New game date"
                type="date"
                value={newGame.date}
                onChange={(e) => setNewGame({ ...newGame, date: e.target.value })}
                required
              />
            </label>
            <label className="field">
              Time
              <input
                aria-label="New game time"
                value={newGame.time}
                onChange={(e) => setNewGame({ ...newGame, time: e.target.value })}
                required
              />
            </label>
            <label className="field">
              Field
              <input
                aria-label="New game field"
                value={newGame.field}
                onChange={(e) => setNewGame({ ...newGame, field: e.target.value })}
                required
              />
            </label>
            <label className="field">
              Home team
              <select
                aria-label="New game home team"
                value={newGame.homeTeamId}
                onChange={(e) => setNewGame({ ...newGame, homeTeamId: e.target.value })}
                required
              >
                {teamOptions}
              </select>
            </label>
            <label className="field">
              Away team
              <select
                aria-label="New game away team"
                value={newGame.awayTeamId}
                onChange={(e) => setNewGame({ ...newGame, awayTeamId: e.target.value })}
                required
              >
                {teamOptions}
              </select>
            </label>
            <button type="submit" className="primary-btn">
              Add game
            </button>
            <button type="button" className="link-btn" onClick={() => setAdding(false)}>
              Cancel
            </button>
          </form>
        )}
        {byWeek.map(([week, list]) => (
          <div key={week} className="week-group">
            <h4 className="week-heading">Week {week}</h4>
            <ul className="games commish-games-list">
              {list.map((g) => (
                <li key={g.id} className="commish-game-row">
                  {editing === g.id && draft ? (
                    <div className="commish-form">
                      <label className="field">
                        Date
                        <input
                          aria-label={`Date for ${g.homeTeamName} vs ${g.awayTeamName}`}
                          type="date"
                          value={draft.date}
                          onChange={(e) => setDraft({ ...draft, date: e.target.value })}
                        />
                      </label>
                      <label className="field">
                        Time
                        <input
                          aria-label={`Time for ${g.homeTeamName} vs ${g.awayTeamName}`}
                          value={draft.time}
                          onChange={(e) => setDraft({ ...draft, time: e.target.value })}
                        />
                      </label>
                      <label className="field">
                        Field
                        <input
                          aria-label={`Field for ${g.homeTeamName} vs ${g.awayTeamName}`}
                          value={draft.field}
                          onChange={(e) => setDraft({ ...draft, field: e.target.value })}
                        />
                      </label>
                      <label className="field">
                        Week
                        <input
                          aria-label={`Week for ${g.homeTeamName} vs ${g.awayTeamName}`}
                          type="number"
                          min={1}
                          max={60}
                          value={draft.week}
                          onChange={(e) => setDraft({ ...draft, week: e.target.value })}
                        />
                      </label>
                      {!g.played && (
                        <>
                          <label className="field">
                            Home team
                            <select
                              aria-label={`Home team for ${g.homeTeamName} vs ${g.awayTeamName}`}
                              value={draft.homeTeamId}
                              onChange={(e) => setDraft({ ...draft, homeTeamId: e.target.value })}
                            >
                              {teamOptions}
                            </select>
                          </label>
                          <label className="field">
                            Away team
                            <select
                              aria-label={`Away team for ${g.homeTeamName} vs ${g.awayTeamName}`}
                              value={draft.awayTeamId}
                              onChange={(e) => setDraft({ ...draft, awayTeamId: e.target.value })}
                            >
                              {teamOptions}
                            </select>
                          </label>
                        </>
                      )}
                      <button type="button" className="primary-btn" onClick={() => saveGame(g.id)}>
                        Save game
                      </button>
                      <button
                        type="button"
                        className="link-btn"
                        onClick={() => {
                          setEditing(null);
                          setDraft(null);
                        }}
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <>
                      <span className="commish-game-text">
                        {formatDay(g.date)} · {g.time} · {g.field} — {teamName.get(g.homeTeamId) ?? g.homeTeamName} vs{' '}
                        {teamName.get(g.awayTeamId) ?? g.awayTeamName}
                        {g.played ? ` (final ${g.homeScore}–${g.awayScore})` : ''}
                      </span>
                      <button
                        type="button"
                        className="link-btn"
                        aria-label={`Edit ${g.homeTeamName} vs ${g.awayTeamName} week ${g.week}`}
                        onClick={() => {
                          setEditing(g.id);
                          setDraft(draftFrom(g));
                          setRemoving(null);
                        }}
                      >
                        Edit
                      </button>
                      {removing === g.id ? (
                        <span className="commish-confirm">
                          <button
                            type="button"
                            className="danger-btn"
                            aria-label={`Yes, remove ${g.homeTeamName} vs ${g.awayTeamName} week ${g.week}`}
                            onClick={() => removeGame(g.id)}
                          >
                            {g.played ? 'Remove and erase score' : 'Yes, remove'}
                          </button>
                          <button type="button" className="link-btn" onClick={() => setRemoving(null)}>
                            Keep
                          </button>
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="link-btn"
                          aria-label={`Remove ${g.homeTeamName} vs ${g.awayTeamName} week ${g.week}`}
                          onClick={() => setRemoving(g.id)}
                        >
                          Remove
                        </button>
                      )}
                    </>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </details>
    </section>
  );
}

/** Write a message to the whole league (commissioner) or to a team (manager, or commissioner picking one). */
export function NoticeComposer({ onSent, refresh = 0 }: { onSent?: () => void; refresh?: number }) {
  const { user } = useAuth();
  const [teams, setTeams] = useState<Team[]>([]);
  const [target, setTarget] = useState('league');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const isAdmin = user?.role === 'admin';

  useEffect(() => {
    if (isAdmin) api.getTeams().then(setTeams).catch(() => undefined);
  }, [isAdmin, refresh]);

  if (!user || (user.role !== 'admin' && user.role !== 'manager')) return null;

  async function send(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      if (isAdmin) {
        await api.sendNotice(
          target === 'league' ? { scope: 'league', text } : { scope: 'team', teamId: target, text },
        );
      } else {
        await api.sendNotice({ scope: 'team', text });
      }
      setText('');
      setMessage('Sent. It now shows on the home screen.');
      onSent?.();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="commish-form notice-composer" onSubmit={send} aria-label="Send a message">
      <h4>{isAdmin ? 'Message your league' : 'Message your team'}</h4>
      {isAdmin && (
        <label className="field">
          Send to
          <select aria-label="Send to" value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="league">Whole league</option>
            {teams.map((t) => (
              <option key={t.id} value={t.id}>
                Team: {t.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="field">
        Message
        <textarea
          aria-label="Message"
          rows={3}
          maxLength={NOTICE_MAX}
          value={text}
          onChange={(e) => setText(e.target.value)}
          required
        />
      </label>
      <p className="field-hint">
        {text.length}/{NOTICE_MAX}. Everyone it reaches sees it on their home screen; people who turned off alerts
        still see it there.
      </p>
      <button type="submit" className="primary-btn" disabled={busy || !text.trim()}>
        {busy ? 'Sending…' : 'Send message'}
      </button>
      {error && <p className="error">{error}</p>}
      {message && <p className="message">{message}</p>}
    </form>
  );
}

/** Commissioner: who is coming this week, team by team. Names show when a team is opened. */
export function WeekTurnoutCard() {
  const [rows, setRows] = useState<{ team: Team; members: TeamMember[] }[] | null>(null);
  const [week, setWeek] = useState<number | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const teams = await api.getTeams();
        const rosters = await Promise.all(teams.map((t) => api.getRoster(t.id)));
        if (!alive) return;
        setWeek(rosters.find((r) => r.currentWeek)?.currentWeek?.week ?? null);
        setRows(teams.map((team, i) => ({ team, members: rosters[i].members ?? [] })).filter((r) => r.members.length > 0));
      } catch {
        if (alive) setRows([]);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  if (!rows || rows.length === 0 || week == null) return null;
  const mark = (c: TeamMember['checkIn']) => (c === 'in' ? '🥎' : c === 'out' ? '🚫' : '—');
  return (
    <section className="card" aria-label="This week's turnout">
      <h2>Who&apos;s coming · Week {week}</h2>
      <ul className="checkin-who-list">
        {rows.map(({ team, members }) => {
          const n = (c: 'in' | 'out') => members.filter((m) => m.checkIn === c).length;
          const none = members.length - n('in') - n('out');
          return (
            <li key={team.id}>
              <button
                type="button"
                className="link-btn"
                aria-expanded={open === team.id}
                onClick={() => setOpen(open === team.id ? null : team.id)}
              >
                <strong>{team.name}</strong> · 🥎 {n('in')} · 🚫 {n('out')} · — {none}
              </button>
              {open === team.id && (
                <ul className="checkin-who-list" aria-label={`${team.name} turnout`}>
                  {[...members]
                    .sort((a, b) => rank(a.checkIn) - rank(b.checkIn) || a.name.localeCompare(b.name))
                    .map((m) => (
                      <li key={m.id} className={`checkin-who-item${m.checkIn ? ` is-${m.checkIn}` : ' is-none'}`}>
                        <span aria-hidden="true">{mark(m.checkIn)}</span> {m.name}
                        <span className="checkin-who-label">
                          {m.checkIn === 'in' ? ' · in' : m.checkIn === 'out' ? ' · out' : ' · no answer yet'}
                        </span>
                      </li>
                    ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function rank(c: TeamMember['checkIn']): number {
  return c === 'in' ? 0 : c === 'out' ? 1 : 2;
}

/** Turns phone or browser alerts on for this device. Messages always show on the home screen either way. */
export function PhoneAlerts() {
  const [status, setStatus] = useState<PushStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function refresh() {
    getPushStatus().then(setStatus).catch(() => undefined);
  }
  useEffect(refresh, []);

  async function toggle() {
    if (!status) return;
    setBusy(true);
    setError(null);
    try {
      if (status.on) await forgetThisDevice();
      else await enablePush();
      refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!status) return null;
  if (status.support === 'needs-install') {
    return (
      <p className="field-hint phone-alerts">
        To get alerts on an iPhone or iPad, add this app to your Home Screen (Share, then Add to Home Screen) and open it from there.
      </p>
    );
  }
  if (status.support === 'unsupported' || !status.serverReady) return null;
  return (
    <div className="phone-alerts">
      <button type="button" className="primary-btn" onClick={toggle} disabled={busy}>
        {busy ? 'Working…' : status.on ? 'Turn off phone alerts on this device' : 'Turn on phone alerts'}
      </button>
      {status.permission === 'denied' && !status.on && (
        <p className="field-hint">Alerts are blocked for this site. Allow notifications in your browser or phone settings, then try again.</p>
      )}
      {error && <p className="error">{error}</p>}
    </div>
  );
}

/** League and team messages on the home screen, with the person's alert opt-out. */
export function NoticeFeed() {
  const { user } = useAuth();
  const [notices, setNotices] = useState<Notice[]>([]);
  const [muted, setMuted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [teams, setTeams] = useState<Team[]>([]);

  function load() {
    api
      .getNotices()
      .then((r) => {
        setNotices(Array.isArray(r?.notices) ? r.notices : []);
        setMuted(r?.muted === true);
      })
      .catch(() => undefined);
  }
  useEffect(() => {
    if (!user) return;
    load();
    api.getTeams().then(setTeams).catch(() => undefined);
    const timer = window.setInterval(load, 30000);
    return () => window.clearInterval(timer);
  }, [user?.id, user?.teamId]);

  if (!user) return null;
  const teamName = new Map(teams.map((t) => [t.id, t.name]));

  async function toggleMute() {
    setError(null);
    try {
      const r = await api.setNoticesMuted(!muted);
      setMuted(r.muted);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function remove(id: string) {
    setError(null);
    try {
      await api.deleteNotice(id);
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const canRemove = (n: Notice) =>
    user.role === 'admin' || n.authorId === user.id || (user.role === 'manager' && n.scope === 'team' && n.teamId === user.teamId);

  return (
    <section className="card notice-feed" aria-label="Messages">
      <div className="notice-feed-head">
        <h2>Messages</h2>
        <label className="checkbox-row notice-mute">
          <input type="checkbox" checked={muted} onChange={toggleMute} />
          Turn off alerts
        </label>
      </div>
      {muted && <p className="field-hint">Alerts are off. Messages still show here.</p>}
      <PhoneAlerts />
      {notices.length === 0 ? (
        <p className="member-empty">No messages right now.</p>
      ) : (
        <ul className="notice-list">
          {notices.map((n) => (
            <li key={n.id} className={`notice-item notice-${n.scope}`}>
              <p className="notice-meta">
                <strong>{n.scope === 'league' ? 'League' : (n.teamId && teamName.get(n.teamId)) || 'Your team'}</strong>
                {' · '}
                {n.authorName} · {formatSent(n.createdAt)}
              </p>
              <p className="notice-text">{n.text}</p>
              {canRemove(n) && (
                <button
                  type="button"
                  className="link-btn"
                  aria-label={`Remove message from ${n.authorName}`}
                  onClick={() => remove(n.id)}
                >
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {error && <p className="error">{error}</p>}
      {user.role === 'manager' && <NoticeComposer onSent={load} />}
    </section>
  );
}

/** Optional league logo. Without one the league shows the first letter of its name. Commissioner only. */
export function LeagueLogoPanel() {
  const slug = currentLeagueSlug() ?? DEFAULT_LEAGUE;
  const [name, setName] = useState('');
  const [logoUrl, setLogoUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  function load() {
    void fetchLeaguePublic(slug).then((league) => {
      if (!league) return;
      setName(league.name);
      setLogoUrl(league.logoUrl);
    });
  }
  useEffect(load, [slug]);

  async function save(logo: string | null) {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await api.setLeagueLogo(logo);
      setMessage(logo ? 'Logo saved.' : 'Logo removed. Your league shows its letter again.');
      load();
      window.dispatchEvent(new Event(LOGO_CHANGED_EVENT));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function onPick(file: File | undefined) {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('Pick a picture file (PNG, JPEG or WebP).');
      return;
    }
    setError(null);
    try {
      await save(await fileToLogoDataUrl(file));
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <div className="league-logo-panel" id="setup-logo">
      <h3>League logo</h3>
      <p className="theme-help">
        Optional. Until you add one, your league shows the first letter of its name. A square picture works best.
      </p>
      <div className="league-logo-row">
        <LeagueAvatar name={name || 'League'} logoUrl={logoUrl} size={64} />
        <div className="league-logo-actions">
          <label className="league-logo-pick">
            <span className="link-btn">{logoUrl ? 'Change logo' : 'Upload logo'}</span>
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              aria-label="Choose league logo"
              disabled={busy}
              onChange={(e) => {
                void onPick(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
          </label>
          {logoUrl && (
            <button type="button" className="link-btn danger" disabled={busy} onClick={() => void save(null)}>
              Remove logo
            </button>
          )}
        </div>
      </div>
      {message && <p className="message">{message}</p>}
      {error && <p className="error">{error}</p>}
    </div>
  );
}

/** Where the league plays. Required: the commissioner keeps it up to date. */
export function FieldAddressPanel() {
  const [saved, setSaved] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    api
      .getFieldAddress()
      .then((r) => {
        setSaved(r.fieldAddress);
        setDraft(r.fieldAddress ?? '');
      })
      .catch(() => undefined)
      .finally(() => setLoaded(true));
  }, []);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await api.setFieldAddress(draft);
      const clean = draft.replace(/\s+/g, ' ').trim();
      setSaved(clean);
      setDraft(clean);
      setMessage('Field address saved.');
      window.dispatchEvent(new Event(FIELD_ADDRESS_CHANGED_EVENT));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="field-address-panel" id="setup-field-address" onSubmit={save}>
      <h3>Field address</h3>
      <p className="theme-help">
        Required. Only people on a team in your league see it: players once a manager approves them, and managers once
        you approve them. Please keep it current.
      </p>
      {loaded && !saved && (
        <p className="error" role="alert">
          Your league does not have a field address yet. Please add one.
        </p>
      )}
      <label>
        Address of the field or park
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          minLength={5}
          maxLength={160}
          placeholder="Park name and street address"
          required
        />
      </label>
      <button type="submit" className="primary-btn" disabled={busy || !loaded}>
        {busy ? 'Saving…' : 'Save address'}
      </button>
      {message && <p className="message">{message}</p>}
      {error && <p className="error">{error}</p>}
    </form>
  );
}

/** Who keeps score in this league: the players who are at the game, or umpires the commissioner names. */
export function ScoringSettingsPanel() {
  const [by, setBy] = useState<'players' | 'umpires'>('players');
  const [umpires, setUmpires] = useState<User[]>([]);
  const [people, setPeople] = useState<User[]>([]);
  const [pick, setPick] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([api.getScoringSettings(), api.listUsers()])
      .then(([settings, users]) => {
        setBy(settings?.scoringBy === 'umpires' ? 'umpires' : 'players');
        setUmpires(Array.isArray(settings?.umpires) ? settings.umpires : []);
        setPeople(Array.isArray(users) ? users.filter((u) => u.role !== 'admin') : []);
      })
      .catch(() => undefined)
      .finally(() => setLoaded(true));
  }, []);

  async function save(nextBy: 'players' | 'umpires', nextUmpires: User[]) {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const saved = await api.setScoringSettings(nextBy, nextUmpires.map((u) => u.id));
      setBy(saved.scoringBy);
      setUmpires(saved.umpires);
      setMessage(saved.scoringBy === 'umpires' ? 'Umpires will keep score.' : 'Players who are there will keep score.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const available = people.filter((p) => !umpires.some((u) => u.id === p.id));

  return (
    <section className="field-address-panel" id="setup-scoring" aria-label="Who keeps score">
      <h3>Who keeps score</h3>
      <p className="theme-help">
        Pick how games are scored. One person keeps the book at a time, and everyone else follows along live.
      </p>
      <label className="radio-row">
        <input type="radio" name="scoring-by" checked={by === 'players'} disabled={busy || !loaded} onChange={() => save('players', umpires)} />
        <span>
          Players. Anyone on either team who said they are coming (and the two managers) can keep score.
        </span>
      </label>
      <label className="radio-row">
        <input
          type="radio"
          name="scoring-by"
          checked={by === 'umpires'}
          disabled={busy || !loaded || umpires.length === 0}
          onChange={() => save('umpires', umpires)}
        />
        <span>Umpires. Only the umpires you add below can keep score. Players and managers watch.</span>
      </label>
      <h4>Umpires</h4>
      {umpires.length === 0 ? (
        <p className="theme-help">No umpires yet. They need an account in your league first: have them sign up, then add them here.</p>
      ) : (
        <ul className="umpire-list">
          {umpires.map((u) => (
            <li key={u.id}>
              <span>{u.name}</span>
              <button
                type="button"
                className="link-btn"
                disabled={busy || (by === 'umpires' && umpires.length === 1)}
                aria-label={`Remove ${u.name} as an umpire`}
                onClick={() => save(by, umpires.filter((x) => x.id !== u.id))}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="umpire-add">
        <select value={pick} onChange={(e) => setPick(e.target.value)} aria-label="Add an umpire">
          <option value="">Add an umpire…</option>
          {available.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} ({p.email})
            </option>
          ))}
        </select>
        <button
          type="button"
          className="primary-btn"
          disabled={busy || !pick}
          onClick={() => {
            const who = people.find((p) => p.id === pick);
            if (who) save(by, [...umpires, who]);
            setPick('');
          }}
        >
          Add
        </button>
      </div>
      {message && <p className="message">{message}</p>}
      {error && <p className="error">{error}</p>}
    </section>
  );
}

/**
 * Home screen card: where the league plays, with a Directions link. The address is private to the league: only the
 * commissioner and people placed on a team (a player a manager approved, a manager the commissioner approved) see it.
 * Everyone else gets a short note explaining when they will.
 */
export function WhereWePlayCard() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const onTeam = Boolean(user && (user.role === 'player' || user.role === 'manager') && user.teamId);
  const mayRead = isAdmin || onTeam;
  const [address, setAddress] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (!mayRead) {
      setAddress(null);
      setLoaded(false);
      return;
    }
    let cancelled = false;
    const load = () => {
      api
        .getFieldAddress()
        .then((r) => {
          if (!cancelled) setAddress(r.fieldAddress);
        })
        .catch(() => undefined)
        .finally(() => {
          if (!cancelled) setLoaded(true);
        });
    };
    load();
    window.addEventListener(FIELD_ADDRESS_CHANGED_EVENT, load);
    return () => {
      cancelled = true;
      window.removeEventListener(FIELD_ADDRESS_CHANGED_EVENT, load);
    };
  }, [mayRead]);

  if (!mayRead) {
    return (
      <section className="card where-we-play" aria-label="Where we play">
        <h2>Where we play</h2>
        <p className="muted-copy">The field address is shared with team members once a manager approves you on a team.</p>
      </section>
    );
  }
  if (!loaded) return null;
  if (!address) {
    if (!isAdmin) return null;
    return (
      <section className="card where-we-play" aria-label="Where we play">
        <h2>Where we play</h2>
        <p className="error">Add your league's field address in Admin. Every league needs one.</p>
      </section>
    );
  }
  return (
    <section className="card where-we-play" aria-label="Where we play">
      <h2>Where we play</h2>
      <p className="where-we-play-address">{address}</p>
      <a className="link-btn" href={directionsUrl(address)} target="_blank" rel="noopener noreferrer">
        Directions
      </a>
    </section>
  );
}

/** Text a brand-new league starts with, so the checklist can tell whether the commissioner has written their own. */
const STARTER_RULES_MARKER = 'The league commissioner can edit these rules from the Admin tab.';
const STARTER_WELCOME = 'Welcome! The commissioner can change this message from the Admin tab.';

interface SetupItem {
  id: string;
  label: string;
  hint: string;
  done: boolean;
  optional?: boolean;
  /** Element to scroll to; items without one are found further down in Admin. */
  target?: string;
}

/**
 * "Set up your league": what a new commissioner still has to do, ticked off from the league's real data.
 * It disappears into a one-line "all set" once every required step is done.
 */
export function SetupChecklist({ refresh = 0 }: { refresh?: number }) {
  const [items, setItems] = useState<SetupItem[] | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const bump = () => setTick((t) => t + 1);
    window.addEventListener(FIELD_ADDRESS_CHANGED_EVENT, bump);
    window.addEventListener(LOGO_CHANGED_EVENT, bump);
    return () => {
      window.removeEventListener(FIELD_ADDRESS_CHANGED_EVENT, bump);
      window.removeEventListener(LOGO_CHANGED_EVENT, bump);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const slug = currentLeagueSlug() ?? DEFAULT_LEAGUE;
    const safe = <T,>(p: Promise<T>): Promise<T | null> => p.catch(() => null);
    void Promise.all([
      safe(api.getFieldAddress()),
      safe(api.getTeamLimit()),
      safe(api.getSchedule()),
      safe(api.getRules()),
      safe(api.getLanding()),
      fetchLeaguePublic(slug),
    ]).then(([address, limit, games, rules, landing, league]) => {
      if (cancelled) return;
      const teamCount = limit?.count ?? 0;
      const teamsDone = limit?.limit != null ? teamCount >= limit.limit && teamCount > 0 : teamCount >= 2;
      setItems([
        {
          id: 'address',
          label: 'Add your field address',
          hint: 'Required. Players see it once a manager approves them.',
          done: Boolean(address?.fieldAddress),
          target: 'setup-field-address',
        },
        {
          id: 'limit',
          label: 'Set how many teams you will have',
          hint: 'Sign-up stops when the league is full.',
          done: limit?.limit != null,
          target: 'setup-teams',
        },
        {
          id: 'teams',
          label: 'Sign up your teams and managers',
          hint: limit?.limit != null ? `${teamCount} of ${limit.limit} signed up.` : `${teamCount} signed up so far.`,
          done: teamsDone,
          target: 'setup-teams',
        },
        {
          id: 'schedule',
          label: 'Build your schedule',
          hint: 'Pick the first game date, number of weeks, park and times.',
          done: (games?.length ?? 0) > 0,
          target: 'setup-schedule',
        },
        {
          id: 'rules',
          label: 'Write your league rules',
          hint: 'Edit them from the Rules page.',
          done: Boolean(rules?.rules) && !rules!.rules.includes(STARTER_RULES_MARKER),
        },
        {
          id: 'welcome',
          label: 'Write your welcome message',
          hint: 'Edit it from the Home page.',
          done: Boolean(landing?.body) && landing!.body !== STARTER_WELCOME,
        },
        {
          id: 'logo',
          label: 'Add a league logo',
          hint: 'Optional. Until then your league shows its first letter.',
          done: Boolean(league?.logoUrl),
          optional: true,
          target: 'setup-logo',
        },
      ]);
    });
    return () => {
      cancelled = true;
    };
  }, [refresh, tick]);

  if (!items) return null;
  const required = items.filter((i) => !i.optional);
  const doneCount = required.filter((i) => i.done).length;
  if (doneCount === required.length) {
    return (
      <p className="setup-complete" role="status">
        Your league is set up. Everything required is done.
      </p>
    );
  }
  return (
    <section className="setup-checklist" aria-label="Set up your league">
      <h3>Set up your league</h3>
      <p className="theme-help">
        {doneCount} of {required.length} required steps done.
      </p>
      <ol>
        {items.map((item) => (
          <li key={item.id} className={item.done ? 'done' : ''}>
            <span className="setup-mark" aria-hidden="true">
              {item.done ? '✓' : '○'}
            </span>
            <span>
              <span className="setup-line">
                {item.target && !item.done ? (
                  <button
                    type="button"
                    className="link-btn"
                    onClick={() => document.getElementById(item.target!)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                  >
                    {item.label}
                  </button>
                ) : (
                  item.label
                )}
                {item.optional ? ' (optional)' : ''}
                {item.done && <span className="visually-hidden"> (done)</span>}
              </span>
              {!item.done && <small className="muted-copy">{item.hint}</small>}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
