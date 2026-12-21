import { test } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { listPacks, packVersion, setPackActive } from './addons.js';
import type { ServerInstance } from './servers/instance.js';

test('packVersion reads both manifest styles', () => {
  assert.deepEqual(packVersion([1, 2, 3]), [1, 2, 3]);
  assert.deepEqual(packVersion('1.7.1'), [1, 7, 1]);
  assert.deepEqual(packVersion('2.0.0-beta.1+build'), [2, 0, 0]);
  assert.deepEqual(packVersion('3'), [3, 0, 0]);
  assert.deepEqual(packVersion(undefined), [1, 0, 0]);
  assert.deepEqual(packVersion('nonsense'), [1, 0, 0]);
  assert.deepEqual(packVersion({}), [1, 0, 0]);
});

test('listPacks returns an array version for a format_version 3 manifest', async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'packs-test-'));
  const inst = { root, rec: { levelName: 'Bedrock level' } } as unknown as ServerInstance;
  const dir = path.join(root, 'resource_packs', 'Xray Ultimate');
  await fsp.mkdir(dir, { recursive: true });
  await fsp.writeFile(
    path.join(dir, 'manifest.json'),
    JSON.stringify({
      format_version: 3,
      header: { name: 'Xray Ultimate', uuid: 'd8a57689-5a71-4d09-a2f1-685bea225a73', version: '1.7.1', min_engine_version: '1.21.130' },
      modules: [{ type: 'resources', uuid: 'd2ec0cbe-e039-45c2-8093-c77a8d4ea67a', version: '1.7.1' }],
    }),
  );
  await setPackActive(inst, 'resource', 'd8a57689-5a71-4d09-a2f1-685bea225a73', [1, 7, 1], true);
  const packs = await listPacks(inst);
  assert.equal(packs.length, 1);
  assert.deepEqual(packs[0].version, [1, 7, 1]);
  assert.equal(packs[0].active, true);
  await fsp.rm(root, { recursive: true, force: true });
});
