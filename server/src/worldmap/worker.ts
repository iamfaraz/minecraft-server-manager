/**
 * Map render job, run in a low-priority child process so a render never slows the web app or the game.
 * Input (one IPC message): { source: { kind: 'bedrock', dbDir }, outDir, dims, previous: manifest | null }.
 * It sends { type: 'progress', done, total } while drawing and { type: 'done', manifest } or { type: 'error' }.
 * Only tiles whose chunks changed since the previous render are redrawn; zoomed-out tiles above them follow.
 */
import fs from 'node:fs';
import path from 'node:path';
import { unknownBlocks } from './colors.js';
import { LevelDb } from './leveldb.js';
import { decodePng, encodePng } from './png.js';
import { downscale, listTiles, renderTile, tileHash, TILE } from './render.js';
import { clusterSignatures, recordMarkers, scanChunks } from './structures.js';
import type { Dimension } from './subchunk.js';
import type { MapManifest, RenderJob } from './types.js';

const MAX_ZOOM_OUT = 6;

const tileFile = (outDir: string, dim: number, zoom: number, tx: number, tz: number, data = false) =>
  path.join(outDir, String(dim), String(zoom), `${tx}_${tz}${data ? '.data' : ''}.png`);

function write(file: string, img: Uint8Array): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, encodePng(TILE, TILE, img));
  fs.renameSync(tmp, file);
}

function read(file: string): Uint8Array | null {
  try {
    return decodePng(fs.readFileSync(file)).rgba;
  } catch {
    return null;
  }
}

export function runJob(job: RenderJob, progress: (done: number, total: number) => void = () => {}): MapManifest {
  const started = Date.now();
  const db = LevelDb.open(job.source.dbDir);
  try {
    const manifest: MapManifest = { version: 1, renderedAt: new Date().toISOString(), durationMs: 0, dims: {}, unknownBlocks: [], changedTiles: 0, markers: recordMarkers(db) };
    const plans = job.dims.map((dim) => ({ dim, tiles: listTiles(db, dim as Dimension) }));
    const total = plans.reduce((n, p) => n + p.tiles.size, 0);
    let done = 0;
    for (const { dim, tiles } of plans) {
      if (!tiles.size) continue;
      const prev = job.previous?.dims[dim];
      const hashes: Record<string, string> = {};
      const changed: Array<[number, number]> = [];
      const signatures: Record<string, Record<string, Record<string, number>>> = {};
      let chunks = 0;
      for (const [key, set] of tiles) {
        const [tx, tz] = key.split(',').map(Number);
        const hash = tileHash(db, dim as Dimension, set);
        hashes[key] = hash;
        chunks += set.size;
        if (prev?.hashes[key] !== hash || !fs.existsSync(tileFile(job.outDir, dim, 0, tx, tz))) {
          const img = renderTile(db, dim as Dimension, tx, tz);
          write(tileFile(job.outDir, dim, 0, tx, tz), img.color);
          write(tileFile(job.outDir, dim, 0, tx, tz, true), img.data);
          changed.push([tx, tz]);
          signatures[key] = scanChunks(db, dim as Dimension, set);
        } else {
          signatures[key] = prev?.signatures?.[key] ?? scanChunks(db, dim as Dimension, set);
        }
        progress(++done, total);
      }
      // tiles that no longer exist (a pruned or reset area)
      for (const key of Object.keys(prev?.hashes ?? {})) {
        if (hashes[key]) continue;
        const [tx, tz] = key.split(',').map(Number);
        for (const d of [false, true]) fs.rmSync(tileFile(job.outDir, dim, 0, tx, tz, d), { force: true });
        changed.push([tx, tz]);
      }
      const keys = [...tiles.keys()].map((k) => k.split(',').map(Number));
      const bounds = {
        minX: Math.min(...keys.map((k) => k[0])) * TILE,
        maxX: (Math.max(...keys.map((k) => k[0])) + 1) * TILE,
        minZ: Math.min(...keys.map((k) => k[1])) * TILE,
        maxZ: (Math.max(...keys.map((k) => k[1])) + 1) * TILE,
      };
      // zoom out until the whole dimension fits in a tile or two
      let minZoom = 0;
      const span = Math.max(bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ);
      while (minZoom > -MAX_ZOOM_OUT && span / 2 ** -minZoom > TILE * 2) minZoom--;
      let level = new Set(changed.map(([x, z]) => `${x},${z}`));
      let present = new Set(tiles.keys());
      for (let zoom = -1; zoom >= minZoom; zoom--) {
        const parents = new Set([...level].map((k) => k.split(',').map((n) => Math.floor(Number(n) / 2)).join(',')));
        const presentUp = new Set([...present].map((k) => k.split(',').map((n) => Math.floor(Number(n) / 2)).join(',')));
        // when the zoom range grew, draw the whole new level
        const fresh = (prev?.minZoom ?? 0) > zoom;
        for (const key of fresh ? presentUp : parents) {
          const [px, pz] = key.split(',').map(Number);
          const file = tileFile(job.outDir, dim, zoom, px, pz);
          if (!presentUp.has(key)) {
            fs.rmSync(file, { force: true });
            continue;
          }
          const kids = [
            [0, 0],
            [1, 0],
            [0, 1],
            [1, 1],
          ].map(([dx, dz]) => (present.has(`${px * 2 + dx},${pz * 2 + dz}`) ? read(tileFile(job.outDir, dim, zoom + 1, px * 2 + dx, pz * 2 + dz)) : null));
          write(file, downscale(kids));
        }
        level = fresh ? presentUp : parents;
        present = presentUp;
      }
      manifest.dims[dim] = { tiles: [...tiles.keys()], hashes, bounds, minZoom, chunks, signatures };
      manifest.markers.push(...clusterSignatures(dim, Object.assign({}, ...Object.values(signatures))));
      manifest.changedTiles += changed.length;
    }
    manifest.unknownBlocks = unknownBlocks();
    manifest.durationMs = Date.now() - started;
    return manifest;
  } finally {
    db.close();
  }
}

// Child-process entry point.
if (process.send && process.argv.includes('--map-worker')) {
  process.once('message', (job: RenderJob) => {
    try {
      let last = 0;
      const manifest = runJob(job, (done, total) => {
        if (Date.now() - last > 500 || done === total) {
          last = Date.now();
          process.send!({ type: 'progress', done, total });
        }
      });
      process.send!({ type: 'done', manifest }, () => process.exit(0));
    } catch (e) {
      process.send!({ type: 'error', error: e instanceof Error ? e.message : String(e) }, () => process.exit(1));
    }
  });
}
