import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLagLine, parseTickOutput, tickQueryPlan, TickTracker } from './ticks.js';
import { diffThreads, parseStat } from './threads.js';
import { issueSummary } from './logscan.js';

test('Paper tps and mspt output', () => {
  const m = parseTickOutput(
    [
      '[17:13:42 INFO]: TPS from last 1m, 5m, 15m: *20.0, 19.52, 18.1',
      '[17:13:42 INFO]: Server tick times (avg/min/max) from last 5s, 10s, 1m:',
      '[17:13:42 INFO]: ◴ 12.3/4.1/88.0, 11.0/3.9/90.2, 10.1/3.0/120.5',
      '[17:13:42 INFO]: Steve joined the game',
    ],
    ['tps', 'mspt'],
  );
  assert.deepEqual(m.tps, { '1m': 20, '5m': 19.52, '15m': 18.1 });
  assert.deepEqual(m.mspt, { avg: 12.3, min: 4.1, max: 88, window: '5s' });
  assert.equal(m.raw.length, 3);
});

test('vanilla tick query, including a comma decimal locale and the rate line arriving split', () => {
  const m = parseTickOutput(
    [
      '[17:13:42] [Server thread/INFO]: The game is running normally',
      '[17:13:42] [Server thread/INFO]: Target tick rate: 20.0 per second.',
      'Average time per tick: 62,5ms (Target: 50.0ms)',
      '[17:13:42] [Server thread/INFO]: Percentiles: P50: 40.1ms P95: 120.0ms P99: 300.2ms, sample: 100',
    ],
    ['tick query'],
  );
  assert.equal(m.status, 'running normally');
  assert.equal(m.mspt?.avg, 62.5);
  assert.equal(m.mspt?.p95, 120);
  assert.equal(m.tps?.recent, 16);
});

test('Forge and NeoForge tps output with dimensions', () => {
  const forge = parseTickOutput(
    [
      '[05Nov2026 17:13:42.479] [Server thread/INFO] [net.minecraftforge.server.command.TPSCommand/]: Dim minecraft:overworld (minecraft:overworld): Mean tick time: 30.100 ms. Mean TPS: 20.000',
      '[05Nov2026 17:13:42.479] [Server thread/INFO] [net.minecraftforge.server.command.TPSCommand/]: Overall: Mean tick time: 31.000 ms. Mean TPS: 20.000',
    ],
    ['forge tps'],
  );
  assert.deepEqual(forge.tps, { recent: 20 });
  assert.equal(forge.mspt?.avg, 31);
  assert.deepEqual(forge.dimensions, [{ dimension: 'minecraft:overworld', tps: 20, mspt: 30.1 }]);
  const neo = parseTickOutput(['[17:13:42] [Server thread/INFO] [ne.ne.se.co.TPSCommand/]: minecraft:the_nether: 20.000 TPS (0.4 ms/tick)', '[17:13:42] [Server thread/INFO] [ne.ne.se.co.TPSCommand/]: Overall: 14.200 TPS (70.4 ms/tick)'], ['neoforge tps']);
  assert.deepEqual(neo.tps, { recent: 14.2 });
  assert.equal(neo.dimensions[0].dimension, 'minecraft:the_nether');
});

test('which command each server type gets', () => {
  assert.deepEqual(tickQueryPlan({ type: 'PAPER', version: '1.21.4' }), { supported: true, commands: ['tps', 'mspt'] });
  assert.deepEqual(tickQueryPlan({ type: 'FABRIC', version: '26.3' }), { supported: true, commands: ['tick query'] });
  assert.equal(tickQueryPlan({ type: 'FABRIC', version: '1.20.1' }).supported, false);
  assert.deepEqual(tickQueryPlan({ type: 'NEOFORGE', version: '1.20.1' }), { supported: true, commands: ['forge tps'] });
  assert.deepEqual(tickQueryPlan({ type: 'NEOFORGE', version: '1.21.1' }), { supported: true, commands: ['neoforge tps'] });
  assert.equal(tickQueryPlan({ type: 'BEDROCK', version: '1.26.71.1' }).supported, false);
});

test('lag warnings are counted per window', () => {
  assert.deepEqual(parseLagLine("[12:00:00] [Server thread/WARN]: Can't keep up! Is the server overloaded? Running 2034ms or 40 ticks behind")?.ticksBehind, 40);
  assert.equal(parseLagLine('[12:00:00] [Server thread/INFO]: Done'), null);
  const t = new TickTracker();
  const now = Date.now();
  t.addLag({ t: now - 2 * 3600_000, msBehind: 9000, ticksBehind: 180 });
  t.addLag({ t: now - 60_000, msBehind: 2000, ticksBehind: 40, players: 3 });
  t.addLag({ t: now - 30_000, msBehind: 5000, ticksBehind: 100, players: 4 });
  const s = t.lagSummary(15 * 60_000, now);
  assert.equal(s.warnings, 2);
  assert.equal(s.totalMsBehind, 7000);
  assert.equal(s.worst?.msBehind, 5000);
  assert.equal(s.worst?.players, 4);
});

test('thread CPU from /proc stat lines, names with spaces and parentheses', () => {
  const line = (tid: number, name: string, u: number, st: number) => `${tid} (${name}) S 1 1 1 0 -1 4194304 10 0 0 0 ${u} ${st} 0 0 20 0 20 0 1 1 1`;
  assert.deepEqual(parseStat(line(7, 'Server thread', 100, 50)), { ticks: 150, name: 'Server thread' });
  assert.deepEqual(parseStat(line(8, 'odd) name', 1, 2)), { ticks: 3, name: 'odd) name' });
  const a = new Map([[1, { ticks: 1000, name: 'MC_SERVER' }], [2, { ticks: 10, name: 'NetherNet LAN' }]]);
  const b = new Map([[1, { ticks: 1290, name: 'MC_SERVER' }], [2, { ticks: 13, name: 'NetherNet LAN' }], [3, { ticks: 5, name: 'new' }]]);
  assert.deepEqual(diffThreads(a, b, 3), [{ tid: 1, name: 'MC_SERVER', cpu: 96.7 }, { tid: 2, name: 'NetherNet LAN', cpu: 1 }]);
});

test('known issues in Bedrock and Java logs', () => {
  const bedrock = issueSummary('bedrock', ['[2026-12-29 10:00:00:000 INFO] Running AutoCompaction...', '[2026-12-29 10:00:01:000 ERROR] [Scripting] TypeError: cannot read property', '[2026-12-29 10:00:02:000 INFO] Player connected: Steve, xuid: 1']);
  assert.deepEqual(bedrock.map((i) => i.id), ['auto-compaction', 'script-error']);
  const java = issueSummary('java', ["[12:00:00] [Server thread/WARN]: Can't keep up! Is the server overloaded? Running 2034ms or 40 ticks behind", '[12:00:01] [Server thread/ERROR]: java.lang.OutOfMemoryError: Java heap space']);
  assert.deepEqual(java.map((i) => i.id).sort(), ['cant-keep-up', 'exception', 'out-of-memory']);
});
