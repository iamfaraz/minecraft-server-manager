import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import websocket from '@fastify/websocket';
import { registerApi } from './app.js';
import { issueToken } from './auth.js';
import { cleanForDiscord, cleanForGame, parseJavaChat, tellraw } from './chatBridge.js';
import { patchCoreConf, patchWebserverConf } from './map.js';
import { ServerInstance } from './servers/instance.js';
import { manager } from './servers/manager.js';
import type { ServerRecord } from './servers/types.js';
import { getAppConfig, loadAppConfig } from './store.js';

test('Java chat lines are recognised, other lines are not', () => {
  assert.deepEqual(parseJavaChat('[12:00:01] [Server thread/INFO]: <Steve> hello there'), { player: 'Steve', text: 'hello there' });
  assert.deepEqual(parseJavaChat('[12:00:01] [Server thread/INFO]: [Not Secure] <Alex_2> gg'), { player: 'Alex_2', text: 'gg' });
  assert.equal(parseJavaChat('[12:00:01] [Server thread/INFO]: Steve joined the game'), null);
  assert.equal(parseJavaChat('[12:00:01] [Server thread/INFO]: [Server] hi'), null);
});

test('messages are made safe in both directions', () => {
  assert.equal(cleanForGame('hi <@123456> look <:pog:987654>\nnew line §c'), 'hi @user look :pog: new line c');
  assert.equal(cleanForDiscord('@everyone *bold* §aGreen'), '@​everyone \\*bold\\* Green');
  const j = tellraw('java', 'Bob', 'a "quoted" text');
  assert.ok(j.startsWith('tellraw @a ['));
  assert.deepEqual(JSON.parse(j.slice('tellraw @a '.length))[3], { text: 'a "quoted" text' });
  const b = tellraw('bedrock', 'Bob', 'hi');
  assert.match(JSON.parse(b.slice('tellraw @a '.length)).rawtext[0].text, /\[Discord\].*Bob:.*hi/);
});

test('BlueMap config is patched to accept the download and listen on localhost', () => {
  assert.equal(patchCoreConf('# x\naccept-download: false\nrender-thread-count: 1\n'), '# x\naccept-download: true\nrender-thread-count: 1\n');
  assert.equal(patchCoreConf('accept-download: true\n'), 'accept-download: true\n');
  const web = patchWebserverConf('enabled: true\nwebroot: "bluemap/web"\n#ip: "0.0.0.0"\nport: 8100\n', 8101);
  assert.match(web, /^ip: "127\.0\.0\.1"$/m);
  assert.match(web, /^port: 8101$/m);
  assert.equal(patchWebserverConf(web, 8101), web);
  assert.match(patchWebserverConf('enabled: true\n', 8102), /ip: "127\.0\.0\.1"\nport: 8102/);
});

/* ------------------------------ public page ------------------------------ */

let app: FastifyInstance;
let owner: string;
const rec: ServerRecord = {
  id: 'pub-1', name: 'Gondor', edition: 'bedrock', type: 'BEDROCK', version: '1.26.71.1', port: 19132, levelName: 'world', autoStart: false, restartOnCrash: true, geyser: false,
  backup: { schedule: 'off', keep: 5, scope: 'world' }, installed: true, lastRunning: false, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
};

before(async () => {
  await loadAppConfig();
  getAppConfig().admin ??= { username: 'admin', passwordHash: 'unused' };
  const inst = new ServerInstance({ ...rec });
  inst.save = async () => {};
  (manager as unknown as { instances: Map<string, ServerInstance> }).instances.set(rec.id, inst);
  app = Fastify();
  await app.register(cookie);
  await app.register(multipart);
  await app.register(websocket);
  await registerApi(app);
  await app.ready();
  owner = `mcsm_session=${issueToken(getAppConfig().admin!.username)}`;
});
after(() => app.close());

test('a public page opens without login only after it is turned on, and a new link retires the old one', async () => {
  const off = await app.inject({ method: 'PUT', url: '/api/servers/pub-1/public', headers: { cookie: owner }, payload: { enabled: false } });
  const token = off.json().token as string;
  assert.ok(token.length >= 10);
  assert.equal((await app.inject({ method: 'GET', url: `/api/public/${token}` })).statusCode, 404);

  await app.inject({ method: 'PUT', url: '/api/servers/pub-1/public', headers: { cookie: owner }, payload: { enabled: true, showPlayers: false, address: 'play.example.com', message: 'Be nice' } });
  const inst = manager.get('pub-1');
  inst.state = 'running';
  inst.players.set('steve', { name: 'Steve', joinedAt: '' });
  const page = (await app.inject({ method: 'GET', url: `/api/public/${token}` })).json();
  assert.equal(page.name, 'Gondor');
  assert.equal(page.state, 'online');
  assert.equal(page.online, 1);
  assert.equal(page.players, null); // names hidden
  assert.deepEqual(page.addresses, ['play.example.com']);
  assert.equal(page.message, 'Be nice');
  assert.equal(JSON.stringify(page).includes('pub-1'), false, 'the server id is not exposed');

  const fresh = (await app.inject({ method: 'PUT', url: '/api/servers/pub-1/public', headers: { cookie: owner }, payload: { newLink: true, showPlayers: true } })).json();
  assert.notEqual(fresh.token, token);
  assert.equal((await app.inject({ method: 'GET', url: `/api/public/${token}` })).statusCode, 404);
  assert.deepEqual((await app.inject({ method: 'GET', url: `/api/public/${fresh.token}` })).json().players, ['Steve']);
  inst.state = 'stopped';
});

test('changing the public page needs a login with settings permission', async () => {
  assert.equal((await app.inject({ method: 'PUT', url: '/api/servers/pub-1/public', payload: { enabled: true } })).statusCode, 401);
});
