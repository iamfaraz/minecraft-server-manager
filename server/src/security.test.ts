import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import websocket from '@fastify/websocket';
import bcrypt from 'bcryptjs';
import WebSocket from 'ws';
import { registerApi } from './app.js';
import { issueToken, verifyToken } from './auth.js';
import { backupDir } from './backups.js';
import { realInside } from './files.js';
import { packUrlAllowed } from './modpacks/install.js';
import { isCrossSite, trustProxySetting } from './security.js';
import { oneLine } from './servers/instance.js';
import { getAppConfig, loadAppConfig } from './store.js';
import { generateSecret } from './totp.js';
import { users } from './users.js';

let app: FastifyInstance;
const routes: Array<{ method: string; url: string }> = [];
let owner: string;
const OWNER_PW = 'owner-password-1';

before(async () => {
  await loadAppConfig();
  getAppConfig().admin = { username: 'admin', passwordHash: await bcrypt.hash(OWNER_PW, 4) };
  await users.load();
  app = Fastify();
  await app.register(cookie);
  await app.register(multipart);
  await app.register(websocket);
  app.addHook('onRoute', (r) => {
    for (const m of [r.method].flat()) if (m !== 'HEAD' && m !== 'OPTIONS') routes.push({ method: m, url: r.url });
  });
  await registerApi(app);
  await app.ready();
  owner = `mcsm_session=${issueToken('admin')}`;
});
after(() => app.close());

let port = 0;
const listening = async () => {
  if (!port) {
    await app.listen({ port: 0, host: '127.0.0.1' });
    port = (app.server.address() as { port: number }).port;
  }
  return port;
};

const cookieOf = (res: { headers: Record<string, unknown> }) => {
  const set = [res.headers['set-cookie']].flat().find((c) => String(c).startsWith('mcsm_session='));
  return set ? String(set).split(';')[0] : undefined;
};

// Routes anyone may call: logging in, the public status page, and endpoints that authenticate in their own way.
const OPEN = new Set([
  'GET /api/auth/status',
  'POST /api/auth/setup',
  'POST /api/auth/login',
  'POST /api/auth/login/2fa',
  'POST /api/auth/logout',
  'GET /api/public/:token',
  'GET /api/v1/events', // websocket: authenticates on the socket
  'GET /ws', // websocket: closes unauthenticated sockets
]);

test('every other route refuses a request without a session or token', async () => {
  const checked: string[] = [];
  for (const r of routes) {
    const key = `${r.method} ${r.url}`;
    if (OPEN.has(key) || !r.url.startsWith('/api/')) continue;
    const url = r.url.replace(/:[A-Za-z]+/g, 'x').replace(/\*$/, 'x');
    const res = await app.inject({ method: r.method as any, url, payload: r.method === 'GET' || r.method === 'DELETE' ? undefined : {} });
    assert.ok([401, 403, 405].includes(res.statusCode), `${key} answered ${res.statusCode} without credentials`);
    checked.push(key);
  }
  assert.ok(checked.length > 100, `only ${checked.length} routes checked`);
});

test('cross-site requests riding on the cookie are refused; same-origin, scripts and tokens are not', async () => {
  const post = (headers: Record<string, string>) => app.inject({ method: 'PUT', url: '/api/servers/nope/public', headers: { cookie: owner, ...headers }, payload: {} });
  assert.equal((await post({ 'sec-fetch-site': 'cross-site' })).statusCode, 403);
  assert.equal((await post({ 'sec-fetch-site': 'same-site' })).statusCode, 403); // another port on the same host
  assert.equal((await post({ origin: 'http://evil.example', host: 'blockhost.lan:8080' })).statusCode, 403);
  // allowed through to the route (which then says the server doesn't exist)
  assert.equal((await post({ 'sec-fetch-site': 'same-origin' })).statusCode, 404);
  assert.equal((await post({ origin: 'http://blockhost.lan:8080', host: 'blockhost.lan:8080' })).statusCode, 404);
  assert.equal((await post({})).statusCode, 404);
  // reads are never blocked
  assert.equal((await app.inject({ method: 'GET', url: '/api/auth/status', headers: { cookie: owner, 'sec-fetch-site': 'cross-site' } })).statusCode, 200);
});

test('isCrossSite: Sec-Fetch-Site first, then Origin against Host or X-Forwarded-Host', () => {
  assert.equal(isCrossSite({ 'sec-fetch-site': 'same-origin', origin: 'http://other' }, 'a:1'), false);
  assert.equal(isCrossSite({ 'sec-fetch-site': 'none' }, 'a:1'), false);
  assert.equal(isCrossSite({ origin: 'null' }, 'a:1'), true);
  assert.equal(isCrossSite({ origin: 'https://mc.example.com', 'x-forwarded-host': 'mc.example.com' }, '127.0.0.1:8080'), false);
  assert.equal(isCrossSite({}, 'a:1'), false);
});

test('security headers are set', async () => {
  const r = await app.inject({ method: 'GET', url: '/api/auth/status' });
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
  assert.equal(r.headers['x-frame-options'], 'SAMEORIGIN');
  assert.match(String(r.headers['content-security-policy']), /frame-ancestors 'self'/);
});

test('proxy trust: private proxies by default, configurable', () => {
  assert.equal(trustProxySetting(undefined), 'loopback,linklocal,uniquelocal');
  assert.equal(trustProxySetting('true'), true);
  assert.equal(trustProxySetting('false'), false);
  assert.equal(trustProxySetting('10.0.0.5'), '10.0.0.5');
});

test('changing the password ends other sessions and keeps this one', async () => {
  const before = owner;
  const r = await app.inject({ method: 'POST', url: '/api/auth/password', headers: { cookie: before }, payload: { current: OWNER_PW, next: 'owner-password-2' } });
  assert.equal(r.statusCode, 200, r.body);
  const fresh = cookieOf(r)!;
  assert.ok(fresh);
  assert.equal((await app.inject({ method: 'GET', url: '/api/users', headers: { cookie: before } })).statusCode, 401);
  assert.equal((await app.inject({ method: 'GET', url: '/api/users', headers: { cookie: fresh } })).statusCode, 200);
  owner = fresh;
});

test('log out everywhere ends every session', async () => {
  const other = `mcsm_session=${issueToken('admin')}`;
  const r = await app.inject({ method: 'POST', url: '/api/auth/logout-all', headers: { cookie: owner } });
  assert.equal(r.statusCode, 200);
  for (const c of [owner, other]) assert.equal((await app.inject({ method: 'GET', url: '/api/users', headers: { cookie: c } })).statusCode, 401);
  owner = `mcsm_session=${issueToken('admin')}`;
  assert.equal((await app.inject({ method: 'GET', url: '/api/users', headers: { cookie: owner } })).statusCode, 200);
});

test('tokens from before session keys only work while the account has none; forged ones never', () => {
  assert.equal(verifyToken('s.YWRtaW4.99999999999999.AAAA'), null);
  assert.equal(verifyToken(`${issueToken('admin')}x`), null);
});

test('a deleted and re-created user does not inherit the old sessions', async () => {
  const mk = () => app.inject({ method: 'POST', url: '/api/users', headers: { cookie: owner }, payload: { username: 'reuse1', password: 'password123', role: 'viewer' } });
  const a = await mk();
  assert.equal(a.statusCode, 201, a.body);
  const old = `mcsm_session=${issueToken('reuse1')}`;
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/users/${a.json().id}`, headers: { cookie: owner } })).statusCode, 200);
  assert.equal((await mk()).statusCode, 201);
  assert.equal((await app.inject({ method: 'GET', url: '/api/auth/2fa', headers: { cookie: old } })).statusCode, 401);
});

test('logins are limited per account: 429 after 10 failures', async () => {
  let last = 0;
  for (let i = 0; i < 11; i++) {
    const r = await app.inject({ method: 'POST', url: '/api/auth/login', remoteAddress: `10.9.0.${i}`, payload: { username: 'victim-account', password: `guess-${i}` } });
    last = r.statusCode;
  }
  assert.equal(last, 429);
});

test('two-factor codes are limited per account: 429 after 5 wrong codes', async () => {
  const r0 = await app.inject({ method: 'POST', url: '/api/users', headers: { cookie: owner }, payload: { username: 'tfa1', password: 'password123', role: 'viewer' } });
  assert.equal(r0.statusCode, 201, r0.body);
  const u = users.byName('tfa1')!;
  u.totp = { secret: generateSecret(), enabled: true, recoveryHashes: [] };
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', remoteAddress: '10.8.0.1', payload: { username: 'tfa1', password: 'password123' } });
  const { mfaToken } = login.json();
  assert.ok(mfaToken, login.body);
  const codes: number[] = [];
  for (let i = 0; i < 6; i++) {
    const r = await app.inject({ method: 'POST', url: '/api/auth/login/2fa', remoteAddress: `10.8.1.${i}`, payload: { mfaToken, code: '000000' } });
    codes.push(r.statusCode);
  }
  assert.equal(codes[5], 429, codes.join(','));
});

test('replacing a working authenticator needs a code from it', async () => {
  const u = users.byName('tfa1')!;
  const s = `mcsm_session=${issueToken('tfa1')}`;
  const r = await app.inject({ method: 'POST', url: '/api/auth/2fa/setup', headers: { cookie: s }, payload: {} });
  assert.equal(r.statusCode, 403);
  assert.equal(u.totp?.pendingSecret, undefined);
});

test('the events socket holds a logged-in user to their role', async () => {
  const r0 = await app.inject({ method: 'POST', url: '/api/users', headers: { cookie: owner }, payload: { username: 'viewer9', password: 'password123', role: 'viewer', servers: [] } });
  assert.equal(r0.statusCode, 201, r0.body);
  const port = await listening();
  const open = (c: string, headers: Record<string, string> = {}) => new WebSocket(`ws://127.0.0.1:${port}/api/v1/events`, { headers: { cookie: c, ...headers } });
  const first = (ws: WebSocket) =>
    Promise.race([
      new Promise<any>((resolve) => ws.once('message', (m) => resolve(JSON.parse(String(m))))),
      new Promise((resolve) => ws.once('close', () => resolve('closed'))),
      new Promise((resolve) => setTimeout(() => resolve('silent'), 1000)),
    ]);
  const ws = open(`mcsm_session=${issueToken('viewer9')}`);
  const hello = await first(ws);
  ws.terminate();
  assert.equal(hello.event, 'hello');
  assert.ok(Array.isArray(hello.data.scopes), 'a non-owner session must not get owner (null) scopes');
  assert.ok(!hello.data.scopes.includes('servers:power'));
  // a page on another site can't use the cookie
  const xs = open(owner, { origin: 'http://evil.example' });
  const xsGot = await first(xs);
  xs.terminate();
  assert.equal(xsGot, 'silent');
  // a disabled account's cookie gets nothing
  const id = r0.json().id;
  const dis = await app.inject({ method: 'PUT', url: `/api/users/${id}`, headers: { cookie: owner }, payload: { disabled: true } });
  assert.equal(dis.statusCode, 200, dis.body);
  const ws2 = open(`mcsm_session=${issueToken('viewer9')}`);
  const got = await first(ws2);
  ws2.terminate();
  assert.equal(got, 'silent');
});

test('console commands stay on one line', () => {
  assert.equal(oneLine('kick Steve bye\nop Mallory'), 'kick Steve bye op Mallory');
  assert.equal(oneLine('/say hi\r\n'), 'say hi');
  assert.equal(oneLine('say a b'), 'say a b');
});

test('files: a new file under a symlinked folder cannot land outside the server', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcsm-sec-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'mcsm-out-'));
  fs.symlinkSync(outside, path.join(root, 'linked'));
  const inst = { root } as any;
  await assert.rejects(realInside(inst, 'linked/new-file.txt'), /escapes/);
  await assert.rejects(realInside(inst, 'linked/deeper/new.txt'), /escapes/);
  assert.equal(await realInside(inst, 'plain/new.txt'), path.join(root, 'plain/new.txt'));
});

test('backup ids cannot reach outside the backups folder', () => {
  assert.throws(() => backupDir('srv', '../../config'), /Invalid backup id/);
  assert.throws(() => backupDir('..', 'x'), /Invalid server id/);
  assert.throws(() => backupDir('srv', '..'), /Invalid backup id/);
  assert.ok(backupDir('srv', '20261230-120000-world').endsWith(path.join('srv', 'backups')));
});

test('modpack files download only from the hosts the pack format allows', () => {
  assert.equal(packUrlAllowed('https://cdn.modrinth.com/data/x/y.jar'), true);
  assert.equal(packUrlAllowed('https://github.com/a/b/releases/download/1/x.jar'), true);
  assert.equal(packUrlAllowed('http://cdn.modrinth.com/data/x/y.jar'), false);
  assert.equal(packUrlAllowed('https://169.254.169.254/latest/meta-data'), false);
  assert.equal(packUrlAllowed('https://user:pw@cdn.modrinth.com/x'), false);
  assert.equal(packUrlAllowed('file:///etc/passwd'), false);
});
