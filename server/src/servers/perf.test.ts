import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bus, type Alert, type BusEvent } from '../events.js';
import { ServerInstance } from './instance.js';
import { bucket, fromMeasurement, hotspots, LagDetector, PerfHistory, PerfMonitor, topEntities, type PerfSample } from './perf.js';
import type { ServerRecord } from './types.js';

const S = (t: number, over: Partial<PerfSample> = {}): PerfSample => ({ t, tps: 20, msAvg: 50, msP95: 52, msMax: 60, cpu: 30, memMb: 500, players: 1, stalls: 0, ...over });

test('5-minute buckets keep the average, the worst tick rate and the peaks', () => {
  const b = bucket([S(0, { tps: 20, msP95: 50, players: 1 }), S(15_000, { tps: 12, msP95: 140, players: 4, stalls: 2 }), S(30_000, { tps: null })], 0);
  assert.equal(b.tps, 16);
  assert.equal(b.tpsMin, 12);
  assert.equal(b.msP95, 140);
  assert.equal(b.players, 4);
  assert.equal(b.stalls, 2);
});

test('history serves 15 s detail for a day and buckets beyond, and drops what is too old', () => {
  const h = new PerfHistory();
  const start = Date.UTC(2026, 0, 1);
  for (let k = 0; k < 4 * 60 * 30; k++) h.add(S(start + k * 15_000)); // 30 hours
  const now = start + 30 * 3600_000;
  assert.ok(h.fine.every((s) => now - s.t <= 24 * 3600_000 + 15_000));
  const hour = h.range(3600_000, now);
  assert.ok(hour.length >= 239 && hour.length <= 241, String(hour.length));
  const week = h.range(7 * 24 * 3600_000, now);
  assert.ok(week.length >= 359 && week.length <= 361, String(week.length)); // 30 h of 5-minute buckets
  const restored = PerfHistory.from(JSON.parse(JSON.stringify(h)));
  assert.equal(restored.fine.length, h.fine.length);
});

test('lag starts after two bad samples, or at once on a big stall, and ends after three good ones', () => {
  const d = new LagDetector();
  assert.equal(d.feed(S(0, { tps: 15 }), 0, false), null);
  assert.equal(d.feed(S(1, { tps: 14 }), 0, false), 'start');
  assert.equal(d.feed(S(2, { tps: 19.8 }), 0, true), null);
  assert.equal(d.feed(S(3, { tps: 20 }), 0, true), null);
  assert.equal(d.feed(S(4, { tps: 20 }), 0, true), 'end');
  const d2 = new LagDetector();
  assert.equal(d2.feed(S(0, { tps: 20, stalls: 1 }), 6000, false), 'start');
});

test('Java tick measurements become one tps / ms figure', () => {
  assert.deepEqual(fromMeasurement({ measuredAt: '', commands: [], tps: { '1m': 19.52, '5m': 19 }, mspt: { avg: 12.3, max: 88 }, dimensions: [], status: null, raw: [] }), { tps: 19.5, msAvg: 12.3, msP95: null, msMax: 88 });
  // vanilla tick query: no tps, derived from the time per tick
  assert.equal(fromMeasurement({ measuredAt: '', commands: [], tps: null, mspt: { avg: 80, p50: 80, p95: 120 }, dimensions: [], status: null, raw: [] }).tps, 12.5);
});

test('crowded areas and top entity types from a Bridge count', () => {
  const e = { dimensions: [{ dimension: 'overworld', total: 145, top: [{ type: 'minecraft:chicken', count: 49 }, { type: 'minecraft:sheep', count: 35 }] }, { dimension: 'nether', total: 3, top: [{ type: 'minecraft:chicken', count: 1 }] }], players: [{ player: 'a', nearby: 3, top: [] }, { player: 'b', nearby: 144, location: [-307.4, 67, 344], top: [{ type: 'minecraft:chicken', count: 49 }] }] };
  assert.deepEqual(topEntities(e)[0], { type: 'chicken', count: 50 });
  assert.equal(hotspots(e)[0].player, 'b');
  assert.deepEqual(hotspots(e)[0].location, [-307, 67, 344]);
});

const rec = (): ServerRecord => ({
  id: 'perf-1', name: 'Gondor', edition: 'bedrock', type: 'BEDROCK', version: '1.26.71.1', port: 19132, levelName: 'world', autoStart: false, restartOnCrash: true, geyser: false,
  backup: { schedule: 'off', keep: 5, scope: 'world' }, installed: true, lastRunning: false, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
});

test('the monitor samples through the Bridge, opens a lag incident with a snapshot and alerts, then recovers', async () => {
  const inst = new ServerInstance(rec());
  inst.state = 'running';
  inst.players.set('steve', { name: 'Steve', joinedAt: '' });
  let tps = 12;
  const entities = { dimensions: [{ dimension: 'overworld', total: 400, top: [{ type: 'minecraft:item', count: 300 }] }], players: [{ player: 'Steve', dimension: 'overworld', location: [1, 2, 3], nearby: 380, top: [{ type: 'minecraft:item', count: 300 }] }] };
  const mon = new PerfMonitor(() => [inst], {
    bridgeReady: () => true,
    bridgePerf: async (_i, o) => ({ tick: { last10s: { tps, avgMs: 1000 / tps, p95Ms: 160, maxMs: 300 } }, ...(o.entities ? { entities } : {}) }),
  });
  const alerts: Alert[] = [];
  const on = (ev: BusEvent) => ev.type === 'alert' && alerts.push(ev.alert);
  bus.on('event', on);
  try {
    const t0 = Date.now();
    await mon.sample(inst, t0);
    await mon.sample(inst, t0 + 15_000);
    const h = mon.history(inst.id);
    assert.equal(h.incidents.length, 1);
    assert.equal(h.open()?.snapshot?.hotspots?.[0].nearby, 380);
    assert.equal(alerts[0].kind, 'lag.detected');
    assert.match(alerts[0].fields!['Most crowded area'], /380 entities near Steve \(300 item\)/);
    tps = 20;
    for (let k = 2; k < 5; k++) await mon.sample(inst, t0 + k * 15_000);
    assert.equal(h.open(), undefined);
    assert.equal(h.incidents[0].worstTps, 12);
    assert.equal(alerts[1].kind, 'lag.recovered');
  } finally {
    bus.off('event', on);
  }
});
