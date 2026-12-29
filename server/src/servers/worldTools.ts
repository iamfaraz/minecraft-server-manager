/**
 * World tools: clear dropped items (both editions), Bedrock ticking areas, and world pre-generation with Chunky on
 * Java (generating terrain ahead of time stops the CPU spikes when players explore new land).
 */
import { installModrinth, listAddons } from '../addons.js';
import { bus, type BusEvent } from '../events.js';
import { captureLines } from '../mcp/writeTools.js';
import type { ServerInstance } from './instance.js';
import { HttpError } from '../util.js';

const CHUNKY_TYPES = new Set(['PAPER', 'PURPUR', 'FABRIC', 'QUILT', 'FORGE', 'NEOFORGE']);

function running(inst: ServerInstance): void {
  if (inst.state !== 'running') throw new HttpError(409, 'Start the server first');
}

async function run(inst: ServerInstance, commands: string[], listenMs = 1500): Promise<string[]> {
  running(inst);
  const out = captureLines(inst.id, listenMs);
  for (const c of commands) inst.send(c);
  return out;
}

export async function clearItems(inst: ServerInstance): Promise<{ output: string[] }> {
  return { output: await run(inst, ['kill @e[type=item]']) };
}

/* ------------------------------ ticking areas (Bedrock) ------------------------------ */

const AREA_NAME = /^[A-Za-z0-9_-]{1,32}$/;
const int = (v: unknown, what: string) => {
  const n = Number(v);
  if (!Number.isInteger(n) || Math.abs(n) > 30_000_000) throw new HttpError(400, `${what} must be a whole number`);
  return n;
};

function bedrock(inst: ServerInstance): void {
  if (inst.rec.edition !== 'bedrock') throw new HttpError(400, 'Ticking areas are a Bedrock feature');
}

export async function listTickingAreas(inst: ServerInstance): Promise<{ output: string[] }> {
  bedrock(inst);
  return { output: await run(inst, ['tickingarea list all-dimensions']) };
}

export function tickingAreaCommand(a: { name?: unknown; shape?: unknown; x?: unknown; y?: unknown; z?: unknown; x2?: unknown; z2?: unknown; radius?: unknown; preload?: unknown }): string {
  const name = String(a.name ?? '');
  if (!AREA_NAME.test(name)) throw new HttpError(400, 'Names are 1-32 letters, digits, dashes or underscores');
  const preload = a.preload ? ' true' : '';
  if (a.shape === 'circle') {
    const r = int(a.radius, 'Radius');
    if (r < 1 || r > 4) throw new HttpError(400, 'Circle radius is 1 to 4 chunks');
    return `tickingarea add circle ${int(a.x, 'X')} ${int(a.y ?? 64, 'Y')} ${int(a.z, 'Z')} ${r} ${name}${preload}`;
  }
  const x1 = int(a.x, 'X'), z1 = int(a.z, 'Z'), x2 = int(a.x2, 'X2'), z2 = int(a.z2, 'Z2');
  if (Math.ceil((Math.abs(x2 - x1) + 1) / 16) * Math.ceil((Math.abs(z2 - z1) + 1) / 16) > 100) throw new HttpError(400, 'A ticking area can cover at most 100 chunks');
  return `tickingarea add ${x1} 0 ${z1} ${x2} 0 ${z2} ${name}${preload}`;
}

export async function addTickingArea(inst: ServerInstance, body: Record<string, unknown>): Promise<{ output: string[] }> {
  bedrock(inst);
  return { output: await run(inst, [tickingAreaCommand(body)]) };
}

export async function removeTickingArea(inst: ServerInstance, name: string): Promise<{ output: string[] }> {
  bedrock(inst);
  if (!AREA_NAME.test(name)) throw new HttpError(400, 'Bad name');
  return { output: await run(inst, [`tickingarea remove ${name}`]) };
}

/* ------------------------------ Chunky (Java) ------------------------------ */

export interface ChunkyProgress {
  world: string;
  percent: number;
  chunks: number;
  eta: string | null;
  rate: number | null;
  done: boolean;
  at: string;
}

/** Chunky's progress lines: "Task running for world. Processed: 1234 chunks (5.67%), ETA: 0:10:12, Rate: 210.3 cps, ..." */
export function parseChunky(line: string): Omit<ChunkyProgress, 'at'> | null {
  const m = /Task (running|finished) for ([^\s.]+(?:\.[^\s.]+)*)\.\s*Processed:\s*([\d,]+) chunks \(([\d.]+)%\)(?:, ETA:\s*([\d:]+))?(?:, Rate:\s*([\d.]+) cps)?/.exec(line);
  if (!m) return null;
  return { world: m[2], chunks: Number(m[3].replace(/,/g, '')), percent: Number(m[4]), eta: m[5] ?? null, rate: m[6] ? Number(m[6]) : null, done: m[1] === 'finished' };
}

export type Dimension = 'overworld' | 'nether' | 'end';

/** Chunky's name for a dimension: Bukkit world folders on Paper/Purpur, namespaced ids on mod loaders. */
export function chunkyWorld(inst: ServerInstance, dim: Dimension): string {
  const plugin = inst.rec.type === 'PAPER' || inst.rec.type === 'PURPUR';
  if (plugin) return dim === 'overworld' ? inst.rec.levelName : `${inst.rec.levelName}_${dim === 'nether' ? 'nether' : 'the_end'}`;
  return dim === 'overworld' ? 'minecraft:overworld' : dim === 'nether' ? 'minecraft:the_nether' : 'minecraft:the_end';
}

export class Pregen {
  private progress = new Map<string, ChunkyProgress>();

  init(): void {
    bus.on('event', (ev: BusEvent) => {
      if (ev.type !== 'server.log' || !ev.line.includes('Task ')) return;
      const p = parseChunky(ev.line);
      if (p) this.progress.set(ev.id, { ...p, at: new Date().toISOString() });
    });
  }

  async status(inst: ServerInstance) {
    if (inst.rec.edition !== 'java' || !CHUNKY_TYPES.has(inst.rec.type)) return { supported: false, installed: false, progress: null };
    const { addons } = await listAddons(inst).catch(() => ({ addons: [] as { fileName: string; enabled: boolean; modrinth?: { slug?: string } }[] }));
    const installed = addons.some((a) => a.enabled && (/chunky/i.test(a.fileName) || a.modrinth?.slug === 'chunky'));
    return { supported: true, installed, progress: this.progress.get(inst.id) ?? null, running: inst.state === 'running' };
  }

  async install(inst: ServerInstance): Promise<void> {
    if (inst.rec.edition !== 'java' || !CHUNKY_TYPES.has(inst.rec.type)) throw new HttpError(409, 'Chunky needs a Paper, Purpur, Fabric, Quilt, Forge or NeoForge server');
    await installModrinth(inst, 'chunky');
    inst.pushLog(`[Blockhost] Chunky installed.${inst.isActive ? ' Restart the server to load it.' : ''}`);
  }

  async start(inst: ServerInstance, b: { dimension?: Dimension; x?: number; z?: number; radius?: number; shape?: 'square' | 'circle' }): Promise<{ output: string[] }> {
    const radius = Math.round(Number(b.radius));
    if (!(radius >= 16 && radius <= 50_000)) throw new HttpError(400, 'Radius is 16 to 50,000 blocks');
    const dim: Dimension = b.dimension === 'nether' || b.dimension === 'end' ? b.dimension : 'overworld';
    const shape = b.shape === 'circle' ? 'circle' : 'square';
    this.progress.delete(inst.id);
    return {
      output: await run(inst, [`chunky world ${chunkyWorld(inst, dim)}`, `chunky shape ${shape}`, `chunky center ${int(b.x ?? 0, 'X')} ${int(b.z ?? 0, 'Z')}`, `chunky radius ${radius}`, 'chunky start', 'chunky confirm'], 2500),
    };
  }

  async control(inst: ServerInstance, action: 'pause' | 'continue' | 'cancel'): Promise<{ output: string[] }> {
    if (!['pause', 'continue', 'cancel'].includes(action)) throw new HttpError(400, 'Unknown action');
    if (action === 'cancel') this.progress.delete(inst.id);
    return { output: await run(inst, action === 'cancel' ? ['chunky cancel', 'chunky confirm'] : [`chunky ${action}`]) };
  }
}

export const pregen = new Pregen();
