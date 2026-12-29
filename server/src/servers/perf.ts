/**
 * Performance history and lag incidents.
 *
 * Every 15 s each running server gets a sample: CPU and memory (from the 5 s stats), players, and its tick rate when
 * it can be measured. Bedrock reports through the Blockhost Bridge (1.1+), with entity counts once a minute; Java is
 * asked with its tick command once a minute (Paper/Purpur tps+mspt, vanilla 1.20.3+ tick query, Forge/NeoForge tps),
 * since every query also lands in the server's own log file. "Can't keep up!" warnings and Bridge stalls count on
 * every server.
 *
 * History: 15 s samples for 24 hours, then 5-minute buckets (average, worst and peak) for 7 days, in
 * <server>/perf.json. A lag incident opens after 30 s below 18 TPS (or at once on a stall of 5 s or more), takes a
 * snapshot of what the server was doing (busiest threads, crowded areas on Bedrock) and raises a lag alert; it closes
 * after 45 s at 19.5 TPS or better with no stalls.
 */
import os from 'node:os';
import path from 'node:path';
import { readJson, writeJson } from '../util.js';
import { serverDir } from '../store.js';
import { sampleThreads } from './threads.js';
import { measureTicks, tickQueryPlan, type TickMeasurement } from './ticks.js';
import type { ServerInstance } from './instance.js';

export interface PerfSample {
  t: number;
  /** Ticks per second (20 is full speed); null when it cannot be measured. */
  tps: number | null;
  /** Lowest TPS in a 5-minute bucket (coarse samples only). */
  tpsMin?: number | null;
  /** Milliseconds per tick: average, 95th percentile and worst. 50 is the budget. */
  msAvg: number | null;
  msP95: number | null;
  msMax: number | null;
  /** Percent of one core, averaged over the sample. */
  cpu: number | null;
  memMb: number | null;
  players: number;
  /** Loaded entities (Bedrock, through the Bridge). */
  entities?: number | null;
  /** Lag warnings / stalls over a second since the previous sample. */
  stalls: number;
}

export interface Hotspot {
  player: string;
  dimension: string;
  location: number[];
  nearby: number;
  top: { type: string; count: number }[];
}

export interface LagSnapshot {
  at: string;
  tps: number | null;
  msP95: number | null;
  cpu: number | null;
  players: number;
  mainThreadCpu?: number | null;
  threads?: { name: string; cpu: number }[];
  topEntities?: { type: string; count: number }[];
  entities?: number | null;
  hotspots?: Hotspot[];
}

export interface LagIncident {
  id: string;
  start: number;
  end: number | null;
  worstTps: number | null;
  worstMs: number | null;
  worstStallMs: number | null;
  peakPlayers: number;
  reason: string;
  snapshot?: LagSnapshot;
}

export type TickSource = 'bridge' | 'command' | 'warnings';

export const LAG_TPS = 18;
export const OK_TPS = 19.5;
export const BIG_STALL_MS = 5000;
const SAMPLE_MS = 15_000;
const FINE_MS = 24 * 3600_000;
const BUCKET_MS = 5 * 60_000;
const COARSE_MS = 7 * 24 * 3600_000;
const INCIDENTS = 100;
const r1 = (n: number) => Math.round(n * 10) / 10;

const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const maxOf = (xs: number[]) => (xs.length ? Math.max(...xs) : null);
const minOf = (xs: number[]) => (xs.length ? Math.min(...xs) : null);
const nums = (xs: (number | null | undefined)[]) => xs.filter((x): x is number => typeof x === 'number' && Number.isFinite(x));

/** Fold 15 s samples into one 5-minute bucket: averages, plus the worst tick rate and the peaks. */
export function bucket(samples: PerfSample[], t: number): PerfSample {
  const tps = nums(samples.map((s) => s.tps));
  const round = (n: number | null) => (n === null ? null : r1(n));
  return {
    t,
    tps: round(avg(tps)),
    tpsMin: round(minOf(nums(samples.map((s) => s.tpsMin ?? s.tps)))),
    msAvg: round(avg(nums(samples.map((s) => s.msAvg)))),
    msP95: round(maxOf(nums(samples.map((s) => s.msP95)))),
    msMax: round(maxOf(nums(samples.map((s) => s.msMax)))),
    cpu: round(avg(nums(samples.map((s) => s.cpu)))),
    memMb: maxOf(nums(samples.map((s) => s.memMb))),
    players: maxOf(samples.map((s) => s.players)) ?? 0,
    entities: maxOf(nums(samples.map((s) => s.entities))),
    stalls: samples.reduce((n, s) => n + s.stalls, 0),
  };
}

/** One server's samples and incidents. */
export class PerfHistory {
  fine: PerfSample[] = [];
  coarse: PerfSample[] = [];
  incidents: LagIncident[] = [];
  private pending: PerfSample[] = [];
  private pendingBucket = -1;

  add(s: PerfSample): void {
    this.fine.push(s);
    const b = Math.floor(s.t / BUCKET_MS);
    if (this.pendingBucket !== b) {
      if (this.pending.length) this.coarse.push(bucket(this.pending, this.pendingBucket * BUCKET_MS));
      this.pending = [];
      this.pendingBucket = b;
    }
    this.pending.push(s);
    const now = s.t;
    while (this.fine.length && now - this.fine[0].t > FINE_MS) this.fine.shift();
    while (this.coarse.length && now - this.coarse[0].t > COARSE_MS) this.coarse.shift();
  }

  /** Samples covering the last `ms`: 15 s detail up to a day, 5-minute buckets beyond. */
  range(ms: number, now = Date.now()): PerfSample[] {
    if (ms <= FINE_MS) return this.fine.filter((s) => now - s.t <= ms);
    const pending = this.pending.length ? [bucket(this.pending, this.pendingBucket * BUCKET_MS)] : [];
    return [...this.coarse, ...pending].filter((s) => now - s.t <= ms);
  }

  incidentsSince(ms: number, now = Date.now()): LagIncident[] {
    return this.incidents.filter((i) => i.end === null || now - i.end <= ms).reverse();
  }

  open(): LagIncident | undefined {
    const last = this.incidents[this.incidents.length - 1];
    return last && last.end === null ? last : undefined;
  }

  pushIncident(i: LagIncident): void {
    this.incidents.push(i);
    if (this.incidents.length > INCIDENTS) this.incidents.splice(0, this.incidents.length - INCIDENTS);
  }

  toJSON() {
    return { fine: this.fine, coarse: this.coarse, incidents: this.incidents };
  }

  static from(data: { fine?: PerfSample[]; coarse?: PerfSample[]; incidents?: LagIncident[] } | null): PerfHistory {
    const h = new PerfHistory();
    if (!data) return h;
    h.coarse = data.coarse ?? [];
    for (const s of data.fine ?? []) h.add(s);
    h.incidents = (data.incidents ?? []).map((i) => (i.end === null ? { ...i, end: i.start } : i)); // the server restarted since
    return h;
  }
}

/** Lag detection state: how many bad or good samples in a row. */
export class LagDetector {
  bad = 0;
  good = 0;

  /** Feed one sample; returns 'start', 'end' or null. */
  feed(s: PerfSample, worstStallMs: number, lagging: boolean): 'start' | 'end' | null {
    const isBad = (s.tps !== null && s.tps < LAG_TPS) || worstStallMs >= 1000;
    const isGood = (s.tps === null || s.tps >= OK_TPS) && s.stalls === 0;
    this.bad = isBad ? this.bad + 1 : 0;
    this.good = isGood ? this.good + 1 : 0;
    if (!lagging && (this.bad >= 2 || worstStallMs >= BIG_STALL_MS)) return 'start';
    if (lagging && this.good >= 3) return 'end';
    return null;
  }
}

/** What a server can report about its ticks, and why not when it cannot. */
export function tickSource(inst: ServerInstance, bridgeReady: boolean): { source: TickSource; note: string | null } {
  if (inst.rec.edition === 'bedrock') {
    if (bridgeReady) return { source: 'bridge', note: null };
    return { source: 'warnings', note: 'Install or update the Blockhost Bridge (1.1+) to measure the tick rate and count entities on Bedrock.' };
  }
  const plan = tickQueryPlan(inst.rec);
  if (plan.supported) return { source: 'command', note: 'Measured once a minute with the server\'s own tick command.' };
  return { source: 'warnings', note: plan.reason };
}

/** Java tick measurement to one tps/ms figure. */
export function fromMeasurement(m: TickMeasurement): Pick<PerfSample, 'tps' | 'msAvg' | 'msP95' | 'msMax'> {
  const ms = m.mspt?.avg ?? m.mspt?.p50 ?? m.dimensions.find((d) => d.dimension.includes('overworld'))?.mspt ?? null;
  let tps: number | null = m.tps ? (m.tps['1m'] ?? m.tps['5s'] ?? Object.values(m.tps)[0] ?? null) : null;
  if (tps === null && ms !== null) tps = Math.min(20, 1000 / Math.max(ms, 50));
  return { tps: tps === null ? null : r1(Math.min(20, tps)), msAvg: ms === null ? null : r1(ms), msP95: m.mspt?.p95 ?? null, msMax: m.mspt?.max ?? null };
}

/** Busiest areas from a Bridge entity count, most crowded first. */
export function hotspots(entities: any, limit = 5): Hotspot[] {
  return ((entities?.players ?? []) as any[])
    .map((p) => ({ player: String(p.player), dimension: String(p.dimension ?? ''), location: (p.location ?? []).map((n: number) => Math.round(n)), nearby: Number(p.nearby) || 0, top: (p.top ?? []).slice(0, 5) }))
    .sort((a, b) => b.nearby - a.nearby)
    .slice(0, limit);
}

export function topEntities(entities: any, limit = 8): { type: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const d of entities?.dimensions ?? []) for (const t of d.top ?? []) counts.set(t.type, (counts.get(t.type) ?? 0) + t.count);
  return [...counts.entries()]
    .map(([type, count]) => ({ type: type.replace(/^minecraft:/, ''), count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, limit);
}

export const totalEntities = (entities: any): number | null => (entities?.dimensions ? entities.dimensions.reduce((n: number, d: any) => n + (Number(d.total) || 0), 0) : null);

export interface PerfDeps {
  bridgeReady(inst: ServerInstance): boolean;
  bridgePerf(inst: ServerInstance, opts: { entities?: boolean; radius?: number }): Promise<any>;
}

/** Samples every running server and keeps their history. */
export class PerfMonitor {
  readonly histories = new Map<string, PerfHistory>();
  private detectors = new Map<string, LagDetector>();
  private lastLagSeen = new Map<string, number>();
  private cycle = 0;
  private timer: NodeJS.Timeout | null = null;
  private saveTimer: NodeJS.Timeout | null = null;
  private busy = false;

  constructor(
    private readonly instances: () => ServerInstance[],
    private readonly deps: PerfDeps,
  ) {}

  async load(inst: ServerInstance): Promise<void> {
    const data = await readJson<any>(path.join(serverDir(inst.id), 'perf.json'), null);
    this.histories.set(inst.id, PerfHistory.from(data));
  }

  history(id: string): PerfHistory {
    let h = this.histories.get(id);
    if (!h) this.histories.set(id, (h = new PerfHistory()));
    return h;
  }

  start(): void {
    this.timer = setInterval(() => void this.tick(), SAMPLE_MS);
    this.timer.unref();
    this.saveTimer = setInterval(() => void this.saveAll(), 5 * 60_000);
    this.saveTimer.unref();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    if (this.saveTimer) clearInterval(this.saveTimer);
    await this.saveAll();
  }

  async saveAll(): Promise<void> {
    for (const [id, h] of this.histories) await writeJson(path.join(serverDir(id), 'perf.json'), h).catch(() => {});
  }

  forget(id: string): void {
    this.histories.delete(id);
    this.detectors.delete(id);
  }

  private async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.cycle++;
    try {
      for (const inst of this.instances()) {
        if (inst.state !== 'running') {
          this.detectors.delete(inst.id);
          continue;
        }
        await this.sample(inst).catch(() => {});
      }
    } finally {
      this.busy = false;
    }
  }

  /** Take one sample of a running server (exported for tests through the class). */
  async sample(inst: ServerInstance, now = Date.now()): Promise<PerfSample> {
    const recent = inst.stats.filter((s) => now - s.t <= SAMPLE_MS + 2000);
    const sinceLag = this.lastLagSeen.get(inst.id) ?? now - SAMPLE_MS;
    const lags = inst.ticks.lag.filter((e) => e.t > sinceLag && e.t <= now);
    this.lastLagSeen.set(inst.id, now);
    const s: PerfSample = {
      t: now,
      tps: null,
      msAvg: null,
      msP95: null,
      msMax: null,
      cpu: recent.length ? r1(avg(recent.map((x) => x.cpu))!) : null,
      memMb: recent.length ? recent[recent.length - 1].memMb : null,
      players: inst.players.size,
      stalls: lags.length,
    };
    let entityData: any = null;
    const source = tickSource(inst, this.deps.bridgeReady(inst)).source;
    if (source === 'bridge') {
      const withEntities = this.cycle % 4 === 0;
      const r = await this.deps.bridgePerf(inst, { entities: withEntities, radius: 64 }).catch(() => null);
      const w = r?.tick?.last10s;
      if (w) Object.assign(s, { tps: r1(w.tps), msAvg: r1(w.avgMs), msP95: w.p95Ms ?? null, msMax: w.maxMs ?? null });
      if (r?.entities) {
        entityData = r.entities;
        s.entities = totalEntities(r.entities);
      }
    } else if (source === 'command' && this.cycle % 4 === 0) {
      const m = await measureTicks(inst).catch(() => null);
      if (m) Object.assign(s, fromMeasurement(m));
    }
    const h = this.history(inst.id);
    h.add(s);
    await this.detect(inst, h, s, Math.max(0, ...lags.map((e) => e.msBehind)), entityData);
    return s;
  }

  private async detect(inst: ServerInstance, h: PerfHistory, s: PerfSample, worstStallMs: number, entityData: any): Promise<void> {
    let d = this.detectors.get(inst.id);
    if (!d) this.detectors.set(inst.id, (d = new LagDetector()));
    const open = h.open();
    if (open) {
      if (s.tps !== null) open.worstTps = open.worstTps === null ? s.tps : Math.min(open.worstTps, s.tps);
      if (s.msP95 !== null) open.worstMs = Math.max(open.worstMs ?? 0, s.msP95);
      if (worstStallMs) open.worstStallMs = Math.max(open.worstStallMs ?? 0, worstStallMs);
      open.peakPlayers = Math.max(open.peakPlayers, s.players);
    }
    const change = d.feed(s, worstStallMs, !!open);
    if (change === 'start') {
      const reason = worstStallMs >= 1000 ? `a ${r1(worstStallMs / 1000)} s stall` : `${s.tps} TPS`;
      const incident: LagIncident = { id: `${s.t.toString(36)}`, start: s.t, end: null, worstTps: s.tps, worstMs: s.msP95, worstStallMs: worstStallMs || null, peakPlayers: s.players, reason };
      h.pushIncident(incident);
      incident.snapshot = await this.snapshot(inst, s, entityData);
      const snap = incident.snapshot;
      const fields: Record<string, string> = {};
      if (s.tps !== null) fields.TPS = `${s.tps} of 20`;
      if (s.msP95 !== null) fields['Slowest ticks (p95)'] = `${s.msP95} ms (budget 50)`;
      if (worstStallMs) fields['Worst stall'] = `${r1(worstStallMs / 1000)} s`;
      fields.Players = String(s.players);
      if (s.cpu !== null) fields.CPU = `${s.cpu}% of a core`;
      if (snap.mainThreadCpu != null) fields['Main thread'] = `${snap.mainThreadCpu}% of a core${snap.mainThreadCpu >= 90 ? ' (maxed out)' : ''}`;
      if (snap.hotspots?.[0]) fields['Most crowded area'] = `${snap.hotspots[0].nearby} entities near ${snap.hotspots[0].player} (${snap.hotspots[0].top.slice(0, 3).map((t) => `${t.count} ${t.type.replace(/^minecraft:/, '')}`).join(', ')})`;
      inst.alert({ kind: 'lag.detected', level: 'warning', title: 'Lag', message: `The server is falling behind: ${reason}. Open the Performance tab for details.`, fields });
    } else if (change === 'end' && open) {
      open.end = s.t;
      const mins = Math.max(1, Math.round((open.end - open.start) / 60_000));
      inst.alert({
        kind: 'lag.recovered',
        level: 'info',
        title: 'Lag over',
        message: `Keeping up again after about ${mins} minute${mins === 1 ? '' : 's'}.`,
        fields: { ...(open.worstTps !== null ? { 'Worst TPS': String(open.worstTps) } : {}), ...(open.worstStallMs ? { 'Worst stall': `${r1(open.worstStallMs / 1000)} s` } : {}), 'Peak players': String(open.peakPlayers) },
      });
    }
  }

  /** What the server is doing right now, kept with the incident. */
  async snapshot(inst: ServerInstance, s: PerfSample, entityData: any): Promise<LagSnapshot> {
    const snap: LagSnapshot = { at: new Date(s.t).toISOString(), tps: s.tps, msP95: s.msP95, cpu: s.cpu, players: s.players };
    const pid = inst.proc?.pid;
    if (pid && os.platform() === 'linux') {
      const th = await sampleThreads(pid, 2).catch(() => null);
      if (th) {
        snap.mainThreadCpu = th.mainThread?.cpu ?? null;
        snap.threads = (th.busiest ?? []).slice(0, 6).map((t) => ({ name: t.name, cpu: t.cpu }));
      }
    }
    if (inst.rec.edition === 'bedrock' && this.deps.bridgeReady(inst)) {
      const e = entityData ?? (await this.deps.bridgePerf(inst, { entities: true, radius: 64 }).catch(() => null))?.entities;
      if (e) {
        snap.entities = totalEntities(e);
        snap.topEntities = topEntities(e);
        snap.hotspots = hotspots(e);
      }
    }
    return snap;
  }
}
