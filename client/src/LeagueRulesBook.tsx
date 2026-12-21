import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type LeagueRuleSet, type RuleFieldDef, type RuleSetSummary } from './api';

/** "Class/division (e.g. Men's C, Coed Rec)" becomes a title plus a hint. */
export function splitRuleLabel(label: string): { title: string; hint: string | null } {
  const match = label.match(/^(.*?)\s*\((e\.g\.[^)]*)\)\s*$/);
  if (!match) return { title: label, hint: null };
  return { title: match[1], hint: match[2] };
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

/**
 * The league's basic rules.
 * - Everyone sees the rules the commissioner has filled in (read-only).
 * - The commissioner searches a catalog of rule sets (USA Softball, USSSA, NSA, ISA and more),
 *   picks one, and edits the league's own copy. Editing never changes the catalog or another league.
 */
export function LeagueRulesBook({ canEdit }: { canEdit: boolean }) {
  const [ruleSet, setRuleSet] = useState<LeagueRuleSet | null>(null);
  const [fields, setFields] = useState<RuleFieldDef[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const [picking, setPicking] = useState(false);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<RuleSetSummary[] | null>(null);
  const [confirmSwitch, setConfirmSwitch] = useState<RuleSetSummary | null>(null);

  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [docDraft, setDocDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const searchSeq = useRef(0);

  useEffect(() => {
    let alive = true;
    api
      .getRuleSet()
      .then((r) => {
        if (!alive) return;
        setRuleSet(r.ruleSet);
        setFields(r.fields);
        setLoaded(true);
      })
      .catch((e: Error) => {
        if (!alive) return;
        setError(e.message);
        setLoaded(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  const search = useCallback((q: string) => {
    const seq = ++searchSeq.current;
    api
      .getRulesCatalog(q)
      .then((r) => {
        if (seq !== searchSeq.current) return;
        setResults(r.ruleSets);
        setFields((prev) => (prev.length ? prev : r.fields));
      })
      .catch((e: Error) => {
        if (seq === searchSeq.current) setError(e.message);
      });
  }, []);

  // The picker opens by default for a commissioner whose league has not chosen yet.
  const pickerOpen = canEdit && (picking || (loaded && !ruleSet && !error));

  useEffect(() => {
    if (!pickerOpen) return;
    const timer = setTimeout(() => search(query), query ? 250 : 0);
    return () => clearTimeout(timer);
  }, [pickerOpen, query, search]);

  const hasEdits = Boolean(ruleSet && (ruleSet.documentUrl || Object.values(ruleSet.fields).some((f) => f.edited)));
  const dirty = Object.keys(drafts).length > 0 || docDraft !== null;

  function applyServerRuleSet(next: LeagueRuleSet, nextFields: RuleFieldDef[], note: string) {
    setRuleSet(next);
    setFields(nextFields);
    setDrafts({});
    setDocDraft(null);
    setPicking(false);
    setConfirmSwitch(null);
    setError(null);
    setMessage(note);
  }

  async function choose(entry: RuleSetSummary, replaceEdits = false) {
    if (hasEdits && !replaceEdits) {
      setConfirmSwitch(entry);
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await api.chooseRuleSet(entry.id, replaceEdits);
      applyServerRuleSet(res.ruleSet, res.fields, `Your league now starts from ${res.ruleSet.baseName}. Edit anything that is different for your league.`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!ruleSet) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const edits: Record<string, string | null> = {};
      for (const [key, text] of Object.entries(drafts)) edits[key] = text.trim() === '' ? null : text;
      const res = await api.updateRuleSet(edits, docDraft === null ? undefined : docDraft);
      applyServerRuleSet(res.ruleSet, res.fields, 'Rules saved.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function reset(key?: string) {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await api.resetRuleSet(key);
      applyServerRuleSet(res.ruleSet, res.fields, key ? 'Put back to the base value.' : 'All rules put back to the base values.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!loaded) return null;

  // ---- Visitors and players: read-only ------------------------------------
  if (!canEdit) {
    if (!ruleSet) return null;
    const filled = fields.filter((f) => ruleSet.fields[f.key]?.value);
    return (
      <div className="rulebook" data-testid="rulebook-readonly">
        <h3 className="rulebook-title">Basic rules</h3>
        <p className="rulebook-base">
          Based on {ruleSet.baseName}. Your commissioner may have changed some of them.
        </p>
        {ruleSet.documentUrl && (
          <p className="rulebook-doc">
            <a href={ruleSet.documentUrl} target="_blank" rel="noopener noreferrer">
              Read the league&apos;s full rulebook
            </a>{' '}
            (it wins over anything below)
          </p>
        )}
        {filled.length === 0 ? (
          <p className="rulebook-empty">No basic rules have been filled in yet.</p>
        ) : (
          <dl className="rulebook-list">
            {filled.map((f) => (
              <div key={f.key} className="rulebook-row">
                <dt>{splitRuleLabel(f.label).title}</dt>
                <dd>{ruleSet.fields[f.key].value}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    );
  }

  // ---- Commissioner ----------------------------------------------------------
  return (
    <div className="rulebook" data-testid="rulebook-admin">
      <h3 className="rulebook-title">Basic rules</h3>
      {error && <p className="error inline-error">{error}</p>}
      {message && <p className="message">{message}</p>}

      {pickerOpen ? (
        <div className="rulebook-picker">
          <p className="rulebook-help">
            Find the rulebook your league plays by. We copy its basic rules into your league. You can change any of
            them, and nothing you change affects other leagues.
          </p>
          <label className="rulebook-search">
            <span>Search rule sets</span>
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Name, nickname, state or region, e.g. USSSA, ASA, Maryland, East Coast"
              aria-label="Search rule sets"
            />
          </label>
          {confirmSwitch && (
            <div className="rulebook-confirm" role="alertdialog" aria-label="Replace edited rules">
              <p>
                You have edited rules or added a rulebook link. Switching to {confirmSwitch.name} replaces them with that
                rule set&apos;s values.
              </p>
              <div className="rules-actions">
                <button className="primary-btn" type="button" disabled={busy} onClick={() => void choose(confirmSwitch, true)}>
                  Replace my edits
                </button>
                <button className="link-btn" type="button" disabled={busy} onClick={() => setConfirmSwitch(null)}>
                  Keep my edits
                </button>
              </div>
            </div>
          )}
          {results === null ? (
            <p className="rulebook-empty">Loading rule sets…</p>
          ) : (
            <ul className="rulebook-results">
              {results.map((r) => (
                <li key={r.id} className="rulebook-result">
                  <div>
                    <strong>{r.name}</strong>
                    {r.region.length > 0 && <span className="rulebook-meta"> · {r.region.join(', ')}</span>}
                    {r.notes && <p className="rulebook-note">{r.notes}</p>}
                  </div>
                  <button
                    className="mini-btn"
                    type="button"
                    disabled={busy}
                    aria-label={`Use ${r.name}`}
                    onClick={() => void choose(r)}
                  >
                    Use this
                  </button>
                </li>
              ))}
            </ul>
          )}
          {ruleSet && (
            <button className="link-btn" type="button" onClick={() => { setPicking(false); setConfirmSwitch(null); }}>
              Cancel
            </button>
          )}
        </div>
      ) : (
        ruleSet && (
          <div className="rulebook-editor">
            <p className="rulebook-base">
              Starts from <strong>{ruleSet.baseName}</strong>. Last changed {formatDate(ruleSet.updatedAt)}. Empty means
              not specified.
            </p>
            <label className="rulebook-doc-field">
              <span>Link to your league&apos;s own rulebook (optional, wins over the rules below)</span>
              <input
                type="url"
                inputMode="url"
                value={docDraft ?? ruleSet.documentUrl ?? ''}
                onChange={(e) => setDocDraft(e.target.value)}
                placeholder="https://"
                aria-label="Link to your league's own rulebook"
              />
            </label>
            <div className="rulebook-fields">
              {fields.map((f) => {
                const current = ruleSet.fields[f.key] ?? { value: null, edited: false };
                const { title, hint } = splitRuleLabel(f.label);
                const shown = drafts[f.key] ?? current.value ?? '';
                return (
                  <div key={f.key} className="rulebook-field">
                    <label>
                      <span className="rulebook-field-title">
                        {title}
                        {current.edited && <span className="rulebook-edited"> (changed by you)</span>}
                      </span>
                      <textarea
                        rows={2}
                        maxLength={500}
                        value={shown}
                        placeholder={hint ? `Not specified, ${hint}` : 'Not specified'}
                        aria-label={title}
                        onChange={(e) => setDrafts((d) => ({ ...d, [f.key]: e.target.value }))}
                      />
                    </label>
                    {current.edited && (
                      <button className="link-btn" type="button" disabled={busy} onClick={() => void reset(f.key)} aria-label={`Reset ${title} to the base value`}>
                        Reset to base
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
            <div className="rules-actions">
              <button className="primary-btn" type="button" disabled={busy || !dirty} onClick={() => void save()}>
                {busy ? 'Saving…' : 'Save rules'}
              </button>
              <button className="link-btn" type="button" disabled={busy} onClick={() => { setQuery(''); setPicking(true); }}>
                Change rule set
              </button>
              {hasEdits && (
                <button className="link-btn" type="button" disabled={busy} onClick={() => void reset()}>
                  Reset all to base
                </button>
              )}
            </div>
          </div>
        )
      )}
    </div>
  );
}
