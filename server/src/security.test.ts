import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { LeagueRegistry } from './leagues.js';
import { createPlatformApp } from './platform.js';
import { LeagueStore } from './store.js';

const open: LeagueRegistry[] = [];
afterEach(() => {
  while (open.length) {
    try {
      open.pop()!.close();
    } catch {
      /* already closed */
    }
  }
});

function setup(secureCookies = false) {
  const dir = mkdtempSync(join(tmpdir(), 'oakdale-security-'));
  const store = new LeagueStore(dir);
  store.ensureAdmin('admin@oakdale.local', 'Commish', 'oakdale-admin-pass');
  const registry = new LeagueRegistry(dir, store);
  open.push(registry);
  return createPlatformApp(registry, {
    sessionSecret: 'test-master-secret',
    allowLeagueSignup: true,
    adminEmail: 'admin@oakdale.local',
    secureCookies,
  });
}

describe('browser protections', () => {
  it('sends protective headers on every answer and does not announce the framework', async () => {
    const res = await request(setup()).get('/api/leagues');
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['referrer-policy']).toBeTruthy();
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'self'");
    expect(res.headers['content-security-policy']).toContain("default-src 'self'");
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['strict-transport-security']).toBeUndefined();
  });

  it('asks browsers to stay on https in production', async () => {
    const res = await request(setup(true)).get('/api/leagues');
    expect(res.headers['strict-transport-security']).toContain('max-age=');
  });

  it('does not let other websites make signed-in requests', async () => {
    const app = setup();
    for (const path of ['/api/leagues', '/api/auth/me', '/api/l/nope/auth/me']) {
      const res = await request(app).get(path).set('Origin', 'https://evil.example');
      expect(res.headers['access-control-allow-origin']).toBeUndefined();
      expect(res.headers['access-control-allow-credentials']).toBeUndefined();
    }
  });
});

describe('bad input', () => {
  it('answers a sign-in with non-text values as a plain 400, not a crash', async () => {
    const app = setup();
    const res = await request(app).post('/api/auth/login').send({ email: { $ne: 1 }, password: [] });
    expect(res.status).toBe(400);
    expect(res.body.error).toBeTruthy();
    const reg = await request(app).post('/api/auth/register').send({ email: ['a@b.co'], name: 5, password: {} });
    expect(reg.status).toBe(400);
  });

  it('answers broken or oversized JSON with a short JSON error and no stack trace', async () => {
    const app = setup();
    const broken = await request(app).post('/api/auth/login').set('Content-Type', 'application/json').send('{not json');
    expect(broken.status).toBe(400);
    expect(broken.headers['content-type']).toContain('application/json');
    expect(broken.text).not.toContain('node_modules');
    const huge = await request(app)
      .post('/api/auth/login')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ email: 'a@b.co', password: 'x'.repeat(3 * 1024 * 1024) }));
    expect(huge.status).toBe(413);
    expect(huge.body.error).toBeTruthy();
    expect(huge.text).not.toContain('node_modules');
  });

  it('limits how long names, passwords and positions can be', async () => {
    const app = setup();
    const long = (n: number) => 'x'.repeat(n);
    const base = { email: 'long@example.com', name: 'Fine Name', password: 'password-123' };
    expect((await request(app).post('/api/auth/register').send({ ...base, name: long(81) })).status).toBe(400);
    expect((await request(app).post('/api/auth/register').send({ ...base, password: long(201) })).status).toBe(400);
    expect((await request(app).post('/api/auth/register').send({ ...base, email: `${long(250)}@example.com` })).status).toBe(400);
    const ok = await request(app).post('/api/auth/register').send({ ...base, name: long(80) });
    expect(ok.status).toBe(201);

    const admin = request.agent(app);
    await admin.post('/api/auth/login').send({ email: 'admin@oakdale.local', password: 'oakdale-admin-pass' }).expect(200);
    expect((await admin.post('/api/teams').send({ name: long(61) })).status).toBe(400);
    expect((await admin.post('/api/teams').send({ name: long(60) })).status).toBe(201);
    const team = (await admin.get('/api/teams')).body[0];
    expect((await admin.put(`/api/teams/${team.id}`).send({ name: long(61) })).status).toBe(400);
    expect((await admin.post('/api/players').send({ teamId: team.id, name: long(81), number: 1, position: 'P' })).status).toBe(400);
    expect((await admin.post('/api/players').send({ teamId: team.id, name: 'Ok', number: 1, position: long(31) })).status).toBe(400);
    expect((await admin.put('/api/auth/profile').send({ name: 'Commish', position: long(31) })).status).toBe(400);
  });
});
