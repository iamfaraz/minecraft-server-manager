/**
 * Bedrock on-disk chunk data: sub-chunks (key tag 47) with block palettes in little-endian NBT, and the keys
 * that address them. Only what the map needs is decoded.
 */

export const TAG_DATA3D = 43;
export const TAG_VERSION = 44;
export const TAG_SUBCHUNK = 47;
export const TAG_LEGACY_VERSION = 118;

export type Dimension = 0 | 1 | 2;

export function chunkKey(x: number, z: number, dim: Dimension, tag: number, sub?: number): Buffer {
  const len = (dim === 0 ? 9 : 13) + (sub === undefined ? 0 : 1);
  const key = Buffer.alloc(len);
  key.writeInt32LE(x, 0);
  key.writeInt32LE(z, 4);
  let p = 8;
  if (dim !== 0) {
    key.writeInt32LE(dim, 8);
    p = 12;
  }
  key[p] = tag;
  if (sub !== undefined) key.writeInt8(sub, p + 1);
  return key;
}

/** Parse a chunk key. Returns null for keys that aren't per-chunk (players, villages, level data...). */
export function parseChunkKey(key: Buffer): { x: number; z: number; dim: Dimension; tag: number; sub?: number } | null {
  let dim = 0;
  let p = 8;
  if (key.length === 13 || key.length === 14) {
    dim = key.readInt32LE(8);
    p = 12;
  } else if (key.length !== 9 && key.length !== 10) return null;
  if (dim !== 0 && dim !== 1 && dim !== 2) return null;
  const tag = key[p];
  if (tag < 43 || tag > 128) return null;
  const hasSub = key.length === p + 2;
  if (hasSub && tag !== TAG_SUBCHUNK) return null;
  return { x: key.readInt32LE(0), z: key.readInt32LE(4), dim: dim as Dimension, tag, sub: hasSub ? key.readInt8(p + 1) : undefined };
}

// ---- little-endian NBT (just enough for palette entries) ----

type Nbt = number | bigint | string | Nbt[] | { [k: string]: Nbt } | Int8Array | Int32Array | BigInt64Array;

class Reader {
  constructor(
    readonly buf: Buffer,
    public pos: number,
  ) {}
  u8() {
    return this.buf[this.pos++];
  }
  str() {
    const n = this.buf.readUInt16LE(this.pos);
    this.pos += 2;
    const s = this.buf.toString('utf8', this.pos, this.pos + n);
    this.pos += n;
    return s;
  }
  i32() {
    const v = this.buf.readInt32LE(this.pos);
    this.pos += 4;
    return v;
  }
  payload(type: number): Nbt {
    const b = this.buf;
    switch (type) {
      case 1:
        return b.readInt8(this.pos++);
      case 2:
        this.pos += 2;
        return b.readInt16LE(this.pos - 2);
      case 3:
        return this.i32();
      case 4:
        this.pos += 8;
        return b.readBigInt64LE(this.pos - 8);
      case 5:
        this.pos += 4;
        return b.readFloatLE(this.pos - 4);
      case 6:
        this.pos += 8;
        return b.readDoubleLE(this.pos - 8);
      case 7: {
        const n = this.i32();
        this.pos += n;
        return new Int8Array(b.subarray(this.pos - n, this.pos));
      }
      case 8:
        return this.str();
      case 9: {
        const t = this.u8();
        const n = this.i32();
        const out: Nbt[] = [];
        for (let i = 0; i < n; i++) out.push(this.payload(t));
        return out;
      }
      case 10: {
        const out: { [k: string]: Nbt } = {};
        for (;;) {
          const t = this.u8();
          if (t === 0) return out;
          const name = this.str();
          out[name] = this.payload(t);
        }
      }
      case 11: {
        const n = this.i32();
        const out = new Int32Array(n);
        for (let i = 0; i < n; i++) out[i] = this.i32();
        return out;
      }
      case 12: {
        const n = this.i32();
        this.pos += n * 8;
        return new BigInt64Array(0);
      }
      default:
        throw new Error(`bad NBT tag ${type}`);
    }
  }
}

/** Read one named little-endian NBT tag at pos. */
export function readNbtLE(buf: Buffer, pos = 0): { value: Nbt; end: number } {
  const r = new Reader(buf, pos);
  const type = r.u8();
  if (type === 0) return { value: {}, end: r.pos };
  r.str();
  const value = r.payload(type);
  return { value, end: r.pos };
}

// ---- sub-chunks ----

export interface PaletteBlock {
  name: string;
  states: Record<string, string | number>;
}

export interface Storage {
  /** 4096 palette indices in x*256 + z*16 + y order. */
  indices: Uint16Array;
  palette: PaletteBlock[];
}

export interface SubChunk {
  /** Sub-chunk index (block y / 16), from the key or the v9 header. */
  y: number;
  /** Layer 0 is blocks; layer 1, when present, is water inside waterlogged blocks. */
  layers: Storage[];
}

function toState(v: Nbt): string | number {
  if (typeof v === 'number' || typeof v === 'string') return v;
  if (typeof v === 'bigint') return Number(v);
  return String(v);
}

export function decodeSubChunk(buf: Buffer, keyY: number): SubChunk {
  let pos = 0;
  const version = buf[pos++];
  let count = 1;
  let y = keyY;
  if (version === 8 || version === 9) {
    count = buf[pos++];
    if (version === 9) y = buf.readInt8(pos++);
  } else if (version !== 1) {
    throw new Error(`unsupported sub-chunk version ${version}`);
  }
  const layers: Storage[] = [];
  for (let l = 0; l < count; l++) {
    const header = buf[pos++];
    const bits = header >> 1;
    const indices = new Uint16Array(4096);
    if (bits > 0) {
      if (bits > 16) throw new Error(`bad bits per block ${bits}`);
      const perWord = Math.floor(32 / bits);
      const words = Math.ceil(4096 / perWord);
      const mask = (1 << bits) - 1;
      let i = 0;
      for (let w = 0; w < words; w++) {
        const word = buf.readUInt32LE(pos + w * 4);
        for (let j = 0; j < perWord && i < 4096; j++, i++) indices[i] = (word >>> (j * bits)) & mask;
      }
      pos += words * 4;
    }
    // A storage of a single block (0 bits) has no palette count: it holds exactly one entry.
    let n = 1;
    if (bits > 0) {
      n = buf.readUInt32LE(pos);
      pos += 4;
    }
    if (n < 1 || n > 4096) throw new Error(`bad palette size ${n}`);
    const palette: PaletteBlock[] = [];
    for (let i = 0; i < n; i++) {
      const { value, end } = readNbtLE(buf, pos);
      pos = end;
      const c = value as { name?: Nbt; states?: Nbt };
      const states: Record<string, string | number> = {};
      if (c.states && typeof c.states === 'object' && !Array.isArray(c.states) && !ArrayBuffer.isView(c.states)) {
        for (const [k, v] of Object.entries(c.states as Record<string, Nbt>)) states[k] = toState(v);
      }
      palette.push({ name: typeof c.name === 'string' ? c.name : 'minecraft:air', states });
    }
    layers.push({ indices, palette });
  }
  return { y, layers };
}
