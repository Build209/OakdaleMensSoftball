/**
 * League rules, in two layers.
 *
 * 1. The catalog (read-only, same for every league): base rule sets such as USA Softball,
 *    USSSA, NSA and ISA, each with default values for a fixed list of basic rules.
 * 2. A league's own copy: when the commissioner picks a rule set, its defaults are copied
 *    into that league's database. The commissioner can then edit any field, clear it, or
 *    reset it to the base value. Editing never touches the catalog or another league.
 *
 * `null` always means "not specified". Nothing is guessed or borrowed from another body.
 */
import { RULES_CATALOG_DATA } from './rulesCatalogData.js';

export interface RuleFieldDef {
  key: string;
  label: string;
  type: string;
  options?: string[];
  why?: string;
}

export interface CatalogEntry {
  id: string;
  name: string;
  aliases: string[];
  body: string | null;
  edition: string | null;
  region: string[];
  tags: string[];
  notes: string;
  defaults: Record<string, string | null>;
}

export interface RulesCatalogData {
  asOf: string;
  fields: RuleFieldDef[];
  entries: CatalogEntry[];
}

export interface CatalogSummary {
  id: string;
  name: string;
  aliases: string[];
  edition: string | null;
  region: string[];
  tags: string[];
  notes: string;
}

export interface LeagueRuleField {
  value: string | null;
  /** True once the commissioner changed it from the base value. */
  edited: boolean;
}

export interface LeagueRuleSet {
  baseId: string;
  baseName: string;
  fields: Record<string, LeagueRuleField>;
  /** Link to the league's own rulebook. It wins over the base rule set. */
  documentUrl: string | null;
  updatedAt: string;
}

export const CUSTOM_BLANK_ID = 'custom_blank';
export const MAX_VALUE_LENGTH = 500;
export const MAX_URL_LENGTH = 500;

const catalog = RULES_CATALOG_DATA;
const fieldKeys = new Set(catalog.fields.map((f) => f.key));

export function getRuleFields(): RuleFieldDef[] {
  return catalog.fields;
}

export function getCatalogAsOf(): string {
  return catalog.asOf;
}

export function getCatalogEntry(id: string): CatalogEntry | undefined {
  return catalog.entries.find((e) => e.id === id);
}

function summarize(e: CatalogEntry): CatalogSummary {
  return {
    id: e.id,
    name: e.name,
    aliases: e.aliases,
    edition: e.edition,
    region: e.region,
    tags: e.tags,
    notes: e.notes,
  };
}

function haystack(e: CatalogEntry): string {
  return [e.name, e.body ?? '', e.edition ?? '', ...e.aliases, ...e.region, ...e.tags].join(' ').toLowerCase();
}

/**
 * Search the catalog by name, nickname (for example "ASA"), body, region or tag.
 * Every word typed must match something. An empty search lists everything. The blank
 * "my league's own rules" option is always last and always offered.
 */
export function searchCatalog(query?: string): CatalogSummary[] {
  const words = (query ?? '')
    .toLowerCase()
    .split(/[^a-z0-9.+-]+/)
    .filter(Boolean);
  const custom = catalog.entries.find((e) => e.id === CUSTOM_BLANK_ID);
  const rest = catalog.entries.filter((e) => e.id !== CUSTOM_BLANK_ID);
  const hits = words.length === 0 ? rest : rest.filter((e) => words.every((w) => haystack(e).includes(w)));
  const out = hits.map(summarize);
  if (custom) out.push(summarize(custom));
  return out;
}

/** Defaults for every editable field, with null for anything the base does not specify. */
function defaultsFor(entry: CatalogEntry): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const f of catalog.fields) out[f.key] = entry.defaults[f.key] ?? null;
  return out;
}

/** Copy a base rule set into a fresh league rule set. Throws if the id is unknown. */
export function startFromBase(baseId: string, now: Date = new Date()): LeagueRuleSet {
  const entry = getCatalogEntry(baseId);
  if (!entry) throw new Error('Unknown rule set');
  const defaults = defaultsFor(entry);
  const fields: Record<string, LeagueRuleField> = {};
  for (const [key, value] of Object.entries(defaults)) fields[key] = { value, edited: false };
  return { baseId: entry.id, baseName: entry.name, fields, documentUrl: null, updatedAt: now.toISOString() };
}

/** True if the commissioner has changed anything from the base values or added a document link. */
export function hasEdits(ruleSet: LeagueRuleSet | null): boolean {
  if (!ruleSet) return false;
  return Boolean(ruleSet.documentUrl) || Object.values(ruleSet.fields).some((f) => f.edited);
}

function cleanValue(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'string' && typeof raw !== 'number') throw new Error('Each rule must be text, a number, or empty');
  const text = String(raw).trim();
  if (text.length > MAX_VALUE_LENGTH) throw new Error(`Each rule must be ${MAX_VALUE_LENGTH} characters or fewer`);
  return text === '' ? null : text;
}

function cleanUrl(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'string') throw new Error('The rulebook link must be text');
  const text = raw.trim();
  if (text === '') return null;
  if (text.length > MAX_URL_LENGTH) throw new Error(`The rulebook link must be ${MAX_URL_LENGTH} characters or fewer`);
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error('The rulebook link must be a web address starting with http:// or https://');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('The rulebook link must be a web address starting with http:// or https://');
  }
  return url.toString();
}

/**
 * Apply commissioner edits. `edits` maps a field key to its new value (null or empty clears it).
 * A field counts as edited only when it differs from the base value.
 */
export function applyEdits(
  current: LeagueRuleSet,
  edits: Record<string, unknown>,
  documentUrl: unknown | undefined,
  now: Date = new Date(),
): LeagueRuleSet {
  const base = getCatalogEntry(current.baseId);
  const baseDefaults = base ? defaultsFor(base) : {};
  const fields: Record<string, LeagueRuleField> = {};
  for (const [k, v] of Object.entries(current.fields)) fields[k] = { ...v };
  for (const [key, raw] of Object.entries(edits)) {
    if (!fieldKeys.has(key)) throw new Error(`Unknown rule: ${key}`);
    const value = cleanValue(raw);
    fields[key] = { value, edited: value !== (baseDefaults[key] ?? null) };
  }
  return {
    ...current,
    fields,
    documentUrl: documentUrl === undefined ? current.documentUrl : cleanUrl(documentUrl),
    updatedAt: now.toISOString(),
  };
}

/** Put one field (or all fields when no key is given) back to the base value. */
export function resetFields(current: LeagueRuleSet, key?: string, now: Date = new Date()): LeagueRuleSet {
  const base = getCatalogEntry(current.baseId);
  if (!base) throw new Error('The base rule set is no longer in the catalog');
  const baseDefaults = defaultsFor(base);
  const fields: Record<string, LeagueRuleField> = {};
  for (const [k, v] of Object.entries(current.fields)) fields[k] = { ...v };
  if (key !== undefined) {
    if (!fieldKeys.has(key)) throw new Error(`Unknown rule: ${key}`);
    fields[key] = { value: baseDefaults[key] ?? null, edited: false };
  } else {
    for (const k of Object.keys(baseDefaults)) fields[k] = { value: baseDefaults[k] ?? null, edited: false };
  }
  return { ...current, fields, updatedAt: now.toISOString() };
}
