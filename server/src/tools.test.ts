import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import websocket from '@fastify/websocket';
import { registerApi } from './app.js';
import { issueToken } from './auth.js';
import { raiseAlert } from './events.js';
import { Notifier } from './notify.js';
import { ServerInstance } from './servers/instance.js';
import { manager } from './servers/manager.js';
import { copyRecord } from './servers/templates.js';
import type { ServerRecord } from './servers/types.js';
import { chunkyWorld, parseChunky, tickingAreaCommand } from './servers/worldTools.js';
import { serverRoot } from './store.js';
import { getAppConfig, loadAppConfig } from './store.js';
import { encrypt, generateVapid, vapidAuth, validSubscription } from './webpush.js';

/* ------------------------------ web push ------------------------------ */

/** A browser's side: a key pair and auth secret, and RFC 8291 decryption. */
function fakeBrowser() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = crypto.randomBytes(16);
  const sub = { endpoint: 'https://push.example.com/send/abc', keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } };
  const decrypt = (body: Buffer) => {
    const salt = body.subarray(0, 16);
    const idlen = body[20];
    const asPublic = body.subarray(21, 21 + idlen);
    const ct = body.subarray(21 + idlen);
    const secret = ecdh.computeSecret(asPublic);
    const ikm = Buffer.from(crypto.hkdfSync('sha256', secret, auth, Buffer.concat([Buffer.from('WebPush: info\0'), ecdh.getPublicKey(), asPublic]), 32));
    const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
    const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
    const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
    d.setAuthTag(ct.subarray(ct.length - 16));
    const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
    assert.equal(plain[plain.length - 1], 2, 'last-record padding delimiter');
    return plain.subarray(0, plain.length - 1).toString();
  };
  return { sub, decrypt };
}

test('push payloads decrypt on the browser side (RFC 8291)', () => {
  const b = fakeBrowser();
  const body = encrypt(Buffer.from('{"title":"hi"}'), b.sub);
  assert.equal(body.readUInt32BE(16), 4096);
  assert.equal(b.decrypt(body), '{"title":"hi"}');
  assert.ok(validSubscription(b.sub));
  assert.ok(!validSubscription({ endpoint: 'http://x', keys: b.sub.keys }));
});

test('the VAPID header is an ES256 JWT for the push service origin', () => {
  const k = generateVapid();
  const h = vapidAuth('https://fcm.googleapis.com/fcm/send/xyz', k, 1_000_000);
  const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(h)!;
  assert.ok(m);
  const claims = JSON.parse(Buffer.from(m[2], 'base64url').toString());
  assert.equal(claims.aud, 'https://fcm.googleapis.com');
  assert.equal(claims.exp, 1_000_000 + 12 * 3600);
  assert.equal(m[4], k.publicKey);
  const raw = Buffer.from(k.publicKey, 'base64url');
  const pub = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') }, format: 'jwk' });
  assert.ok(crypto.verify('sha256', Buffer.from(`${m[1]}.${m[2]}`), { key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(m[3], 'base64url')));
});

test('a push channel sends encrypted alerts and turns itself off when the browser unsubscribes', async () => {
  const b = fakeBrowser();
  const bodies: Buffer[] = [];
  const statuses = [201, 410];
  const impl = (async (_url: string, init: RequestInit) => {
    bodies.push(Buffer.from(init.body as Uint8Array));
    assert.equal((init.headers as Record<string, string>)['content-encoding'], 'aes128gcm');
    return new Response(null, { status: statuses.shift() ?? 201 });
  }) as unknown as typeof fetch;
  const n = new Notifier(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'push-')), 'n.json'), impl, 0);
  await n.load();
  n.attach();
  await assert.rejects(n.create({ kind: 'webpush', name: 'Phone', events: ['server.crashed'] }), /Turn on push/);
  const c = await n.create({ kind: 'webpush', name: 'Phone', push: b.sub, events: ['server.crashed'] });
  assert.equal(c.url, b.sub.endpoint);
  raiseAlert({ kind: 'server.crashed', level: 'error', title: 'Server crashed', message: 'It stopped.', serverId: 's1', serverName: 'Gondor' });
  await new Promise((r) => setTimeout(r, 50));
  const shown = JSON.parse(b.decrypt(bodies[0]));
  assert.equal(shown.title, 'Gondor: Server crashed');
  assert.equal(shown.url, '/servers/s1');
  raiseAlert({ kind: 'server.crashed', level: 'error', title: 'Server crashed', message: 'Again.', serverId: 's1', serverName: 'Gondor' });
  await new Promise((r) => setTimeout(r, 50));
  const after = n.list().find((x) => x.id === c.id)!;
  assert.equal(after.enabled, false);
  assert.match(after.lastError!.message, /no longer subscribed/);
});

/* ------------------------------ world tools ------------------------------ */

test('ticking area commands are checked', () => {
  assert.equal(tickingAreaCommand({ name: 'farm', shape: 'circle', x: 10, y: 64, z: -5, radius: 2 }), 'tickingarea add circle 10 64 -5 2 farm');
  assert.equal(tickingAreaCommand({ name: 'base', x: 0, z: 0, x2: 31, z2: 31, preload: true }), 'tickingarea add 0 0 0 31 0 31 base true');
  assert.throws(() => tickingAreaCommand({ name: 'bad name', shape: 'circle', x: 0, z: 0, radius: 1 }), /Names/);
  assert.throws(() => tickingAreaCommand({ name: 'big', x: 0, z: 0, x2: 500, z2: 500 }), /100 chunks/);
  assert.throws(() => tickingAreaCommand({ name: 'r', shape: 'circle', x: 0, z: 0, radius: 9 }), /1 to 4/);
  assert.throws(() => tickingAreaCommand({ name: 'x; op me', shape: 'circle', x: 0, z: 0, radius: 1 }), /Names/);
});

test('Chunky progress lines are read', () => {
  assert.deepEqual(parseChunky('[12:00:00 INFO]: [Chunky] Task running for world. Processed: 12,345 chunks (5.67%), ETA: 0:10:12, Rate: 210.3 cps, Current: 12, -4'), { world: 'world', chunks: 12345, percent: 5.67, eta: '0:10:12', rate: 210.3, done: false });
  assert.deepEqual(parseChunky('[Chunky] Task finished for minecraft:overworld. Processed: 50000 chunks (100.00%), Total time: 0:12:34'), { world: 'minecraft:overworld', chunks: 50000, percent: 100, eta: null, rate: null, done: true });
  assert.equal(parseChunky('Steve joined the game'), null);
});

/* ------------------------------ clone and templates ------------------------------ */

const rec = (id: string): ServerRecord => ({
  id, name: 'Rohan', edition: 'java', type: 'PAPER', version: '1.21.4', port: 25565, levelName: 'world', autoStart: true, restartOnCrash: true, geyser: false,
  backup: { schedule: 'off', keep: 5, scope: 'world' }, installed: true, lastRunning: true, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
  publicPage: { enabled: true, token: 'secret-token', showPlayers: true }, chatBridge: { enabled: true, channelId: '123456789012345678', joins: true }, map: { bluemapPort: 8100 },
  schedules: [{ id: 'abcd1234', name: 'Nightly', enabled: true, action: 'restart', when: { kind: 'daily', time: '04:00' }, lastRunAt: '2026-01-01T04:00:00Z', lastResult: 'ok' }],
});

test('a copy keeps settings but not what belongs to the original', () => {
  const c = copyRecord(rec('a'), 'b', 'Copy');
  assert.equal(c.id, 'b');
  assert.equal(c.publicPage, undefined);
  assert.equal(c.chatBridge, undefined);
  assert.equal(c.map, undefined);
  assert.equal(c.lastRunning, false);
  assert.equal(c.autoStart, false);
  assert.equal(c.schedules![0].lastRunAt, undefined);
  assert.equal(c.schedules![0].name, 'Nightly');
  assert.equal(chunkyWorld(new ServerInstance(rec('a')), 'nether'), 'world_nether');
  assert.equal(chunkyWorld(new ServerInstance({ ...rec('a'), type: 'FABRIC' }), 'end'), 'minecraft:the_end');
});

let app: FastifyInstance;
let owner: string;
before(async () => {
  await loadAppConfig();
  getAppConfig().admin ??= { username: 'admin', passwordHash: 'unused' };
  const inst = new ServerInstance(rec('clone-src'));
  (manager as unknown as { instances: Map<string, ServerInstance> }).instances.set('clone-src', inst);
  const root = serverRoot('clone-src');
  await fsp.mkdir(path.join(root, 'world', 'region'), { recursive: true });
  await fsp.mkdir(path.join(root, 'plugins'), { recursive: true });
  await fsp.mkdir(path.join(root, 'logs'), { recursive: true });
  await fsp.writeFile(path.join(root, 'world', 'region', 'r.0.0.mca'), 'region');
  await fsp.writeFile(path.join(root, 'plugins', 'Essentials.jar'), 'jar');
  await fsp.writeFile(path.join(root, 'server.properties'), 'motd=hi');
  await fsp.writeFile(path.join(root, 'logs', 'latest.log'), 'log');
  app = Fastify();
  await app.register(cookie);
  await app.register(multipart);
  await app.register(websocket);
  await registerApi(app);
  await app.ready();
  owner = `mcsm_session=${issueToken(getAppConfig().admin!.username)}`;
});
after(() => app.close());

test('cloning copies files (optionally without the world) and gives new ports', async () => {
  const r = await app.inject({ method: 'POST', url: '/api/servers/clone-src/clone', headers: { cookie: owner }, payload: { name: 'Rohan test', withWorld: false } });
  assert.equal(r.statusCode, 201, r.body);
  const c = r.json();
  assert.notEqual(c.id, 'clone-src');
  assert.notEqual(c.port, 25565);
  assert.equal(c.publicPage, undefined);
  const root = serverRoot(c.id);
  assert.ok(fs.existsSync(path.join(root, 'plugins', 'Essentials.jar')));
  assert.ok(fs.existsSync(path.join(root, 'server.properties')));
  assert.ok(!fs.existsSync(path.join(root, 'world')));
  assert.ok(!fs.existsSync(path.join(root, 'logs')));

  const w = (await app.inject({ method: 'POST', url: '/api/servers/clone-src/clone', headers: { cookie: owner }, payload: { withWorld: true } })).json();
  assert.equal(w.name, 'Rohan (copy)');
  assert.ok(fs.existsSync(path.join(serverRoot(w.id), 'world', 'region', 'r.0.0.mca')));
});

test('templates are saved, listed, used and deleted', async () => {
  const t = (await app.inject({ method: 'POST', url: '/api/servers/clone-src/template', headers: { cookie: owner }, payload: { name: 'Paper starter', description: 'Essentials', withWorld: false } })).json();
  assert.equal(t.name, 'Paper starter');
  assert.equal(t.withWorld, false);
  assert.ok(t.bytes > 0);
  const list = (await app.inject({ method: 'GET', url: '/api/templates', headers: { cookie: owner } })).json().templates;
  assert.ok(list.some((x: { id: string }) => x.id === t.id));
  const s = (await app.inject({ method: 'POST', url: `/api/templates/${t.id}/create`, headers: { cookie: owner }, payload: { name: 'From template' } })).json();
  assert.equal(s.name, 'From template');
  assert.equal(s.type, 'PAPER');
  assert.ok(fs.existsSync(path.join(serverRoot(s.id), 'plugins', 'Essentials.jar')));
  assert.ok(!fs.existsSync(path.join(serverRoot(s.id), 'world')));
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/templates/${t.id}`, headers: { cookie: owner } })).statusCode, 200);
  assert.equal((await app.inject({ method: 'POST', url: `/api/templates/${t.id}/create`, headers: { cookie: owner }, payload: {} })).statusCode, 404);
  assert.equal((await app.inject({ method: 'POST', url: '/api/templates/..%2F..%2Fetc/create', headers: { cookie: owner }, payload: {} })).statusCode, 400);
});
