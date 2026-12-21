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
- Catalog gaps: Softball Canada rules (paywalled), WBSC appendices, ISA ball COR/compression, regional and city books. Say so rather than fill in.

## As built (branch `feature/league-rules-catalog`, pushed 2026-12-21, not merged or deployed)
The app uses one database per league, so no league id column is needed.
- **Catalog:** a generated module, `server/src/rulesCatalogData.ts` (from `commissioner-ruleset-catalog.json` via `node scripts/generate-rules-catalog.mjs`). It is a .ts file on purpose, because Node refuses some JSON imports in the production build. Search logic is in `server/src/leagueRules.ts`.
- **League copy:** stored in that league's own database as the `ruleSet` setting (JSON: base id and name, the 24 fields each with `value` and `edited`, optional `documentUrl`, `updatedAt`). Oakdale starts with none chosen; its older free-text rules stay as they are.
- **API (per league, under `/api/l/<slug>/` for other leagues):**
  - `GET /api/rules-catalog?q=` and `GET /api/rules-catalog/:id`: public.
  - `GET /api/rule-set`: public read of the league's rules.
  - `PUT /api/rule-set/base` (commissioner): copy a rule set; asks for confirmation before replacing edits.
  - `PUT /api/rule-set/fields` (commissioner): edit fields and the league rulebook link.
  - `POST /api/rule-set/reset` (commissioner): reset one field or all.
- **Screens:** the Rules panel shows read-only basic rules to everyone and the search, picker and editor to the commissioner. The setup checklist step is "Choose your league rules".
- **Refreshing the catalog:** edit the research JSON, run the generator, rerun the tests. Do not hand-edit `rulesCatalogData.ts`.

## Commissioner flow
1. "Choose your rules": search by name, alias (e.g. "ASA"), region or tag; list shows body, edition, region.
2. Preview the basic rules; pick one (or "My league's own rules").
3. Copy into the league's own database; show the editable list (24 basic fields). Each field offers "reset to base value".
4. Optional link or upload of the league's own rulebook.
5. Players and visitors see the league's rules read-only on that league's page.

## Files
- `commissioner-ruleset-catalog.json`: search metadata + editable basic-rule defaults (use this for the app).
- `softball-rules-kb.json`: full detail with sources and confidence (reference/evidence).
- `comparison-matrix.md`, `league-rule-profile.md`, `README.md`: human docs.
