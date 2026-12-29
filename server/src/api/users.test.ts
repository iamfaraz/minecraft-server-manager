import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import websocket from '@fastify/websocket';
import { registerApi } from '../app.js';
import { issueToken } from '../auth.js';
import { audit } from '../audit.js';
import { getAppConfig, loadAppConfig } from '../store.js';
import { effectiveScopes, principalFor, users } from '../users.js';

let app: FastifyInstance;
let owner: string;

before(async () => {
  await loadAppConfig();
  getAppConfig().admin ??= { username: 'admin', passwordHash: 'unused' };
  await users.load();
  app = Fastify();
  await app.register(cookie);
  await app.register(multipart);
  await app.register(websocket);
  await registerApi(app);
  await app.ready();
  owner = `mcsm_session=${issueToken(getAppConfig().admin!.username)}`;
});
after(() => app.close());

const call = (method: string, url: string, cookieHeader: string, body?: unknown) =>
  app.inject({ method: method as any, url, headers: { cookie: cookieHeader }, ...(body ? { payload: body as any } : {}) });

async function mkUser(username: string, role: string, extra: Record<string, unknown> = {}) {
  const r = await call('POST', '/api/users', owner, { username, password: 'password123', role, ...extra });
  assert.equal(r.statusCode, 201, r.body);
  return { id: r.json().id as string, session: `mcsm_session=${issueToken(username)}` };
}

test('the owner creates users; passwords never come back', async () => {
  const r = await call('POST', '/api/users', owner, { username: 'mod1', password: 'password123', role: 'moderator' });
  assert.equal(r.statusCode, 201);
  assert.equal(r.json().passwordHash, undefined);
  assert.ok(r.json().effectiveScopes.includes('players:manage'));
  assert.equal((await call('POST', '/api/users', owner, { username: 'mod1', password: 'password123' })).statusCode, 409);
  assert.equal((await call('POST', '/api/users', owner, { username: getAppConfig().admin!.username, password: 'password123' })).statusCode, 409);
  assert.equal((await call('POST', '/api/users', owner, { username: 'short', password: 'x' })).statusCode, 400);
  const list = (await call('GET', '/api/users', owner)).json();
  assert.ok(list.users.every((u: any) => u.passwordHash === undefined && u.totp === undefined));
});

test('auth status reports the role and permissions of the logged-in user', async () => {
  const { session } = await mkUser('viewer1', 'viewer');
  const s = (await call('GET', '/api/auth/status', session)).json();
  assert.equal(s.user, 'viewer1');
  assert.equal(s.owner, false);
  assert.equal(s.role, 'viewer');
  assert.ok(s.scopes.includes('servers:read') && !s.scopes.includes('servers:power'));
  assert.equal((await call('GET', '/api/auth/status', owner)).json().owner, true);
});

test('roles are enforced on every route', async () => {
  const { session } = await mkUser('starter1', 'starter');
  assert.equal((await call('GET', '/api/servers', session)).statusCode, 200);
  // starters may power servers (404: no such server here) but not change settings or run commands
  assert.equal((await call('POST', '/api/servers/nope/start', session)).statusCode, 404);
  assert.equal((await call('PUT', '/api/servers/nope/properties', session, { properties: { motd: 'x' } })).statusCode, 403);
  assert.equal((await call('POST', '/api/servers/nope/command', session, { command: 'op me' })).statusCode, 403);
  assert.equal((await call('POST', '/api/servers', session, { name: 'x' })).statusCode, 403);
});

test('owner-only pages refuse other users', async () => {
  const { session } = await mkUser('mod2', 'moderator');
  for (const [m, u] of [['GET', '/api/users'], ['GET', '/api/audit'], ['GET', '/api/tokens'], ['GET', '/api/notifications']] as const)
    assert.equal((await call(m, u, session)).statusCode, 403, `${m} ${u}`);
});

test('a disabled user is logged out at once', async () => {
  const { id, session } = await mkUser('gone1', 'viewer');
  assert.equal((await call('GET', '/api/servers', session)).statusCode, 200);
  assert.equal((await call('PUT', `/api/users/${id}`, owner, { disabled: true })).statusCode, 200);
  assert.equal((await call('GET', '/api/servers', session)).statusCode, 401);
  assert.equal(principalFor('gone1'), null);
});

test('a deleted user is logged out at once', async () => {
  const { id, session } = await mkUser('gone2', 'viewer');
  assert.equal((await call('DELETE', `/api/users/${id}`, owner)).statusCode, 200);
  assert.equal((await call('GET', '/api/servers', session)).statusCode, 401);
});

test('a user limited to some servers loses manager-wide permissions and cannot reach other servers', async () => {
  const { session } = await mkUser('limited1', 'admin');
  users.byName('limited1')!.servers = ['s1']; // no real servers in the test data folder, so set it directly
  const p = principalFor('limited1')!;
  assert.deepEqual(p.servers, ['s1']);
  assert.ok(!p.scopes.includes('system:manage') && !p.scopes.includes('servers:create'));
  assert.deepEqual(effectiveScopes({ role: 'admin', servers: ['s1'] }), p.scopes);
  assert.equal((await call('GET', '/api/servers/s1/logs', session)).statusCode, 404); // allowed, just missing
  assert.equal((await call('GET', '/api/servers/s2/logs', session)).statusCode, 403);
  assert.equal((await call('GET', '/api/system', session)).statusCode, 403);
});

test('unknown servers are refused when limiting a user', async () => {
  const r = await call('POST', '/api/users', owner, { username: 'limited2', password: 'password123', role: 'viewer', servers: ['nope'] });
  assert.equal(r.statusCode, 400);
});

test('custom roles keep only the chosen permissions', async () => {
  const { session } = await mkUser('custom1', 'custom', { scopes: ['servers:read', 'bogus:scope'] });
  assert.deepEqual(principalFor('custom1')!.scopes, ['servers:read']);
  assert.equal((await call('GET', '/api/servers/x/backups', session)).statusCode, 403);
});

test('changes are written to the audit log with who made them, without passwords', async () => {
  const { session } = await mkUser('starter2', 'starter');
  await call('POST', '/api/servers/nope/start', session);
  const e = (await call('GET', '/api/audit?actor=starter2', owner)).json().entries;
  assert.equal(e[0].actor, 'starter2');
  assert.equal(e[0].via, 'session');
  assert.equal(e[0].serverId, 'nope');
  assert.equal(e[0].status, 404);
  const created = audit.list({ actor: getAppConfig().admin!.username }).find((x) => x.route === '/api/users');
  assert.ok(created);
  assert.ok(!JSON.stringify(audit.list()).includes('password123'));
});

test('refused requests from unknown callers are not recorded', async () => {
  const before = audit.list({ limit: 1000 }).length;
  await app.inject({ method: 'POST', url: '/api/servers/x/start' });
  assert.equal(audit.list({ limit: 1000 }).length, before);
});
