/**
 * The built-in map for Bedrock servers: renders tiles from a snapshot of the world, on demand or on a schedule,
 * and serves them to the web app. Java servers use BlueMap (see map.ts); this is designed so a Java source for
 * Vanilla servers can be added later (see WorldSource).
 */
import { fork } from 'node:child_process';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ServerInstance } from '../servers/instance.js';
import { serverDir } from '../store.js';
import { exists, HttpError, readJson, rmrf, writeJson } from '../util.js';
import { copyFrozenFiles, holdBedrockSave, resumeBedrockSave, withWorldLock } from '../worldsnap.js';
import { BIOMES } from './biomes.js';
import type { MapManifest, RenderJob } from './types.js';

export type RenderState = 'idle' | 'snapshot' | 'rendering' | 'error';

interface Job {
  state: RenderState;
  done: number;
  total: number;
  error?: string;
  startedAt?: string;
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKER = path.join(HERE, `worker${path.extname(fileURLToPath(import.meta.url))}`);
const RENDER_TIMEOUT = 30 * 60_000;

export const mapDir = (id: string) => path.join(serverDir(id), 'map');

export class WorldMapService {
  private readonly jobs = new Map<string, Job>();
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly servers: () => ServerInstance[]) {}

  start(): void {
    this.timer = setInterval(() => void this.runScheduled(), 5 * 60_000);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  supported(inst: ServerInstance): boolean {
    return inst.rec.edition === 'bedrock';
  }

  async manifest(id: string): Promise<MapManifest | null> {
    return readJson<MapManifest | null>(path.join(mapDir(id), 'manifest.json'), null);
  }

  async status(inst: ServerInstance) {
    const job = this.jobs.get(inst.id) ?? { state: 'idle' as const, done: 0, total: 0 };
    const m = await this.manifest(inst.id);
    return {
      supported: this.supported(inst),
      job,
      renderEveryHours: inst.rec.map?.renderEveryHours ?? 0,
      rendered: m
        ? {
            at: m.renderedAt,
            durationMs: m.durationMs,
            changedTiles: m.changedTiles,
            unknownBlocks: m.unknownBlocks,
            markers: m.markers ?? [],
            dims: Object.fromEntries(Object.entries(m.dims).map(([d, v]) => [d, { bounds: v.bounds, minZoom: v.minZoom, tiles: v.tiles, chunks: v.chunks }])),
          }
        : null,
      biomes: Object.fromEntries(Object.entries(BIOMES).map(([id, b]) => [id, { name: b.name, color: `#${b.color.toString(16).padStart(6, '0')}` }])),
    };
  }

  async setSchedule(inst: ServerInstance, hours: number): Promise<void> {
    if (!Number.isFinite(hours) || hours < 0 || hours > 24 * 7) throw new HttpError(400, 'Render interval must be between 0 and 168 hours');
    inst.rec.map = { ...inst.rec.map, renderEveryHours: Math.round(hours) };
    await inst.save();
  }

  /** Start a render in the background. Rejects if one is already running. */
  startRender(inst: ServerInstance): void {
    if (!this.supported(inst)) throw new HttpError(409, 'The built-in map renders Bedrock worlds. Java servers use BlueMap.');
    const cur = this.jobs.get(inst.id);
    if (cur && (cur.state === 'snapshot' || cur.state === 'rendering')) throw new HttpError(409, 'A render is already running');
    const job: Job = { state: 'snapshot', done: 0, total: 0, startedAt: new Date().toISOString() };
    this.jobs.set(inst.id, job);
    void this.run(inst, job).catch((e) => {
      job.state = 'error';
      job.error = e instanceof Error ? e.message : String(e);
      inst.pushLog(`[Blockhost] Map render failed: ${job.error}`);
    });
  }

  private async run(inst: ServerInstance, job: Job): Promise<void> {
    const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'mcsm-map-'));
    try {
      const dbDir = await this.snapshot(inst, tmp);
      job.state = 'rendering';
      const out = mapDir(inst.id);
      await fsp.mkdir(out, { recursive: true });
      const previous = await this.manifest(inst.id);
      const manifest = await this.fork({ source: { kind: 'bedrock', dbDir }, outDir: out, dims: [0, 1, 2], previous }, job);
      await writeJson(path.join(out, 'manifest.json'), manifest);
      job.state = 'idle';
      job.error = undefined;
    } finally {
      await rmrf(tmp);
    }
  }

  /** Copy the world's LevelDB into dir, frozen if the server is running. Returns the copied db directory. */
  private async snapshot(inst: ServerInstance, dir: string): Promise<string> {
    const level = inst.rec.levelName || 'Bedrock level';
    const dbDir = path.join(dir, level, 'db');
    return withWorldLock(inst.id, async () => {
      if (inst.state === 'running') {
        try {
          const files = await holdBedrockSave(inst);
          if (files) {
            const n = await copyFrozenFiles(inst, files, dir, (rel) => rel.startsWith(`${level}/db/`));
            if (n) return dbDir;
          }
        } finally {
          resumeBedrockSave(inst);
        }
      }
      // stopped (or the server never reported a file list): copy the files as they are
      const src = path.join(inst.root, 'worlds', level, 'db');
      if (!(await exists(src))) throw new HttpError(404, 'No world yet: start the server once to create it');
      await fsp.cp(src, dbDir, { recursive: true });
      return dbDir;
    });
  }

  private fork(job: RenderJob, state: Job): Promise<MapManifest> {
    return new Promise((resolve, reject) => {
      const child = fork(WORKER, ['--map-worker'], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'], execArgv: process.execArgv });
      try {
        if (child.pid) os.setPriority(child.pid, 19);
      } catch {
        /* not allowed: run at normal priority */
      }
      let stderr = '';
      child.stderr?.on('data', (d) => (stderr = (stderr + String(d)).slice(-2000)));
      const timer = setTimeout(() => child.kill('SIGKILL'), RENDER_TIMEOUT);
      let settled = false;
      child.on('message', (msg: { type: string; done?: number; total?: number; manifest?: MapManifest; error?: string }) => {
        if (msg.type === 'progress') {
          state.done = msg.done ?? 0;
          state.total = msg.total ?? 0;
        } else if (msg.type === 'done' && msg.manifest) {
          settled = true;
          resolve(msg.manifest);
        } else if (msg.type === 'error') {
          settled = true;
          reject(new Error(msg.error));
        }
      });
      child.on('exit', (code, signal) => {
        clearTimeout(timer);
        if (!settled) reject(new Error(signal === 'SIGKILL' ? 'the render took too long' : `the renderer stopped (${code ?? signal}) ${stderr.trim().split('\n').pop() ?? ''}`.trim()));
      });
      child.send(job);
    });
  }

  private async runScheduled(): Promise<void> {
    for (const inst of this.servers()) {
      const every = inst.rec.map?.renderEveryHours ?? 0;
      if (!every || !this.supported(inst) || inst.state !== 'running') continue;
      const job = this.jobs.get(inst.id);
      if (job && (job.state === 'snapshot' || job.state === 'rendering')) continue;
      const m = await this.manifest(inst.id);
      if (m && Date.now() - Date.parse(m.renderedAt) < every * 3600_000) continue;
      try {
        this.startRender(inst);
      } catch {
        /* busy */
      }
      return; // one server at a time
    }
  }

  /** Absolute path of a tile file, or an error. */
  tilePath(id: string, dim: string, zoom: string, file: string): string {
    if (!/^[012]$/.test(dim) || !/^-?\d$/.test(zoom) || !/^-?\d+_-?\d+(\.data)?\.png$/.test(file)) throw new HttpError(400, 'Bad tile path');
    return path.join(mapDir(id), dim, zoom, file);
  }

  async clear(inst: ServerInstance): Promise<void> {
    const job = this.jobs.get(inst.id);
    if (job && (job.state === 'snapshot' || job.state === 'rendering')) throw new HttpError(409, 'A render is running');
    await rmrf(mapDir(inst.id));
    this.jobs.delete(inst.id);
  }
}

let instance: WorldMapService | null = null;
export function worldMap(): WorldMapService {
  if (!instance) throw new Error('world map not started');
  return instance;
}
export function startWorldMap(servers: () => ServerInstance[]): WorldMapService {
  instance = new WorldMapService(servers);
  instance.start();
  return instance;
}
