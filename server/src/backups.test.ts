import { test } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as tar from 'tar';
import { listArchive, restoreFiles, restoreTarget, retentionPlan, updateBackupMeta, type BackupMeta } from './backups.js';
import { Offsite, remotePath, validRemote } from './offsite.js';
import { ServerInstance } from './servers/instance.js';
import type { ServerRecord } from './servers/types.js';
import { serverBackupsDir, serverRoot } from './store.js';

const day = (d: number, h = 12) => new Date(2026, 11, d, h).toISOString();
const auto = (id: string, createdAt: string) => ({ id, createdAt, auto: true });

test('retention keeps the newest N, plus one per day and per week when asked', () => {
  // Two backups a day for 20 days (Dec 1–20, 2026), newest first.
  const all: { id: string; createdAt: string; auto: boolean }[] = [];
  for (let d = 20; d >= 1; d--) all.push(auto(`d${d}-b`, day(d, 18)), auto(`d${d}-a`, day(d, 6)));
  const manual = { id: 'manual', createdAt: day(1), auto: false };
  assert.deepEqual(new Set(all.map((b) => b.id)).size, 40);

  const plain = retentionPlan([...all, manual], { keep: 3 });
  assert.equal(plain.length, 37);
  assert.ok(!plain.includes('manual'));

  const kept = (r: Parameters<typeof retentionPlan>[1]) => all.map((b) => b.id).filter((id) => !retentionPlan(all, r).includes(id));
  assert.deepEqual(kept({ keep: 2, keepDaily: 3 }), ['d20-b', 'd20-a', 'd19-b', 'd18-b']);
  // Weeks start on Monday: Dec 14 and Dec 7 2026 are Mondays.
  assert.deepEqual(kept({ keep: 1, keepWeekly: 3 }), ['d20-b', 'd13-b', 'd6-b']);
});

test('restore targets follow a renamed world', () => {
  const meta = { edition: 'java' as const, levelName: 'old' };
  assert.equal(restoreTarget('old/region/r.0.0.mca', meta, 'new'), 'new/region/r.0.0.mca');
  assert.equal(restoreTarget('old_nether/DIM-1/x', meta, 'new'), 'new_nether/DIM-1/x');
  assert.equal(restoreTarget('server.properties', meta, 'new'), 'server.properties');
  assert.equal(restoreTarget('older/x', meta, 'new'), 'older/x');
  assert.equal(restoreTarget('worlds/a/db/1.ldb', { edition: 'bedrock', levelName: 'a' }, 'b'), 'worlds/b/db/1.ldb');
});

const rec = (id: string): ServerRecord => ({
  id, name: 'Rohan', edition: 'java', type: 'PAPER', version: '1.21.4', port: 25565, levelName: 'world', autoStart: false, restartOnCrash: true, geyser: false,
  backup: { schedule: 'off', keep: 5, scope: 'full' }, installed: true, lastRunning: false, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
});

async function makeBackup(id: string): Promise<{ inst: ServerInstance; meta: BackupMeta }> {
  const inst = new ServerInstance(rec(id));
  const root = serverRoot(id);
  const src = await fsp.mkdtemp(path.join(os.tmpdir(), 'bk-src-'));
  await fsp.mkdir(path.join(src, 'world', 'region'), { recursive: true });
  await fsp.writeFile(path.join(src, 'world', 'region', 'r.0.0.mca'), 'old-region');
  await fsp.writeFile(path.join(src, 'world', 'level.dat'), 'old-level');
  await fsp.writeFile(path.join(src, 'server.properties'), 'motd=old');
  const dir = serverBackupsDir(id);
  await fsp.mkdir(dir, { recursive: true });
  await fsp.mkdir(root, { recursive: true });
  const meta: BackupMeta = { id: 'b1', label: 'Test', scope: 'full', createdAt: day(1), bytes: 1, edition: 'java', type: 'PAPER', version: '1.21.4', levelName: 'world', auto: false, hot: false, consistent: true };
  await tar.c({ gzip: true, file: path.join(dir, 'b1.tar.gz'), cwd: src, portable: true }, ['world', 'server.properties']);
  await fsp.writeFile(path.join(dir, 'b1.json'), JSON.stringify(meta));
  await fsp.rm(src, { recursive: true });
  return { inst, meta };
}

test('single files come back from a backup; world files only while stopped', async () => {
  const { inst } = await makeBackup('bk-files');
  const root = serverRoot('bk-files');
  await fsp.mkdir(path.join(root, 'world', 'region'), { recursive: true });
  await fsp.writeFile(path.join(root, 'server.properties'), 'motd=new');
  await fsp.writeFile(path.join(root, 'world', 'region', 'r.0.0.mca'), 'new-region');

  const entries = await listArchive('bk-files', 'b1');
  assert.ok(entries.some((e) => e.path === 'world/region/r.0.0.mca' && !e.dir && e.size === 10));
  assert.ok(entries.some((e) => e.path === 'world' && e.dir));

  assert.deepEqual(await restoreFiles(inst, 'b1', ['server.properties']), ['server.properties']);
  assert.equal(await fsp.readFile(path.join(root, 'server.properties'), 'utf8'), 'motd=old');
  assert.equal(await fsp.readFile(path.join(root, 'world', 'region', 'r.0.0.mca'), 'utf8'), 'new-region');

  inst.state = 'running';
  (inst as any).proc = { pid: 1 };
  await assert.rejects(restoreFiles(inst, 'b1', ['world/region']), /Stop the server/);
  inst.state = 'stopped';
  (inst as any).proc = null;
  await restoreFiles(inst, 'b1', ['world/region']);
  assert.equal(await fsp.readFile(path.join(root, 'world', 'region', 'r.0.0.mca'), 'utf8'), 'old-region');

  await assert.rejects(restoreFiles(inst, 'b1', ['../etc/passwd']), /Bad path/);
  await assert.rejects(restoreFiles(inst, 'b1', ['nope.txt']), /Not in this backup/);
  await assert.rejects(restoreFiles(inst, 'b1', []), /at least one/);
});

test('remote paths and names are checked', () => {
  assert.equal(remotePath('b2:bucket/x/', 'srv', 'a.tar.gz'), 'b2:bucket/x/srv/a.tar.gz');
  assert.equal(remotePath('drive:', 'srv'), 'drive:srv');
  assert.ok(validRemote('b2:my-bucket/blockhost'));
  assert.ok(validRemote('gdrive:'));
  assert.ok(!validRemote('-flag:x'));
  assert.ok(!validRemote('/local/path'));
  assert.ok(!validRemote('no-colon'));
});

test('backups are uploaded with rclone, tidied off-site, and failures are kept on the backup', async () => {
  const { inst, meta } = await makeBackup('bk-off');
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'rclone-'));
  const log = path.join(dir, 'calls.log');
  const bin = path.join(dir, 'fake-rclone');
  // A stand-in rclone: logs its arguments; "lsjson" lists 3 backups; FAIL makes copyto fail.
  await fsp.writeFile(bin, `#!/bin/sh
echo "$@" >> "${log}"
case "$3" in
  lsjson) echo '[{"Name":"c.tar.gz","Size":1,"ModTime":"x"},{"Name":"b1.tar.gz","Size":1,"ModTime":"x"},{"Name":"a.tar.gz","Size":1,"ModTime":"x"},{"Name":"a.json","Size":1,"ModTime":"x"}]' ;;
  copyto) [ -f "${dir}/FAIL" ] && { echo "ERROR : Failed to copy: access denied" >&2; exit 1; } ;;
esac
exit 0
`, { mode: 0o755 });
  const o = new Offsite(dir, bin);
  await o.load();
  await assert.rejects(o.saveSettings({ enabled: true, remote: '' }), /Choose where/);
  await assert.rejects(o.saveConfig('not a config'), /rclone.conf/);
  await o.saveConfig('[b2]\ntype = b2\naccount = x\nkey = y\n');
  assert.equal(((await fsp.stat(o.confFile)).mode & 0o777).toString(8), '600');
  await o.saveSettings({ enabled: true, remote: 'b2:bucket/bh', keepRemote: 2 });

  await o.upload(inst, meta, path.join(serverBackupsDir('bk-off'), 'b1.tar.gz'));
  const calls = (await fsp.readFile(log, 'utf8')).trim().split('\n');
  assert.match(calls[0], /^--config .*rclone\.conf copyto .*b1\.tar\.gz b2:bucket\/bh\/bk-off\/b1\.tar\.gz$/);
  assert.match(calls[1], /copyto .*b1\.json b2:bucket\/bh\/bk-off\/b1\.json$/);
  assert.ok(calls.some((c) => c.endsWith('deletefile b2:bucket/bh/bk-off/a.tar.gz')), 'the oldest beyond keepRemote is removed');
  assert.ok(!calls.some((c) => c.includes('deletefile b2:bucket/bh/bk-off/c.tar.gz')));
  let stored = JSON.parse(await fsp.readFile(path.join(serverBackupsDir('bk-off'), 'b1.json'), 'utf8'));
  assert.ok(stored.offsite.uploadedAt);

  const listed = await o.list('bk-off');
  assert.deepEqual(listed.map((b) => [b.id, b.local]), [['c', false], ['b1', true], ['a', false]]);

  await fsp.writeFile(path.join(dir, 'FAIL'), '');
  await assert.rejects(o.upload(inst, meta, path.join(serverBackupsDir('bk-off'), 'b1.tar.gz')), /access denied/);
  stored = JSON.parse(await fsp.readFile(path.join(serverBackupsDir('bk-off'), 'b1.json'), 'utf8'));
  assert.match(stored.offsite.error, /access denied/);
  await updateBackupMeta('bk-off', 'missing', { label: 'x' }); // no-op for unknown backups
});

test('a missing rclone is reported plainly', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'rclone-'));
  const o = new Offsite(dir, path.join(dir, 'no-such-rclone'));
  await assert.rejects(o.run(['version']), /not installed/);
  const s = await o.status();
  assert.equal(s.available, false);
});
