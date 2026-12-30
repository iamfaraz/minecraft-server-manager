/**
 * A small read-only LevelDB reader for Bedrock worlds (Mojang's fork: zlib (2) and raw deflate (4) blocks).
 * It reads a snapshot directory, not a live database, so it ignores the manifest and lock: every table and log
 * file is scanned, and for each key the entry with the highest sequence number wins.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const MAGIC = 0xdb4775248b80fb57n;
const TYPE_DELETE = 0;
const TYPE_VALUE = 1;

interface Location {
  seq: bigint;
  deleted: boolean;
  /** Table entries: file index, block offset and size. Log entries keep the value itself. */
  file?: number;
  block?: number;
  size?: number;
  value?: Buffer;
}

function readVarint(buf: Buffer, pos: number): [number, number] {
  let result = 0;
  let shift = 0;
  for (;;) {
    if (pos >= buf.length) throw new Error('truncated varint');
    const b = buf[pos++];
    result += (b & 0x7f) * 2 ** shift;
    if (!(b & 0x80)) return [result, pos];
    shift += 7;
    if (shift > 63) throw new Error('bad varint');
  }
}

/** Decode one block's entries (prefix-compressed keys with a restart array at the end). */
export function decodeBlock(block: Buffer): Array<[Buffer, Buffer]> {
  if (block.length < 4) return [];
  const restarts = block.readUInt32LE(block.length - 4);
  const end = block.length - 4 - restarts * 4;
  const out: Array<[Buffer, Buffer]> = [];
  let pos = 0;
  let last = Buffer.alloc(0);
  while (pos < end) {
    let shared: number, nonShared: number, valueLen: number;
    [shared, pos] = readVarint(block, pos);
    [nonShared, pos] = readVarint(block, pos);
    [valueLen, pos] = readVarint(block, pos);
    const key = Buffer.concat([last.subarray(0, shared), block.subarray(pos, pos + nonShared)]);
    pos += nonShared;
    out.push([key, block.subarray(pos, pos + valueLen)]);
    pos += valueLen;
    last = key;
  }
  return out;
}

function decompress(raw: Buffer, type: number): Buffer {
  switch (type) {
    case 0:
      return raw;
    case 2:
      return zlib.inflateSync(raw);
    case 4:
      return zlib.inflateRawSync(raw);
    default:
      throw new Error(`unsupported LevelDB compression ${type}`);
  }
}

function readHandle(buf: Buffer, pos: number): [number, number, number] {
  let offset: number, size: number;
  [offset, pos] = readVarint(buf, pos);
  [size, pos] = readVarint(buf, pos);
  return [offset, size, pos];
}

function splitInternalKey(ikey: Buffer): { key: Buffer; seq: bigint; type: number } {
  const tag = ikey.readBigUInt64LE(ikey.length - 8);
  return { key: ikey.subarray(0, ikey.length - 8), seq: tag >> 8n, type: Number(tag & 0xffn) };
}

/** Records of a LevelDB log (.log) file, reassembled from its 32 KiB blocks. */
export function logRecords(data: Buffer): Buffer[] {
  const BLOCK = 32768;
  const out: Buffer[] = [];
  let parts: Buffer[] = [];
  let pos = 0;
  while (pos + 7 <= data.length) {
    const left = BLOCK - (pos % BLOCK);
    if (left < 7) {
      pos += left;
      continue;
    }
    const len = data.readUInt16LE(pos + 4);
    const type = data[pos + 6];
    if (type === 0 && len === 0) {
      pos += left; // zero padding up to the end of the block
      continue;
    }
    const payload = data.subarray(pos + 7, pos + 7 + len);
    pos += 7 + len;
    if (type === 1) out.push(payload);
    else if (type === 2) parts = [payload];
    else if (type === 3) parts.push(payload);
    else if (type === 4) {
      parts.push(payload);
      out.push(Buffer.concat(parts));
      parts = [];
    } else break; // corrupt or torn tail
  }
  return out;
}

export class LevelDb {
  private readonly files: string[] = [];
  private readonly index = new Map<string, Location>();
  private readonly cache = new Map<string, Array<[Buffer, Buffer]>>();
  private readonly fds = new Map<number, number>();

  private constructor(private readonly dir: string) {}

  /** Scan every table and log in a database directory. Values stay on disk until read. */
  static open(dir: string): LevelDb {
    const db = new LevelDb(dir);
    const names = fs.readdirSync(dir);
    for (const name of names.filter((n) => /\.(ldb|sst)$/.test(n)).sort()) db.scanTable(name);
    for (const name of names.filter((n) => /\.log$/.test(n)).sort()) db.scanLog(name);
    return db;
  }

  private put(key: Buffer, loc: Location): void {
    const k = key.toString('latin1');
    const old = this.index.get(k);
    if (!old || loc.seq >= old.seq) this.index.set(k, loc);
  }

  private readRaw(file: number, offset: number, size: number): Buffer {
    let fd = this.fds.get(file);
    if (fd === undefined) {
      fd = fs.openSync(path.join(this.dir, this.files[file]), 'r');
      this.fds.set(file, fd);
    }
    const buf = Buffer.alloc(size + 5);
    fs.readSync(fd, buf, 0, size + 5, offset);
    return decompress(buf.subarray(0, size), buf[size]);
  }

  private scanTable(name: string): void {
    const file = this.files.push(name) - 1;
    const full = path.join(this.dir, name);
    const len = fs.statSync(full).size;
    if (len < 48) return;
    const footer = Buffer.alloc(48);
    const fd = fs.openSync(full, 'r');
    try {
      fs.readSync(fd, footer, 0, 48, len - 48);
    } finally {
      fs.closeSync(fd);
    }
    if (footer.readBigUInt64LE(40) !== MAGIC) return; // not a table (or a torn one)
    const [, , p] = readHandle(footer, 0);
    const [idxOff, idxSize] = readHandle(footer, p);
    for (const [, handle] of decodeBlock(this.readRaw(file, idxOff, idxSize))) {
      const [off, size] = readHandle(handle, 0);
      for (const [ikey] of decodeBlock(this.readRaw(file, off, size))) {
        const { key, seq, type } = splitInternalKey(ikey);
        this.put(key, { seq, deleted: type === TYPE_DELETE, file, block: off, size });
      }
    }
  }

  private scanLog(name: string): void {
    const data = fs.readFileSync(path.join(this.dir, name));
    for (const rec of logRecords(data)) {
      if (rec.length < 12) continue;
      let seq = rec.readBigUInt64LE(0);
      const count = rec.readUInt32LE(8);
      let pos = 12;
      try {
        for (let i = 0; i < count; i++, seq++) {
          const type = rec[pos++];
          let klen: number;
          [klen, pos] = readVarint(rec, pos);
          const key = Buffer.from(rec.subarray(pos, pos + klen));
          pos += klen;
          if (type === TYPE_VALUE) {
            let vlen: number;
            [vlen, pos] = readVarint(rec, pos);
            this.put(key, { seq, deleted: false, value: Buffer.from(rec.subarray(pos, pos + vlen)) });
            pos += vlen;
          } else if (type === TYPE_DELETE) {
            this.put(key, { seq, deleted: true });
          } else break;
        }
      } catch {
        /* torn write at the end of the log: keep what was read */
      }
    }
  }

  /** Every live key. */
  *keys(): Generator<Buffer> {
    for (const [k, loc] of this.index) if (!loc.deleted) yield Buffer.from(k, 'latin1');
  }

  get size(): number {
    let n = 0;
    for (const loc of this.index.values()) if (!loc.deleted) n++;
    return n;
  }

  get(key: Buffer): Buffer | undefined {
    const loc = this.index.get(key.toString('latin1'));
    if (!loc || loc.deleted) return undefined;
    if (loc.value) return loc.value;
    const ck = `${loc.file}:${loc.block}`;
    let entries = this.cache.get(ck);
    if (!entries) {
      entries = decodeBlock(this.readRaw(loc.file!, loc.block!, loc.size!));
      if (this.cache.size > 256) this.cache.delete(this.cache.keys().next().value!);
      this.cache.set(ck, entries);
    }
    let best: { seq: bigint; value: Buffer } | undefined;
    for (const [ikey, value] of entries) {
      const s = splitInternalKey(ikey);
      if (s.seq === loc.seq && s.key.equals(key)) best = { seq: s.seq, value };
    }
    return best?.value;
  }

  close(): void {
    for (const fd of this.fds.values()) fs.closeSync(fd);
    this.fds.clear();
    this.cache.clear();
  }
}
