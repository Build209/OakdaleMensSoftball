# Adult Softball Rules Knowledge Base

Reference rule base for the softball league app. Goal: a league anywhere (for example on the East Coast) can pick the exact rule set it plays by, even if you have never heard of its local rules.

As of 2026-12-18. Machine-readable copy: `softball-rules-kb.json`. Every value has a rule reference, a source, and a confidence level.

## The core idea: a league's rules are a stack, not a name

"We play USSSA" is not enough. Examples from real leagues (see `league-rule-profile.md`): a Maryland county plays the ISA book but forbids stealing and tests bats at 220 psi; a Minnesota league plays USSSA but ends games at 65 minutes with a 3-ball walk; college intramurals play USSSA with 65 ft bases and a 1-1 count. So the app should model rules as layers:

1. **Base rule set** = governing body + edition year (for example USA Softball 2026).
2. **Class/division** = run rules, home run limits and defenders change by class (Men's C, Coed Rec, Senior 55+).
3. **League overrides** = the league's own document. It always wins.
4. **Anything unspecified stays "not specified"**, never guessed.

## What is in the data

| Rule set id | Body | Edition read | Notes |
|---|---|---|---|
| `usas_2026_adult_slowpitch` | USA Softball | 2026 | Best covered; key values re-read verbatim |
| `usssa_2026_slowpitch` | USSSA | 2026 | Run-rule and home-run tables by class |
| `nsa_2026_adult_slowpitch` | NSA | 2026 | Read in full (114 pp). Older `nsa_2024_adult_slowpitch` kept, marked superseded |
| `isa_2026_adult_slowpitch` | ISA (Independent Sports Association) | 2017-2025 copyright, file named 2026 Updated | Read in full (127 pp). 1-1 count with no extra foul; stealing allowed |
| `ssusa_2026_senior` | Senior Softball-USA | 2026 | Age divisions 40+ to 85+ |
| `wbsc_2026_2029_slowpitch` | WBSC | 2026-2029 | International; appendices not read |
| `spn_2025_slopitch` | Slo-Pitch National (Canada) | 2025 | National championship rules |
| `softballnation_2025_slowpitch` | SoftballNation (Virginia) | 2025 | Regional East Coast body |
| `softball_alberta_2026_slopitch` | Softball Alberta (cites Softball Canada) | 2026 | Softball Canada's own book is paywalled |

Also: 16-inch (Chicago) variant, a catalog of 7 real local-override examples, 6 known conflicts between bodies, and the league profile questionnaire.

## Biggest differences to know about (confirmed in the sources)

- **Starting count:** USSSA national book 0-0; USA Softball, NSA, SSUSA, Slo-Pitch National 1-1; ISA 1-1 with no extra foul.
- **Pitch arc:** USA Softball 6-10 ft (Senior 12); NSA 6-10; SSUSA, WBSC, Slo-Pitch National 6-12; USSSA 3-10. Older ASA books used 6-12 and some leagues still do.
- **Bat weight:** USSSA max 31 oz; USA Softball, NSA, SSUSA max 38 oz. All max 34 in.
- **Foul with two strikes:** USA Softball, NSA, SoftballNation: out. SSUSA: one waste foul allowed. USSSA: unusual wording, verify.
- **Run rule:** USA Softball default 20/3, 15/4, 10/5; NSA 15/3, 12/4, 10/5 (Men's A and B 20/20/12); ISA Open/Elite 20/15/12, others 15/12/10; USSSA depends on class; WBSC 20/4, 15/5.

## Using it in the app

Suggested tables (the app is on SQLite, so these map directly):

```sql
CREATE TABLE rule_body (id TEXT PRIMARY KEY, name TEXT, region TEXT, website TEXT);
CREATE TABLE rule_set (id TEXT PRIMARY KEY, body_id TEXT, edition TEXT, format TEXT, applies_to TEXT);
CREATE TABLE rule_param (
  rule_set_id TEXT, param_key TEXT,        -- e.g. 'pitching.arc_min_ft'
  value_json TEXT, rule_ref TEXT, source_id TEXT,
  confidence TEXT CHECK (confidence IN ('verbatim','extracted','partial')),
  PRIMARY KEY (rule_set_id, param_key));
CREATE TABLE rule_source (id TEXT PRIMARY KEY, title TEXT, url TEXT, publisher TEXT, edition TEXT, access TEXT);
-- one row per league: which base it starts from, plus its own overrides
CREATE TABLE league_rule_profile (
  league_id INTEGER PRIMARY KEY, rule_set_id TEXT, division_class TEXT,
  overrides_json TEXT,            -- keys from league_rule_profile_fields
  league_document_url TEXT, updated_at TEXT);
```

Effective rule lookup: take the league override if present, else the base `rule_param`, else "not specified". Show the source and confidence in the UI so a commissioner can see where a number came from.

Commissioner flow: in the "Set up your league" checklist (already in your accounts plan), add a step "Choose your rules": pick body and edition, pick class, then review the questionnaire (`league_rule_profile_fields`) and record any league-specific differences. Rules are public to anyone browsing the league, like schedules and standings.

## Reliability and what is NOT covered

Confidence levels: `verbatim` (exact wording confirmed, 47 values), `extracted` (read once from an excerpt, 124), `partial` (ambiguous, unusual or incomplete, 16; verify before using for scoring logic).

Gaps (also in the JSON `research_gaps`):
- NSA 2026 and ISA books were read in full text from copies David downloaded (2026-12-21). The ISA public URL is not recorded; ISA ball COR/compression is not extracted.
- Softball Canada's slo-pitch rules are behind a paid subscription and were not read.
- WBSC appendices (field, bat, ball) not read; USSSA and SSUSA each have unread tails.
- Other regional bodies, state/metro USA Softball rules, NIRSA, and church-league books are not yet covered.
- Rulebooks were read through a text-extraction tool, not by eye. Treat `extracted` values as "very likely right, confirm before relying on them for a dispute."

Rulebooks are copyrighted. This base stores facts and short references with links, not copied text. Link to the source for the full rule.

## Suggested next steps

1. (Done 2026-12-21) NSA 2026 and ISA folded in.
2. Add any league you know (for example Oakdale's own rules) as the first `league_rule_profile`.
3. Re-check yearly: USA Softball and USSSA publish changes each November/January.
