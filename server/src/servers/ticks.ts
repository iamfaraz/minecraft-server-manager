/**
 * Tick health: how well a server keeps up with its 20 ticks per second.
 *
 * Java: passively, every server prints "Can't keep up! … Running 2034ms or 40 ticks behind" when it falls behind;
 * those warnings are counted as they arrive. On request, the server is asked directly with the command its
 * software understands (Paper's tps/mspt, vanilla's tick query, Forge's and NeoForge's tps), sent silently so the
 * console is not flooded.
 *
 * Bedrock Dedicated Server has neither. There the Blockhost Bridge script times every tick from inside the game
 * and reports stalls over a second as lag events (see inventory/bedrock.ts, bridgePerf).
 */
import { compareVersions, HttpError } from '../util.js';
import type { ServerInstance } from './instance.js';
import type { ServerRecord } from './types.js';

export interface LagEvent {
  t: number;
  msBehind: number;
  ticksBehind: number;
  /** "log" for Java's "Can't keep up!" warning; "bridge" for a Bedrock tick over a second, timed by the bridge. */
  source?: 'log' | 'bridge';
  /** Players online when it happened (bridge only). */
  players?: number;
}

export interface TickMeasurement {
  measuredAt: string;
  /** The console commands that were run. */
  commands: string[];
  /** Ticks per second over the windows the server reports (Paper: 1m/5m/15m; others: the recent average). */
  tps: Record<string, number> | null;
  /** Milliseconds per tick (50 is the budget at 20 TPS). */
  mspt: { avg: number; min?: number; max?: number; p50?: number; p95?: number; p99?: number; window?: string } | null;
  /** Per dimension, where the server reports it (Forge and NeoForge). */
  dimensions: { dimension: string; tps: number; mspt: number }[];
  /** What the server said about its tick state, e.g. "running normally", "frozen", "sprinting". */
  status: string | null;
  /** The server's own output, for anything the parser did not pick up. */
  raw: string[];
}

export type TickQueryPlan = { supported: true; commands: string[] } | { supported: false; reason: string };

/** How to ask this server for its tick rate. */
export function tickQueryPlan(rec: Pick<ServerRecord, 'type' | 'version'>): TickQueryPlan {
  switch (rec.type) {
    case 'BEDROCK':
      return { supported: false, reason: 'Bedrock Dedicated Server has no tick-rate command. Use CPU use and player reports instead.' };
    case 'PAPER':
    case 'PURPUR':
      return { supported: true, commands: ['tps', 'mspt'] };
    case 'FORGE':
      return { supported: true, commands: ['forge tps'] };
    case 'NEOFORGE':
      return { supported: true, commands: [compareVersions(rec.version, '1.20.5') >= 0 ? 'neoforge tps' : 'forge tps'] };
    default:
      if (compareVersions(rec.version, '1.20.3') >= 0) return { supported: true, commands: ['tick query'] };
      return { supported: false, reason: `Minecraft ${rec.version} has no tick query command (it arrived in 1.20.3). Install the spark mod/plugin for tick data, or watch the lag warnings.` };
  }
}

/** Console lines that belong to a tick query, hidden from the console while one runs. */
export const TICK_QUERY_NOISE = /TPS from last|tick times|◴|Target tick rate|Average time per tick|Percentiles:|The game is (running|frozen|sprinting|stepping)|Mean tick time|TPS \(|ms\/tick|Unknown or incomplete command|Incorrect argument/;

const num = (s: string) => Number(s.replace(',', '.').replace(/^\*/, ''));
const body = (line: string) => line.replace(/^(\[[^\]]*\]\s*)+:?\s*/, '').trim();

const LAG = /Can't keep up! .*?Running (\d+)ms or (\d+) ticks behind/;

/** A Java "Can't keep up!" warning, if the line is one. */
export function parseLagLine(line: string): LagEvent | null {
  const m = LAG.exec(line);
  return m ? { t: Date.now(), msBehind: Number(m[1]), ticksBehind: Number(m[2]), source: 'log' } : null;
}

const N = '\\*?[\\d]+(?:[.,]\\d+)?';
const PAPER_TPS = new RegExp(`TPS from last ([^:]+):\\s*(${N}),\\s*(${N}),\\s*(${N})`);
const PAPER_MSPT_HEAD = /tick times \(avg\/min\/max\) from last ([^:]+):/;
const PAPER_MSPT = new RegExp(`(${N})/(${N})/(${N})`);
const VANILLA_AVG = new RegExp(`Average time per tick: (${N})\\s*ms`);
const VANILLA_RATE = new RegExp(`Target tick rate: (${N})`);
const VANILLA_PCT = new RegExp(`P50: (${N})\\s*ms P95: (${N})\\s*ms P99: (${N})\\s*ms`);
const VANILLA_STATUS = /The game is ([^.]+?)\.?$/;
const FORGE_OLD = new RegExp(`^(?:Dim\\s+)?(.+?)(?: \\([^)]*\\))?: Mean tick time: (${N}) ms\\. Mean TPS: (${N})`);
const FORGE_NEW = new RegExp(`^(.+?): (${N}) TPS \\((${N}) ms/tick\\)`);

/** Read the output lines of a tick query into numbers. */
export function parseTickOutput(lines: string[], commands: string[]): TickMeasurement {
  const out: TickMeasurement = { measuredAt: new Date().toISOString(), commands, tps: null, mspt: null, dimensions: [], status: null, raw: [] };
  let msptWindow: string | null = null;
  let targetRate: number | null = null;
  for (const line of lines) {
    const b = body(line);
    if (!b || !TICK_QUERY_NOISE.test(b)) continue;
    out.raw.push(b);
    let m: RegExpExecArray | null;
    if ((m = PAPER_TPS.exec(b))) {
      const windows = m[1].split(',').map((w) => w.trim());
      out.tps = Object.fromEntries(windows.map((w, i) => [w, num(m![i + 2])]));
    } else if ((m = PAPER_MSPT_HEAD.exec(b))) {
      msptWindow = m[1].split(',')[0].trim();
    } else if (msptWindow && (m = PAPER_MSPT.exec(b))) {
      // The first triple is the shortest window (5s).
      out.mspt = { avg: num(m[1]), min: num(m[2]), max: num(m[3]), window: msptWindow };
      msptWindow = null;
    } else if ((m = VANILLA_AVG.exec(b))) {
      const avg = num(m[1]);
      out.mspt = { ...out.mspt, avg };
      const rate = targetRate ?? 20;
      out.tps = { recent: Math.round(Math.min(rate, 1000 / Math.max(avg, 0.001)) * 100) / 100 };
    } else if ((m = VANILLA_RATE.exec(b))) {
      targetRate = num(m[1]);
    } else if ((m = VANILLA_PCT.exec(b))) {
      out.mspt = { avg: out.mspt?.avg ?? num(m[1]), ...out.mspt, p50: num(m[1]), p95: num(m[2]), p99: num(m[3]) };
    } else if ((m = VANILLA_STATUS.exec(b))) {
      out.status = m[1];
    } else if ((m = FORGE_NEW.exec(b)) || (m = FORGE_OLD.exec(b))) {
      const isNew = FORGE_NEW.test(b);
      const name = m[1].trim();
      const tps = num(isNew ? m[2] : m[3]);
      const mspt = num(isNew ? m[3] : m[2]);
      if (/^overall$/i.test(name)) {
        out.tps = { recent: tps };
        out.mspt = { avg: mspt };
      } else out.dimensions.push({ dimension: name.replace(/^Dim\s+/, ''), tps, mspt });
    }
  }
  // Vanilla's "Target tick rate" line can arrive after "Average time per tick".
  if (targetRate && out.tps?.recent && out.mspt?.avg) out.tps.recent = Math.round(Math.min(targetRate, 1000 / Math.max(out.mspt.avg, 0.001)) * 100) / 100;
  return out;
}

const LAG_RING = 500;

/** Per-server record of lag warnings and the last measurement. */
export class TickTracker {
  lag: LagEvent[] = [];
  last: TickMeasurement | null = null;

  onLine(line: string): void {
    const e = parseLagLine(line);
    if (e) this.addLag(e);
  }

  addLag(e: LagEvent): void {
    this.lag.push(e);
    if (this.lag.length > LAG_RING) this.lag.splice(0, this.lag.length - LAG_RING);
  }

  /** Lag warnings within the last `windowMs`: how many, how far behind in total, and the worst one. */
  lagSummary(windowMs: number, now = Date.now()) {
    const recent = this.lag.filter((e) => now - e.t <= windowMs);
    const worst = recent.reduce<LagEvent | null>((w, e) => (!w || e.msBehind > w.msBehind ? e : w), null);
    return {
      windowMinutes: Math.round(windowMs / 60000),
      warnings: recent.length,
      totalMsBehind: recent.reduce((s, e) => s + e.msBehind, 0),
      totalTicksSkipped: recent.reduce((s, e) => s + e.ticksBehind, 0),
      worst: worst ? { at: new Date(worst.t).toISOString(), msBehind: worst.msBehind, ticksBehind: worst.ticksBehind, players: worst.players ?? null } : null,
      /** The latest events, newest last, so spikes can be matched to log lines and player activity. */
      recent: recent.slice(-20).map((e) => ({ at: new Date(e.t).toISOString(), msBehind: e.msBehind, players: e.players ?? null })),
    };
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Has the output of every command in the plan arrived? */
function complete(m: TickMeasurement, commands: string[]): boolean {
  if (commands.includes('mspt')) return !!m.tps && !!m.mspt;
  if (commands.includes('tick query')) return m.mspt?.p50 !== undefined;
  return !!m.tps;
}

/** Ask a running server for its tick rate. The query lines are kept out of the console. */
export async function measureTicks(inst: ServerInstance, timeoutMs = 3000): Promise<TickMeasurement> {
  const plan = tickQueryPlan(inst.rec);
  if (!plan.supported) throw new HttpError(409, plan.reason);
  if (inst.state !== 'running') throw new HttpError(409, `The server is ${inst.state}, not running`);
  const lines: string[] = [];
  inst.muteOutput(TICK_QUERY_NOISE, timeoutMs + 1000);
  const untap = inst.tap((l) => lines.push(l));
  try {
    for (const c of plan.commands) inst.sendSilent(c);
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline && !complete(parseTickOutput(lines, plan.commands), plan.commands)) await sleep(80);
    await sleep(200); // per-dimension lines follow the overall one
  } finally {
    untap();
    inst.muteOutput(TICK_QUERY_NOISE, 0);
  }
  const m = parseTickOutput(lines, plan.commands);
  inst.ticks.last = m;
  return m;
}
