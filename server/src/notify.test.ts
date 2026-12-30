import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildRequest, Notifier } from './notify.js';
import { raiseAlert, type Alert } from './events.js';

const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'notify-')), 'notifications.json');

type Call = { url: string; body: string; headers: Record<string, string> };
function fakeFetch(statuses: number[] = []) {
  const calls: Call[] = [];
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: String(init.body), headers: init.headers as Record<string, string> });
    const status = statuses.shift() ?? 204;
    return new Response(status === 204 ? null : 'nope', { status, headers: status === 429 ? { 'retry-after': '0' } : {} });
  }) as unknown as typeof fetch;
  return { calls, impl };
}
const settle = () => new Promise((r) => setTimeout(r, 30));

const alert = (over: Partial<Alert> = {}): Alert => ({ id: 'a1', kind: 'server.crashed', level: 'error', title: 'Server crashed', message: 'It stopped.', serverId: 's1', serverName: 'Gondor', fields: { 'Exit code': '1' }, at: '2026-12-29T10:00:00.000Z', ...over });

test('Discord payload is an embed with no mentions', () => {
  const r = buildRequest({ kind: 'discord', url: 'https://discord.com/api/webhooks/1/x' }, alert());
  const body = JSON.parse(r.body);
  assert.equal(body.embeds[0].title, 'Gondor: Server crashed');
  assert.equal(body.embeds[0].color, 0xef4444);
  assert.deepEqual(body.embeds[0].fields, [{ name: 'Exit code', value: '1', inline: true }]);
  assert.deepEqual(body.allowed_mentions, { parse: [] });
});

test('ntfy payload uses headers for title and priority, ASCII only', () => {
  const r = buildRequest({ kind: 'ntfy', url: 'https://ntfy.sh/topic' }, alert({ serverName: 'Gondör' }));
  assert.equal(r.headers.Title, 'Gond?r: Server crashed');
  assert.equal(r.headers.Priority, 'urgent');
  assert.match(r.body, /Exit code: 1/);
});

test('generic webhook payload carries the event and server', () => {
  const body = JSON.parse(buildRequest({ kind: 'webhook', url: 'https://example.com/hook' }, alert()).body);
  assert.equal(body.event, 'server.crashed');
  assert.deepEqual(body.server, { id: 's1', name: 'Gondor' });
});

test('channels get only the kinds and servers they asked for', async () => {
  const f = fakeFetch();
  const n = new Notifier(tmpFile(), f.impl, 0);
  await n.load();
  n.attach();
  await n.create({ kind: 'webhook', url: 'https://example.com/all', events: ['server.crashed'] });
  await n.create({ kind: 'webhook', url: 'https://example.com/other', events: ['server.crashed'], servers: ['s2'] });
  await n.create({ kind: 'webhook', url: 'https://example.com/joins', events: ['player.joined'] });
  raiseAlert({ kind: 'server.crashed', level: 'error', title: 'x', message: 'y', serverId: 's1' });
  await settle();
  assert.deepEqual(f.calls.map((c) => c.url), ['https://example.com/all']);
  assert.equal(n.recentAlerts(10)[0].kind, 'server.crashed');
});

test('a rate limit is retried once, then the error is recorded', async () => {
  const f = fakeFetch([429, 500, 500]);
  const n = new Notifier(tmpFile(), f.impl, 0);
  await n.load();
  const c = await n.create({ kind: 'webhook', url: 'https://example.com/h', events: ['test'] });
  const r1 = await n.test(c.id);
  assert.equal(r1.ok, false); // 429 then 500
  assert.equal(f.calls.length, 2);
  assert.match(n.list()[0].lastError!.message, /HTTP 500/);
  const r2 = await n.test(c.id); // 500 retried, then 204
  assert.equal(r2.ok, true);
  assert.equal(n.list()[0].lastError, undefined);
});

test('URLs are checked per channel kind', async () => {
  const n = new Notifier(tmpFile(), fakeFetch().impl, 0);
  await n.load();
  await assert.rejects(n.create({ kind: 'discord', url: 'https://example.com/api/webhooks/1' }), /Discord webhook/);
  await assert.rejects(n.create({ kind: 'ntfy', url: 'https://ntfy.sh/a/b' }), /server and topic/);
  await assert.rejects(n.create({ kind: 'webhook', url: 'ftp://x' }), /https/);
  await assert.rejects(n.create({ kind: 'webhook', url: 'https://x.com', events: ['nope'] }), /Unknown alert kinds/);
  const ok = await n.create({ kind: 'discord', url: 'https://discord.com/api/webhooks/1/abc' });
  assert.equal(ok.name, 'Discord');
  assert.ok(ok.events.includes('server.crashed'));
});
