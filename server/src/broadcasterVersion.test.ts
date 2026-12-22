import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

// A fake GitHub: /api answers like the REST API (or refuses, as when rate-limited); /web redirects like github.com.
let mode: 'api-ok' | 'api-limited' | 'api-no-jar' | 'all-down' = 'api-ok';
const server = http.createServer((req, res) => {
  const u = req.url || '';
  if (u.startsWith('/api/repos/MCXboxBroadcast/Broadcaster/releases/latest')) {
    if (mode === 'api-limited' || mode === 'all-down') {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ message: 'API rate limit exceeded' }));
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    const assets = mode === 'api-no-jar' ? [{ name: 'other.jar' }] : [{ name: 'MCXboxBroadcastStandalone.jar' }];
    return res.end(JSON.stringify({ tag_name: '167', name: 'Build 167', published_at: '2026-12-01T00:00:00Z', html_url: 'https://example/167', assets }));
  }
  if (u.startsWith('/web/MCXboxBroadcast/Broadcaster/releases/latest')) {
    if (mode === 'all-down') {
      res.writeHead(500);
      return res.end();
    }
    res.writeHead(302, { Location: 'https://github.com/MCXboxBroadcast/Broadcaster/releases/tag/168' });
    return res.end();
  }
  res.writeHead(404);
  res.end();
});

let v: typeof import('./broadcasterVersion.js');

before(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.MCSM_MCXB_API_BASE = `${base}/api`;
  process.env.MCSM_MCXB_WEB_BASE = `${base}/web`;
  process.env.MCSM_MCXB_VERSION = '162';
  v = await import('./broadcasterVersion.js');
});

after(() => new Promise<void>((r) => server.close(() => r())));

test('isNewer compares build numbers numerically', () => {
  assert.equal(v.isNewer('167', '162'), true);
  assert.equal(v.isNewer('162', '162'), false);
  assert.equal(v.isNewer('99', '162'), false);
  assert.equal(v.isNewer('1000', '999'), true);
  assert.equal(v.isNewer('v2', 'v1'), true);
});

test('validTag refuses anything that could leave the runtime folder', () => {
  for (const ok of ['167', 'v1.2.3', 'build_5']) assert.ok(v.validTag(ok), ok);
  for (const bad of ['', '../x', 'a/b', '.hidden', 'x'.repeat(80), 5, null]) assert.ok(!v.validTag(bad), String(bad));
});

test('fetchLatest reads the REST API when it answers', async () => {
  mode = 'api-ok';
  const r = await v.fetchLatest();
  assert.equal(r.version, '167');
  assert.equal(r.publishedAt, '2026-12-01T00:00:00Z');
});

test('fetchLatest falls back to the releases/latest redirect when the API is rate-limited', async () => {
  mode = 'api-limited';
  const r = await v.fetchLatest();
  assert.equal(r.version, '168');
  assert.equal(r.publishedAt, null);
});

test('fetchLatest falls back when the API release has no standalone jar', async () => {
  mode = 'api-no-jar';
  assert.equal((await v.fetchLatest()).version, '168');
});

test('fetchLatest throws when both sources fail', async () => {
  mode = 'all-down';
  await assert.rejects(v.fetchLatest(), /did not name the latest release/);
});

test('active build is used only while its jar exists, and pruning keeps it', async () => {
  assert.equal(await v.readActive(), null);
  const jar = v.jarPathFor('167');
  await fsp.mkdir(path.dirname(jar), { recursive: true });
  await v.writeActive('167');
  assert.equal(await v.readActive(), null, 'no jar yet');
  await fsp.writeFile(jar, 'x');
  assert.equal((await v.readActive())?.version, '167');

  const old = v.jarPathFor('160');
  await fsp.mkdir(path.dirname(old), { recursive: true });
  await fsp.writeFile(old, 'x');
  await v.pruneBuilds('167');
  await assert.rejects(fsp.stat(old));
  await fsp.stat(jar);
  await fsp.stat(path.join(v.runtimeRoot(), 'active.json'));

  await v.clearActive();
  assert.equal(await v.readActive(), null);
});

test('looksLikeJar wants a zip header and a plausible size', async () => {
  const dir = await fsp.mkdtemp(path.join(v.runtimeRoot(), 'jar-'));
  const html = path.join(dir, 'a.jar');
  await fsp.writeFile(html, '<html>Not Found</html>'.padEnd(2 * 1024 * 1024));
  assert.equal(await v.looksLikeJar(html), false);
  const small = path.join(dir, 'b.jar');
  await fsp.writeFile(small, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0]));
  assert.equal(await v.looksLikeJar(small), false);
  const zip = path.join(dir, 'c.jar');
  const big = Buffer.alloc(2 * 1024 * 1024);
  big.set([0x50, 0x4b, 0x03, 0x04]);
  await fsp.writeFile(zip, big);
  assert.equal(await v.looksLikeJar(zip), true);
  assert.equal(await v.looksLikeJar(path.join(dir, 'missing.jar')), false);
});
