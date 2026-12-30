/**
 * Places to label on the map. Villages and portals come from records Bedrock keeps; other structures aren't
 * stored in a form we can read, so they are found from blocks that only generate in them (gilded blackstone in
 * bastions, reinforced deepslate in ancient cities...). Those are marked "likely": a big build out of the same
 * blocks would be labelled too, and only explored chunks are seen.
 */
import type { LevelDb } from './leveldb.js';
import { chunkKey, decodeSubChunk, readNbtLE, TAG_SUBCHUNK, type Dimension } from './subchunk.js';

export interface MapMarker {
  dim: number;
  kind: string;
  label: string;
  x: number;
  z: number;
  /** from the world's own records, not guessed from blocks */
  exact: boolean;
}

interface Signature {
  kind: string;
  label: string;
  dims: number[];
  blocks: string[];
  /** blocks needed in one chunk for it to count */
  perChunk: number;
  /** blocks needed across a group of nearby chunks */
  total: number;
}

const SIGNATURES: Signature[] = [
  { kind: 'bastion', label: 'Bastion remnant', dims: [1], blocks: ['gilded_blackstone'], perChunk: 1, total: 3 },
  { kind: 'fortress', label: 'Nether fortress', dims: [1], blocks: ['nether_brick_fence'], perChunk: 4, total: 20 },
  { kind: 'ancient_city', label: 'Ancient city', dims: [0], blocks: ['reinforced_deepslate'], perChunk: 8, total: 30 },
  { kind: 'trial_chambers', label: 'Trial chambers', dims: [0], blocks: ['vault', 'trial_spawner'], perChunk: 1, total: 2 },
  { kind: 'stronghold', label: 'Stronghold', dims: [0], blocks: ['end_portal_frame'], perChunk: 1, total: 4 },
  { kind: 'monument', label: 'Ocean monument', dims: [0], blocks: ['prismarine_bricks', 'dark_prismarine'], perChunk: 30, total: 300 },
  { kind: 'end_city', label: 'End city', dims: [2], blocks: ['purpur_block', 'purpur_pillar'], perChunk: 30, total: 100 },
  { kind: 'ruined_portal', label: 'Ruined portal', dims: [0, 1], blocks: ['crying_obsidian'], perChunk: 1, total: 1 },
];

const BY_BLOCK = new Map<string, Signature[]>();
for (const s of SIGNATURES) for (const b of s.blocks) BY_BLOCK.set(`minecraft:${b}`, [...(BY_BLOCK.get(`minecraft:${b}`) ?? []), s]);

const SUB_RANGE: Record<Dimension, [number, number]> = { 0: [-4, 19], 1: [0, 7], 2: [0, 15] };

/** Signature-block counts per chunk ("x,z" -> kind -> count) for the given chunks. */
export function scanChunks(db: LevelDb, dim: Dimension, chunks: Iterable<string>): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {};
  const [lo, hi] = SUB_RANGE[dim];
  for (const c of chunks) {
    const [x, z] = c.split(',').map(Number);
    const counts: Record<string, number> = {};
    for (let s = lo; s <= hi; s++) {
      const v = db.get(chunkKey(x, z, dim, TAG_SUBCHUNK, s));
      if (!v) continue;
      let sub;
      try {
        sub = decodeSubChunk(v, s);
      } catch {
        continue;
      }
      const layer = sub.layers[0];
      const hits = layer.palette.map((p) => (BY_BLOCK.get(p.name) ?? []).filter((sig) => sig.dims.includes(dim)));
      if (!hits.some((h) => h.length)) continue;
      for (let i = 0; i < 4096; i++) for (const sig of hits[layer.indices[i]]) counts[sig.kind] = (counts[sig.kind] ?? 0) + 1;
    }
    const kept = Object.fromEntries(Object.entries(counts).filter(([k, n]) => n >= SIGNATURES.find((s) => s.kind === k)!.perChunk));
    if (Object.keys(kept).length) out[c] = kept;
  }
  return out;
}

/** Group nearby chunks of the same kind into one marker each. */
export function clusterSignatures(dim: number, perChunk: Record<string, Record<string, number>>): MapMarker[] {
  const markers: MapMarker[] = [];
  for (const sig of SIGNATURES) {
    const cells = new Map<string, number>();
    for (const [c, counts] of Object.entries(perChunk)) if (counts[sig.kind]) cells.set(c, counts[sig.kind]);
    const seen = new Set<string>();
    for (const start of cells.keys()) {
      if (seen.has(start)) continue;
      const queue = [start];
      seen.add(start);
      let total = 0, sx = 0, sz = 0;
      while (queue.length) {
        const c = queue.pop()!;
        const [x, z] = c.split(',').map(Number);
        const n = cells.get(c)!;
        total += n;
        sx += (x * 16 + 8) * n;
        sz += (z * 16 + 8) * n;
        for (let dx = -3; dx <= 3; dx++)
          for (let dz = -3; dz <= 3; dz++) {
            const k = `${x + dx},${z + dz}`;
            if (cells.has(k) && !seen.has(k)) {
              seen.add(k);
              queue.push(k);
            }
          }
      }
      if (total >= sig.total) markers.push({ dim, kind: sig.kind, label: sig.label, x: Math.round(sx / total), z: Math.round(sz / total), exact: false });
    }
  }
  return markers;
}

const VILLAGE_DIMS: Record<string, number> = { Overworld: 0, Nether: 1, TheEnd: 2 };

/** Villages and portals from the world's own records. */
export function recordMarkers(db: LevelDb): MapMarker[] {
  const out: MapMarker[] = [];
  for (const k of db.keys()) {
    const m = /^VILLAGE_(Overworld|Nether|TheEnd)_[0-9a-f-]+_INFO$/.exec(k.toString('latin1'));
    if (!m) continue;
    try {
      const v = readNbtLE(db.get(k)!).value as Record<string, unknown>;
      const n = (key: string) => Number(v[key]);
      if ([n('X0'), n('X1'), n('Z0'), n('Z1')].some((x) => !Number.isFinite(x))) continue;
      out.push({ dim: VILLAGE_DIMS[m[1]], kind: 'village', label: 'Village', x: Math.round((n('X0') + n('X1')) / 2), z: Math.round((n('Z0') + n('Z1')) / 2), exact: true });
    } catch {
      /* unreadable record */
    }
  }
  const portals = db.get(Buffer.from('portals'));
  if (portals) {
    try {
      const v = readNbtLE(portals).value as { data?: { PortalRecords?: Array<Record<string, unknown>> } };
      for (const p of v.data?.PortalRecords ?? []) {
        const dim = Number(p.DimId);
        if (![0, 1, 2].includes(dim)) continue;
        out.push({ dim, kind: 'portal', label: 'Nether portal', x: Number(p.TpX), z: Number(p.TpZ), exact: true });
      }
    } catch {
      /* unreadable record */
    }
  }
  return out;
}
