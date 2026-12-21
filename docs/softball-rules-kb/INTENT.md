# INTENT: how this rules repository is meant to be used

Read this first if you are another session, app, or agent pulling from `softball-rules-kb/`.

## Owner's intent (David, 2026-12-18)
The softball app is multi-league. A **league commissioner** must be able to **search** a catalog of adult softball rule sets, **pick one**, and get a set of **basic rules for their own league that they can edit**. A commissioner anywhere (for example the east coast) should find the rule base their league actually uses, even if the app owner doesn't know those local rules.

## Two layers (do not mix them)
1. **Catalog (read-only, global).** `commissioner-ruleset-catalog.json`. One entry per base rule set (body + edition) with search metadata (name, aliases, region, tags) and `basic_rule_defaults`. Leagues never edit it. Only research updates it.
2. **League rules (per league, editable).** When a commissioner picks a rule set, copy its `basic_rule_defaults` into that league's own rows. The commissioner may change any field, clear it, or add a link to the league's own rules document. Editing a league copy never changes the catalog or any other league.

A `custom_blank` entry exists for leagues with their own book.

## Rules for anyone using this data
- `null` means **not specified**. Never guess or fill from another body.
- Bodies differ on basics (starting count, pitch arc, bat weight, pitching distance, run rule). Never reuse one body's value for another.
- The league's own document and edits always win over the catalog.
- **Do not carry Oakdale / Kerr Park specifics into any other league.** They belong only to David's own league's copy.
- Each value traces to a source and a confidence level in `softball-rules-kb.json` (`verbatim`, `extracted`, `partial`). Show "verify" cues for `partial`.
- Catalog gaps: NSA 2026 book, ISA book, Softball Canada rules (paywalled), WBSC appendices. Say so rather than fill in.

## Suggested tables (SQLite)
```sql
-- global, read-only catalog (loaded from commissioner-ruleset-catalog.json)
CREATE TABLE ruleset (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, body TEXT, edition TEXT,
  aliases_json TEXT, region_json TEXT, tags_json TEXT, notes TEXT
);
CREATE TABLE ruleset_default (
  ruleset_id TEXT NOT NULL REFERENCES ruleset(id),
  field_key TEXT NOT NULL, value TEXT,           -- NULL = not specified
  PRIMARY KEY (ruleset_id, field_key)
);

-- per league, editable by that league's commissioner only
CREATE TABLE league_rule (
  league_id INTEGER NOT NULL, field_key TEXT NOT NULL, value TEXT,
  based_on_ruleset_id TEXT,                      -- what it was copied from
  edited INTEGER NOT NULL DEFAULT 0,             -- 1 once changed from the default
  updated_by INTEGER, updated_at TEXT,
  PRIMARY KEY (league_id, field_key)
);
CREATE TABLE league_rule_meta (
  league_id INTEGER PRIMARY KEY, based_on_ruleset_id TEXT,
  league_document_url TEXT, notes TEXT
);
```

## Commissioner flow
1. "Choose your rules": search by name, alias (e.g. "ASA"), region or tag; list shows body, edition, region.
2. Preview the basic rules; pick one (or "My league's own rules").
3. Copy into `league_rule`; show the editable list (24 basic fields). Each field offers "reset to base value".
4. Optional link or upload of the league's own rulebook.
5. Players and visitors see the league's rules read-only on that league's page.

## Files
- `commissioner-ruleset-catalog.json`: search metadata + editable basic-rule defaults (use this for the app).
- `softball-rules-kb.json`: full detail with sources and confidence (reference/evidence).
- `comparison-matrix.md`, `league-rule-profile.md`, `README.md`: human docs.
