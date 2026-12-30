/**
 * Top-down map tiles from a Bedrock world snapshot. One tile is 512x512 blocks at one pixel per block
 * (32x32 chunks). Each tile has a colour image and a data image (R = biome id, G/B = surface y + 64) that the
 * web app reads for the biome and height under the cursor.
 */
import crypto from 'node:crypto';
import { blockColor, WATER_NAMES } from './colors.js';
import type { LevelDb } from './leveldb.js';
import { chunkKey, decodeSubChunk, parseChunkKey, TAG_DATA3D, TAG_SUBCHUNK, type Dimension, type SubChunk } from './subchunk.js';

export const TILE = 512;
export const CHUNKS_PER_TILE = TILE / 16;

/** Sub-chunk index range per dimension: overworld y -64..319, nether 0..127, end 0..255. */
const SUB_RANGE: Record<Dimension, [number, number]> = { 0: [-4, 19], 1: [0, 7], 2: [0, 15] };
const WATER_RGB = [63, 118, 228];

export const tileOf = (chunk: number) => Math.floor(chunk / CHUNKS_PER_TILE);

/** Chunks in the snapshot that have block data, grouped by tile ("tx,tz"). */
export function listTiles(db: LevelDb, dim: Dimension): Map<string, Set<string>> {
  const tiles = new Map<string, Set<string>>();
  for (const k of db.keys()) {
    const p = parseChunkKey(k);
    if (!p || p.dim !== dim || p.tag !== TAG_SUBCHUNK) continue;
    const t = `${tileOf(p.x)},${tileOf(p.z)}`;
    let set = tiles.get(t);
    if (!set) tiles.set(t, (set = new Set()));
    set.add(`${p.x},${p.z}`);
  }
  return tiles;
}

/** A fingerprint of everything a tile is drawn from, to skip tiles that haven't changed since the last render. */
export function tileHash(db: LevelDb, dim: Dimension, chunks: Iterable<string>): string {
  const h = crypto.createHash('sha1');
  const [lo, hi] = SUB_RANGE[dim];
  for (const c of [...chunks].sort()) {
    const [x, z] = c.split(',').map(Number);
    h.update(c);
    for (let s = lo; s <= hi; s++) {
      const v = db.get(chunkKey(x, z, dim, TAG_SUBCHUNK, s));
      if (v) h.update(v);
    }
    const d = db.get(chunkKey(x, z, dim, TAG_DATA3D));
    if (d) h.update(d);
  }
  return h.digest('hex');
}

interface BiomeStorage {
  indices: Uint16Array | null;
  ids: number[];
}

/** Biomes per sub-chunk from a Data3D record (after the 512-byte height map), bottom first. */
export function parseBiomes(buf: Buffer): BiomeStorage[] {
  const out: BiomeStorage[] = [];
  let pos = 512;
  while (pos < buf.length) {
    const header = buf[pos++];
    if (header === 0xff) {
      // same as the sub-chunk below
      out.push(out[out.length - 1] ?? { indices: null, ids: [0] });
      continue;
    }
    const bits = header >> 1;
    let indices: Uint16Array | null = null;
    if (bits > 0) {
      if (bits > 16) break;
      const per = Math.floor(32 / bits);
      const words = Math.ceil(4096 / per);
      const mask = (1 << bits) - 1;
      indices = new Uint16Array(4096);
      let i = 0;
      for (let w = 0; w < words; w++) {
        const word = buf.readUInt32LE(pos + w * 4);
        for (let j = 0; j < per && i < 4096; j++, i++) indices[i] = (word >>> (j * bits)) & mask;
      }
      pos += words * 4;
    }
    // a single-biome storage has no palette count, like block storages
    let n = 1;
    if (bits > 0) {
      n = buf.readInt32LE(pos);
      pos += 4;
    }
    const ids: number[] = [];
    for (let i = 0; i < n; i++, pos += 4) ids.push(buf.readInt32LE(pos));
    out.push({ indices, ids });
  }
  return out;
}

export interface TileImages {
  color: Uint8Array;
  data: Uint8Array;
  chunks: number;
}

interface Column {
  rgb: [number, number, number];
  y: number;
  biome: number;
}

/** Colour of every palette entry of a layer, cached per sub-chunk. */
function layerColors(sub: SubChunk, layer: number): Uint32Array | null {
  const l = sub.layers[layer];
  if (!l) return null;
  return Uint32Array.from(l.palette, (p) => (WATER_NAMES.has(p.name.replace('minecraft:', '')) ? 1 : blockColor(p.name)));
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

export function renderTile(db: LevelDb, dim: Dimension, tx: number, tz: number): TileImages {
  const color = new Uint8Array(TILE * TILE * 4);
  const data = new Uint8Array(TILE * TILE * 4);
  const heights = new Int16Array((TILE + 1) * TILE).fill(-32768); // one extra row: the row north of the tile
  const [lo, hi] = SUB_RANGE[dim];
  let chunks = 0;

  const columnOf = (subs: Array<{ sub: SubChunk; c0: Uint32Array | null; c1: Uint32Array | null } | null>, biomes: BiomeStorage[], x: number, z: number): Column | null => {
    let overlay: [number, number, number] | null = null;
    let overlayW = 0;
    let waterTop: number | null = null;
    let waterDepth = 0;
    let inRoof = dim === 1; // the Nether: look under the bedrock roof
    for (let s = hi; s >= lo; s--) {
      const e = subs[s - lo];
      if (!e) {
        inRoof = false;
        continue;
      }
      const l0 = e.sub.layers[0];
      const l1 = e.sub.layers[1];
      for (let y = 15; y >= 0; y--) {
        const i = x * 256 + z * 16 + y;
        let c = e.c0![l0.indices[i]];
        // the second layer holds water around waterlogged blocks: see-through ones (seagrass, fences) read as water
        if (c !== 1 && l1 && e.c1![l1.indices[i]] === 1 && (c & 0xff) < 200) c = 1;
        if (inRoof) {
          if (c === 0) inRoof = false;
          continue;
        }
        if (c === 0) continue;
        const wy = s * 16 + y;
        if (c === 1) {
          if (waterTop === null) waterTop = wy;
          waterDepth++;
          if (waterDepth < 24) continue;
          c = 0x202020ff; // very deep water: stop looking
        }
        const a = c & 0xff;
        const rgb: [number, number, number] = [(c >>> 24) & 0xff, (c >>> 16) & 0xff, (c >>> 8) & 0xff];
        if (a < 160 && waterTop === null && overlayW < 0.6) {
          // flowers, grass, torches: tint what's below
          const w = (a / 255) * 0.7;
          overlay = overlay ? [mix(overlay[0], rgb[0], w), mix(overlay[1], rgb[1], w), mix(overlay[2], rgb[2], w)] : rgb;
          overlayW = Math.min(0.6, overlayW + w);
          continue;
        }
        let out = rgb;
        if (overlay) out = [mix(out[0], overlay[0], overlayW), mix(out[1], overlay[1], overlayW), mix(out[2], overlay[2], overlayW)];
        if (waterTop !== null) {
          const t = Math.min(0.9, 0.62 + waterDepth * 0.035);
          out = [mix(out[0], WATER_RGB[0], t), mix(out[1], WATER_RGB[1], t), mix(out[2], WATER_RGB[2], t)];
        }
        const top = waterTop ?? wy;
        return { rgb: out, y: top, biome: biomeAt(biomes, lo, top, x, z) };
      }
    }
    if (waterTop !== null) return { rgb: [WATER_RGB[0] * 0.5, WATER_RGB[1] * 0.5, WATER_RGB[2] * 0.6], y: waterTop, biome: biomeAt(biomes, lo, waterTop, x, z) };
    return null;
  };

  const drawChunk = (cx: number, cz: number, rowOnly: boolean) => {
    const subs: Array<{ sub: SubChunk; c0: Uint32Array | null; c1: Uint32Array | null } | null> = [];
    let any = false;
    for (let s = lo; s <= hi; s++) {
      const v = db.get(chunkKey(cx, cz, dim, TAG_SUBCHUNK, s));
      if (!v) {
        subs.push(null);
        continue;
      }
      try {
        const sub = decodeSubChunk(v, s);
        subs.push({ sub, c0: layerColors(sub, 0), c1: layerColors(sub, 1) });
        any = true;
      } catch {
        subs.push(null);
      }
    }
    if (!any) return false;
    const d3 = db.get(chunkKey(cx, cz, dim, TAG_DATA3D));
    let biomes: BiomeStorage[] = [];
    try {
      if (d3) biomes = parseBiomes(d3);
    } catch {
      /* draw without biomes */
    }
    const ox = (cx - tx * CHUNKS_PER_TILE) * 16;
    const oz = (cz - tz * CHUNKS_PER_TILE) * 16;
    for (let x = 0; x < 16; x++) {
      for (let z = rowOnly ? 15 : 0; z < 16; z++) {
        const col = columnOf(subs, biomes, x, z);
        if (!col) continue;
        const px = ox + x;
        const pz = oz + z; // -1 for the row north of the tile
        heights[(pz + 1) * TILE + px] = col.y;
        if (pz < 0) continue;
        const o = (pz * TILE + px) * 4;
        color[o] = col.rgb[0];
        color[o + 1] = col.rgb[1];
        color[o + 2] = col.rgb[2];
        color[o + 3] = 255;
        const h = col.y + 64;
        data[o] = col.biome & 0xff;
        data[o + 1] = (h >> 8) & 0xff;
        data[o + 2] = h & 0xff;
        data[o + 3] = 255;
      }
    }
    return true;
  };

  const c0x = tx * CHUNKS_PER_TILE;
  const c0z = tz * CHUNKS_PER_TILE;
  for (let cx = c0x; cx < c0x + CHUNKS_PER_TILE; cx++) {
    drawChunk(cx, c0z - 1, true); // the last row of the chunk to the north, for shading the first row
    for (let cz = c0z; cz < c0z + CHUNKS_PER_TILE; cz++) if (drawChunk(cx, cz, false)) chunks++;
  }

  // Shade by slope: lighter where the ground rises from north to south, darker where it falls.
  for (let z = 0; z < TILE; z++) {
    for (let x = 0; x < TILE; x++) {
      const h = heights[(z + 1) * TILE + x];
      const n = heights[z * TILE + x];
      if (h === -32768 || n === -32768) continue;
      const d = h - n;
      if (!d) continue;
      const f = d > 0 ? Math.min(1.22, 1 + d * 0.07) : Math.max(0.72, 1 + d * 0.07);
      const o = (z * TILE + x) * 4;
      for (let k = 0; k < 3; k++) color[o + k] = Math.min(255, Math.round(color[o + k] * f));
    }
  }
  return { color, data, chunks };
}

function biomeAt(biomes: BiomeStorage[], lo: number, y: number, x: number, z: number): number {
  const st = biomes[(y >> 4) - lo] ?? biomes[biomes.length - 1];
  if (!st) return 0;
  if (!st.indices) return st.ids[0] ?? 0;
  return st.ids[st.indices[x * 256 + z * 16 + (y & 15)]] ?? 0;
}

/** Halve four child tiles (nw, ne, sw, se; null when missing) into one tile of the next zoom level out. */
export function downscale(children: Array<Uint8Array | null>): Uint8Array {
  const out = new Uint8Array(TILE * TILE * 4);
  const half = TILE / 2;
  children.forEach((src, q) => {
    if (!src) return;
    const qx = (q % 2) * half;
    const qz = Math.floor(q / 2) * half;
    for (let z = 0; z < half; z++) {
      for (let x = 0; x < half; x++) {
        let r = 0, g = 0, b = 0, a = 0;
        for (const [dx, dz] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
          const o = ((z * 2 + dz) * TILE + x * 2 + dx) * 4;
          const al = src[o + 3];
          r += src[o] * al;
          g += src[o + 1] * al;
          b += src[o + 2] * al;
          a += al;
        }
        if (!a) continue;
        const o = ((qz + z) * TILE + qx + x) * 4;
        out[o] = Math.round(r / a);
        out[o + 1] = Math.round(g / a);
        out[o + 2] = Math.round(b / a);
        out[o + 3] = Math.round(a / 4);
      }
    }
  });
  return out;
}
