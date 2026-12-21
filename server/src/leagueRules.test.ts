import { describe, expect, it, beforeEach } from 'vitest';
import request from 'supertest';
import { createApp } from './app.js';
import { LeagueStore } from './store.js';
import { seedDemoUsers } from './demoUsers.js';
import {
  applyEdits,
  getCatalogEntry,
  getRuleFields,
  hasEdits,
  resetFields,
  searchCatalog,
  startFromBase,
  CUSTOM_BLANK_ID,
} from './leagueRules.js';

function makeApp() {
  const store = new LeagueStore(null);
  store.ensureAdmin('admin@oakdale.local', 'Commish', 'admin-password');
  seedDemoUsers(store, { log: { log: () => {}, warn: () => {} } });
  const app = createApp(store, { sessionSecret: 'test-secret' });
  return { app, store };
}

async function loginAs(app: ReturnType<typeof createApp>, email: string, password: string) {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/login').send({ email, password });
  expect(res.status).toBe(200);
  return agent;
}

describe('rules catalog search', () => {
  it('lists every rule set, with the blank option last', () => {
    const all = searchCatalog('');
    expect(all.length).toBeGreaterThanOrEqual(9);
    expect(all[all.length - 1].id).toBe(CUSTOM_BLANK_ID);
    expect(all.map((e) => e.id)).toContain('usas_2026_adult_slowpitch');
    expect(all.map((e) => e.id)).toContain('isa_2026_adult_slowpitch');
  });

  it('finds a rule set by nickname, body, region or tag', () => {
    expect(searchCatalog('ASA').map((e) => e.id)).toContain('usas_2026_adult_slowpitch');
    expect(searchCatalog('usssa').map((e) => e.id)).toContain('usssa_2026_slowpitch');
    expect(searchCatalog('maryland').map((e) => e.id)).toContain('isa_2026_adult_slowpitch');
    expect(searchCatalog('Alberta').map((e) => e.id)).toContain('softball_alberta_2026_slopitch');
    expect(searchCatalog('0-0 count').map((e) => e.id)).toContain('usssa_2026_slowpitch');
  });

  it('needs every word to match, and always still offers the blank option', () => {
    const none = searchCatalog('zzzz-not-a-rulebook');
    expect(none.map((e) => e.id)).toEqual([CUSTOM_BLANK_ID]);
    const narrow = searchCatalog('usssa 2026').map((e) => e.id);
    expect(narrow).toContain('usssa_2026_slowpitch');
    expect(narrow).not.toContain('usas_2026_adult_slowpitch');
  });
});

describe('league rule sets', () => {
  it('copies base defaults and keeps empty as not specified', () => {
    const rs = startFromBase('usssa_2026_slowpitch');
    expect(rs.fields.starting_count).toEqual({ value: '0-0', edited: false });
    expect(rs.fields.walk_rule.value).toBe('3 balls, 2 strikes');
    const usas = startFromBase('usas_2026_adult_slowpitch');
    expect(usas.fields.starting_count.value).toBe('1-1');
    // Never borrowed across bodies: WBSC lists no starting count, so it stays empty.
    expect(startFromBase('wbsc_2026_2029_slowpitch').fields.starting_count.value).toBeNull();
    // Every editable field exists for every league copy.
    for (const f of getRuleFields()) expect(rs.fields).toHaveProperty(f.key);
  });

  it('starts blank for a league with its own rules', () => {
    const rs = startFromBase(CUSTOM_BLANK_ID);
    expect(Object.values(rs.fields).every((f) => f.value === null)).toBe(true);
  });

  it('rejects an unknown rule set', () => {
    expect(() => startFromBase('nope')).toThrow('Unknown rule set');
  });

  it('marks a field edited only when it differs from the base, and can clear it', () => {
    const base = startFromBase('usssa_2026_slowpitch');
    const edited = applyEdits(base, { starting_count: '1-1' }, undefined);
    expect(edited.fields.starting_count).toEqual({ value: '1-1', edited: true });
    const same = applyEdits(edited, { starting_count: '0-0' }, undefined);
    expect(same.fields.starting_count.edited).toBe(false);
    const cleared = applyEdits(base, { arc_min_ft: '' }, undefined);
    expect(cleared.fields.arc_min_ft).toEqual({ value: null, edited: true });
    expect(hasEdits(base)).toBe(false);
    expect(hasEdits(edited)).toBe(true);
  });

  it('validates keys, lengths and links', () => {
    const base = startFromBase('usas_2026_adult_slowpitch');
    expect(() => applyEdits(base, { not_a_rule: 'x' }, undefined)).toThrow('Unknown rule');
    expect(() => applyEdits(base, { run_rule: 'x'.repeat(501) }, undefined)).toThrow('500 characters');
    expect(() => applyEdits(base, { run_rule: { a: 1 } }, undefined)).toThrow();
    expect(() => applyEdits(base, {}, 'javascript:alert(1)')).toThrow('http');
    expect(() => applyEdits(base, {}, 'not a link')).toThrow('http');
    expect(applyEdits(base, {}, 'https://example.com/rules.pdf').documentUrl).toBe('https://example.com/rules.pdf');
    expect(applyEdits(applyEdits(base, {}, 'https://example.com/r'), {}, '').documentUrl).toBeNull();
  });

  it('resets one field or all of them to the base value', () => {
    const base = startFromBase('usssa_2026_slowpitch');
    const edited = applyEdits(base, { starting_count: '1-1', run_rule: 'house rule' }, undefined);
    const one = resetFields(edited, 'starting_count');
    expect(one.fields.starting_count).toEqual({ value: '0-0', edited: false });
    expect(one.fields.run_rule.edited).toBe(true);
    const all = resetFields(edited);
    expect(hasEdits({ ...all, documentUrl: null })).toBe(false);
    expect(() => resetFields(edited, 'bogus')).toThrow('Unknown rule');
  });

  it('keeps the shipped catalog internally consistent', () => {
    const fieldKeys = new Set(getRuleFields().map((f) => f.key));
    for (const e of searchCatalog('')) {
      const entry = getCatalogEntry(e.id)!;
      for (const key of Object.keys(entry.defaults)) expect(fieldKeys.has(key)).toBe(true);
    }
  });
});

describe('rules API', () => {
  let app: ReturnType<typeof createApp>;
  let store: LeagueStore;
  beforeEach(() => {
    ({ app, store } = makeApp());
  });

  it('shows the catalog to anyone, including visitors', async () => {
    const res = await request(app).get('/api/rules-catalog?q=usssa');
    expect(res.status).toBe(200);
    expect(res.body.ruleSets.map((r: { id: string }) => r.id)).toContain('usssa_2026_slowpitch');
    expect(res.body.fields.length).toBe(getRuleFields().length);
    const one = await request(app).get('/api/rules-catalog/usssa_2026_slowpitch');
    expect(one.status).toBe(200);
    expect(one.body.ruleSet.defaults.starting_count).toBe('0-0');
    expect((await request(app).get('/api/rules-catalog/nope')).status).toBe(404);
  });

  it('starts with no rule set chosen, visible to everyone', async () => {
    const res = await request(app).get('/api/rule-set');
    expect(res.status).toBe(200);
    expect(res.body.ruleSet).toBeNull();
  });

  it('lets only the commissioner choose, edit and reset', async () => {
    const visitor = request(app);
    expect((await visitor.put('/api/rule-set/base').send({ baseId: 'usas_2026_adult_slowpitch' })).status).toBe(401);

    const manager = await loginAs(app, 'manager@oakdale.local', 'ManagerTest2026');
    expect((await manager.put('/api/rule-set/base').send({ baseId: 'usas_2026_adult_slowpitch' })).status).toBe(403);
    expect((await manager.put('/api/rule-set/fields').send({ fields: {} })).status).toBe(403);
    expect((await manager.post('/api/rule-set/reset').send({})).status).toBe(403);
    expect(store.getRuleSet()).toBeNull();

    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    const picked = await admin.put('/api/rule-set/base').send({ baseId: 'usas_2026_adult_slowpitch' });
    expect(picked.status).toBe(200);
    expect(picked.body.ruleSet.fields.starting_count.value).toBe('1-1');

    const edited = await admin
      .put('/api/rule-set/fields')
      .send({ fields: { starting_count: '0-0' }, documentUrl: 'https://example.com/our-rules.pdf' });
    expect(edited.status).toBe(200);
    expect(edited.body.ruleSet.fields.starting_count).toEqual({ value: '0-0', edited: true });
    expect(edited.body.ruleSet.documentUrl).toBe('https://example.com/our-rules.pdf');

    // Everyone can read the league's rules, read-only.
    const seen = await request(app).get('/api/rule-set');
    expect(seen.body.ruleSet.fields.starting_count.value).toBe('0-0');

    const reset = await admin.post('/api/rule-set/reset').send({ fieldKey: 'starting_count' });
    expect(reset.body.ruleSet.fields.starting_count).toEqual({ value: '1-1', edited: false });
  });

  it('asks before replacing edited rules when switching rule sets', async () => {
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    await admin.put('/api/rule-set/base').send({ baseId: 'usas_2026_adult_slowpitch' });
    await admin.put('/api/rule-set/fields').send({ fields: { run_rule: 'house run rule' } });

    const blocked = await admin.put('/api/rule-set/base').send({ baseId: 'usssa_2026_slowpitch' });
    expect(blocked.status).toBe(409);
    expect(blocked.body.needsConfirm).toBe(true);
    expect(store.getRuleSet()!.baseId).toBe('usas_2026_adult_slowpitch');

    const ok = await admin.put('/api/rule-set/base').send({ baseId: 'usssa_2026_slowpitch', replaceEdits: true });
    expect(ok.status).toBe(200);
    expect(ok.body.ruleSet.baseId).toBe('usssa_2026_slowpitch');
    expect(ok.body.ruleSet.fields.run_rule.edited).toBe(false);
  });

  it('needs a rule set before editing, and refuses bad input', async () => {
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    expect((await admin.put('/api/rule-set/fields').send({ fields: { run_rule: 'x' } })).status).toBe(409);
    expect((await admin.post('/api/rule-set/reset').send({})).status).toBe(409);
    expect((await admin.put('/api/rule-set/base').send({ baseId: 'nope' })).status).toBe(400);
    expect((await admin.put('/api/rule-set/base').send({})).status).toBe(400);

    await admin.put('/api/rule-set/base').send({ baseId: CUSTOM_BLANK_ID });
    expect((await admin.put('/api/rule-set/fields').send({ fields: { bogus: 'x' } })).status).toBe(400);
    expect((await admin.put('/api/rule-set/fields').send({ fields: ['x'] })).status).toBe(400);
    expect((await admin.put('/api/rule-set/fields').send({ fields: {}, documentUrl: 'ftp://x' })).status).toBe(400);
    expect((await admin.post('/api/rule-set/reset').send({ fieldKey: 5 })).status).toBe(400);
  });

  it('keeps one league’s rules out of every other league', async () => {
    const other = makeApp();
    const admin = await loginAs(app, 'admin@oakdale.local', 'admin-password');
    await admin.put('/api/rule-set/base').send({ baseId: 'nsa_2026_adult_slowpitch' });
    expect(store.getRuleSet()!.baseId).toBe('nsa_2026_adult_slowpitch');
    expect(other.store.getRuleSet()).toBeNull();
    expect((await request(other.app).get('/api/rule-set')).body.ruleSet).toBeNull();
  });
});
