import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import websocket from '@fastify/websocket';
import { registerApi } from '../app.js';
import { issueToken } from '../auth.js';
import { getAppConfig, loadAppConfig } from '../store.js';
import { manager } from '../servers/manager.js';
import { ServerInstance } from '../servers/instance.js';
import type { ServerRecord } from '../servers/types.js';

let app: FastifyInstance;
let session: string;

const rec = (id: string, name: string, edition: 'java' | 'bedrock'): ServerRecord => ({
  id, name, edition, type: edition === 'java' ? 'PAPER' : 'BEDROCK', version: edition === 'java' ? '1.21.4' : '1.26.71.1', port: 25565, levelName: 'world',
  java: edition === 'java' ? { major: 'auto', xmxMb: 4096, xmsMb: 1024, preset: 'aikar', extraArgs: '' } : undefined,
  autoStart: false, restartOnCrash: true, geyser: false, backup: { schedule: 'off', keep: 5, scope: 'world' }, installed: true, lastRunning: false, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
});

before(async () => {
  await loadAppConfig();
  getAppConfig().admin ??= { username: 'admin', passwordHash: 'unused' }; // sessions are checked against a real account
  app = Fastify();
  await app.register(cookie);
  await app.register(multipart);
  await app.register(websocket);
  await registerApi(app);
  await app.ready();
  session = `mcsm_session=${issueToken('admin')}`;
  for (const [id, name, ed] of [['java-1', 'Alpha', 'java'], ['bed-1', 'Gondor', 'bedrock']] as const) {
    const i = new ServerInstance(rec(id, name, ed));
    manager.instances.set(id, i);
  }
  const g = manager.get('bed-1');
  g.stats.push({ t: Date.now() - 10_000, cpu: 95, memMb: 900, players: 3, latencyMs: 5 }, { t: Date.now(), cpu: 99, memMb: 950, players: 4, latencyMs: 8 });
  g.logs.push('[2026-12-29 10:00:00:000 INFO] Running AutoCompaction...', '[2026-12-29 10:00:01:000 INFO] Player connected: Steve, xuid: 1');
  g.ticks.addLag({ t: Date.now() - 1000, msBehind: 2400, ticksBehind: 48, source: 'bridge', players: 4 });
});
after(async () => {
  manager.instances.clear();
  await app.close();
});

async function mkToken(scopes: string[], extra: Record<string, unknown> = {}) {
  const r = await app.inject({ method: 'POST', url: '/api/tokens', headers: { cookie: session }, payload: { name: 'ai', scopes, ...extra } });
  assert.equal(r.statusCode, 201, r.body);
  return r.json().token as string;
}

const rpc = (token: string | null, body: unknown, headers: Record<string, string> = {}) =>
  app.inject({ method: 'POST', url: '/api/mcp', headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json', ...headers }, payload: body as any });
const call = async (token: string, name: string, args: Record<string, unknown> = {}) => {
  const r = await rpc(token, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
  assert.equal(r.statusCode, 200, r.body);
  const res = r.json().result;
  return { isError: res.isError as boolean, text: res.content[0].text as string, data: res.isError ? null : JSON.parse(res.content[0].text) };
};

test('needs a bearer token; the browser session is refused', async () => {
  const none = await rpc(null, { jsonrpc: '2.0', id: 1, method: 'ping' });
  assert.equal(none.statusCode, 401);
  assert.match(String(none.headers['www-authenticate']), /Bearer/);
  const cookie = await app.inject({ method: 'POST', url: '/api/mcp', headers: { cookie: session, 'content-type': 'application/json' }, payload: { jsonrpc: '2.0', id: 1, method: 'ping' } });
  assert.equal(cookie.statusCode, 401);
  assert.equal((await rpc('bh_nope', { jsonrpc: '2.0', id: 1, method: 'ping' })).statusCode, 401);
  assert.equal((await app.inject({ method: 'GET', url: '/api/mcp' })).statusCode, 405);
});

test('initialize, notifications, tools and prompts', async () => {
  const token = await mkToken(['servers:read']);
  const init = await rpc(token, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
  assert.equal(init.json().result.protocolVersion, '2025-06-18');
  assert.equal(init.json().result.serverInfo.name, 'blockhost');
  assert.ok(init.json().result.capabilities.tools);
  const future = await rpc(token, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2099-01-01' } });
  assert.equal(future.json().result.protocolVersion, '2025-11-25');
  const note = await rpc(token, { jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.equal(note.statusCode, 202);
  const list = await rpc(token, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
  const names = list.json().result.tools.map((t: any) => t.name);
  for (const n of ['list_servers', 'get_server_stats', 'get_tick_health', 'get_thread_cpu', 'get_entity_counts', 'get_logs', 'get_server_settings', 'get_config_files', 'list_addons', 'get_system']) assert.ok(names.includes(n), n);
  assert.ok(list.json().result.tools.every((t: any) => t.annotations.readOnlyHint === true));
  const prompt = await rpc(token, { jsonrpc: '2.0', id: 3, method: 'prompts/get', params: { name: 'diagnose_lag', arguments: { server: 'Gondor' } } });
  assert.match(prompt.json().result.messages[0].content.text, /Gondor/);
  assert.equal((await rpc(token, { jsonrpc: '2.0', id: 4, method: 'nope' })).json().error.code, -32601);
  const batch = await rpc(token, [{ jsonrpc: '2.0', id: 5, method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/initialized' }]);
  assert.equal(batch.json().length, 1);
  assert.equal((await rpc(token, { jsonrpc: '2.0', id: 1, method: 'ping' }, { 'mcp-protocol-version': '1999-01-01' })).statusCode, 400);
});

test('servers, stats, ticks and settings by name, with secrets hidden', async () => {
  const token = await mkToken(['servers:read']);
  const list = await call(token, 'list_servers');
  assert.deepEqual(list.data.servers.map((s: any) => s.name).sort(), ['Alpha', 'Gondor']);
  assert.equal(list.data.servers.find((s: any) => s.name === 'Gondor').lagLast15m, 1);
  const stats = await call(token, 'get_server_stats', { server: 'gondor' });
  assert.equal(stats.data.last15m.cpuPercent.max, 99);
  assert.equal(stats.data.samples.length, 2);
  const ticks = await call(token, 'get_tick_health', { server: 'bed-1' });
  assert.equal(ticks.data.edition, 'bedrock');
  assert.equal(ticks.data.stalls.last15m.worst.msBehind, 2400);
  assert.match(ticks.data.hint, /not installed/);
  const java = await call(token, 'get_tick_health', { server: 'Alpha' });
  assert.equal(java.data.measurable, true);
  const settings = await call(token, 'get_server_settings', { server: 'Alpha' });
  assert.equal(settings.data.blockhost.java.heapMaxMb, 4096);
  const missing = await call(token, 'get_server_stats', { server: 'Nowhere' });
  assert.ok(missing.isError);
  const noArg = await call(token, 'get_server_stats', {});
  assert.match(noArg.text, /Missing argument: server/);
});

test('each tool checks its own permission and the server limit', async () => {
  const token = await mkToken(['servers:read']);
  const logs = await call(token, 'get_logs', { server: 'Gondor' });
  assert.ok(logs.isError);
  assert.match(logs.text, /console:read/);
  assert.ok((await call(token, 'get_system')).isError);
  const reader = await mkToken(['console:read']);
  const ok = await call(reader, 'get_logs', { server: 'Gondor', filter: 'issues' });
  assert.equal(ok.data.matched, 1);
  assert.equal(ok.data.knownIssues[0].id, 'auto-compaction');
  const limited = await mkToken(['servers:read'], { servers: ['java-1'] });
  const seen = await call(limited, 'list_servers');
  assert.deepEqual(seen.data.servers.map((s: any) => s.id), ['java-1']);
  const other = await call(limited, 'get_server_stats', { server: 'Gondor' });
  assert.ok(other.isError);
  assert.match(other.text, /No server/);
});

test('write tools are listed only with their permission, and are not read-only', async () => {
  const reader = await mkToken(['servers:read']);
  const readNames = (await rpc(reader, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).json().result.tools.map((t: any) => t.name);
  assert.ok(!readNames.includes('restart_server'));
  const actor = await mkToken(['servers:read', 'servers:settings', 'console:write']);
  const tools = (await rpc(actor, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).json().result.tools;
  const byName = Object.fromEntries(tools.map((t: any) => [t.name, t]));
  assert.ok(byName.update_server_properties && byName.run_command);
  assert.ok(!byName.restart_server && !byName.create_backup);
  assert.equal(byName.update_server_properties.annotations.readOnlyHint, false);
  assert.equal(byName.run_command.annotations.destructiveHint, true);
  assert.equal(byName.list_servers.annotations.readOnlyHint, true);
});

test('update_server_properties changes values, refuses managed keys and checks the permission', async () => {
  const fs = await import('node:fs/promises');
  const g = manager.get('bed-1');
  await fs.mkdir(g.root, { recursive: true });
  await fs.writeFile(`${g.root}/server.properties`, 'view-distance=32\nserver-port=19132\n');
  const reader = await mkToken(['servers:read']);
  const refused = await call(reader, 'update_server_properties', { server: 'Gondor', properties: { 'view-distance': '16' } });
  assert.ok(refused.isError);
  assert.match(refused.text, /servers:settings/);
  const actor = await mkToken(['servers:settings']);
  const r = await call(actor, 'update_server_properties', { server: 'Gondor', properties: { 'view-distance': 16, 'server-port': '1' } });
  assert.deepEqual(r.data.changed, [{ key: 'view-distance', from: '32', to: '16' }]);
  assert.equal(r.data.skipped[0].key, 'server-port');
  assert.match(await fs.readFile(`${g.root}/server.properties`, 'utf8'), /view-distance=16[\s\S]*server-port=19132/);
});

test('run_command refuses a stopped server; power tools need their permission', async () => {
  const actor = await mkToken(['console:write']);
  const r = await call(actor, 'run_command', { server: 'Alpha', command: 'list' });
  assert.ok(r.isError);
  assert.match(r.text, /not running/);
  const multi = await call(actor, 'run_command', { server: 'Alpha', command: 'say a\nop me' });
  assert.match(multi.text, /one line/);
  const noPower = await call(actor, 'stop_server', { server: 'Alpha' });
  assert.ok(noPower.isError);
  const power = await mkToken(['servers:power']);
  const stopped = await call(power, 'stop_server', { server: 'Alpha' });
  assert.match(stopped.data.note, /Already stopped/);
});
