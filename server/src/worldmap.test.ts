import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import zlib from 'node:zlib';
import { parseBiomes, renderTile, TILE } from './worldmap/render.js';
import { LevelDb, logRecords } from './worldmap/leveldb.js';
import { decodePng, encodePng } from './worldmap/png.js';
import { chunkKey, decodeSubChunk, parseChunkKey, TAG_DATA3D, TAG_SUBCHUNK } from './worldmap/subchunk.js';
import { runJob } from './worldmap/worker.js';
import { withWorldLock } from './worldsnap.js';
import { blockColor } from './worldmap/colors.js';

// ---- writers for test fixtures ----

function varint(n: number): Buffer {
  const out: number[] = [];
  while (n >= 0x80) {
    out.push((n & 0x7f) | 0x80);
    n = Math.floor(n / 128);
  }
  out.push(n);
  return Buffer.from(out);
}

function ikey(key: Buffer, seq: number, type = 1): Buffer {
  const tag = Buffer.alloc(8);
  tag.writeBigUInt64LE((BigInt(seq) << 8n) | BigInt(type));
  return Buffer.concat([key, tag]);
}

/** A block without prefix compression (shared = 0) and one restart point. */
function block(entries: Array<[Buffer, Buffer]>): Buffer {
  const parts = entries.map(([k, v]) => Buffer.concat([varint(0), varint(k.length), varint(v.length), k, v]));
  const tail = Buffer.alloc(8);
  tail.writeUInt32LE(0, 0);
  tail.writeUInt32LE(1, 4);
  return Buffer.concat([...parts, tail]);
}

/** One table: a raw-deflate data block, an index block and the footer. Entries must be sorted by key. */
function table(entries: Array<[Buffer, Buffer]>): Buffer {
  const data = zlib.deflateRawSync(block(entries));
  const out: Buffer[] = [data, Buffer.from([4, 0, 0, 0, 0])];
  const handle = Buffer.concat([varint(0), varint(data.length)]);
  const idx = block([[entries[entries.length - 1][0], handle]]);
  const idxOff = data.length + 5;
  out.push(idx, Buffer.from([0, 0, 0, 0, 0]));
  const meta = block([]);
  const metaOff = idxOff + idx.length + 5;
  out.push(meta, Buffer.from([0, 0, 0, 0, 0]));
  const footer = Buffer.alloc(48);
  const handles = Buffer.concat([varint(metaOff), varint(meta.length), varint(idxOff), varint(idx.length)]);
  handles.copy(footer);
  footer.writeBigUInt64LE(0xdb4775248b80fb57n, 40);
  out.push(footer);
  return Buffer.concat(out);
}

/** A log with one write batch in one record. Values of null are deletions. */
function log(seq: number, puts: Array<[Buffer, Buffer | null]>): Buffer {
  const head = Buffer.alloc(12);
  head.writeBigUInt64LE(BigInt(seq));
  head.writeUInt32LE(puts.length, 8);
  const body = Buffer.concat([head, ...puts.map(([k, v]) => (v ? Buffer.concat([Buffer.from([1]), varint(k.length), k, varint(v.length), v]) : Buffer.concat([Buffer.from([0]), varint(k.length), k])))]);
  const rec = Buffer.alloc(7);
  rec.writeUInt16LE(body.length, 4);
  rec[6] = 1;
  return Buffer.concat([rec, body]);
}

function nbtString(s: string): Buffer {
  const b = Buffer.from(s, 'utf8');
  const len = Buffer.alloc(2);
  len.writeUInt16LE(b.length);
  return Buffer.concat([len, b]);
}

/** A palette entry: { name, states: {}, version } in little-endian NBT. */
function paletteEntry(name: string): Buffer {
  const version = Buffer.alloc(4);
  version.writeInt32LE(18168865);
  return Buffer.concat([
    Buffer.from([10]), nbtString(''),
    Buffer.from([8]), nbtString('name'), nbtString(name),
    Buffer.from([10]), nbtString('states'), Buffer.from([0]),
    Buffer.from([3]), nbtString('version'), version,
    Buffer.from([0]),
  ]);
}

/** A v9 sub-chunk. blockAt(x, y, z) returns a palette index. */
function subChunk(y: number, palette: string[], blockAt: (x: number, y: number, z: number) => number): Buffer {
  if (palette.length === 1) return Buffer.concat([Buffer.from([9, 1, y & 0xff, 0]), paletteEntry(palette[0])]);
  const bits = 4;
  const words = Buffer.alloc(4096 / 8 * 4);
  for (let x = 0; x < 16; x++)
    for (let z = 0; z < 16; z++)
      for (let yy = 0; yy < 16; yy++) {
        const i = x * 256 + z * 16 + yy;
        const w = Math.floor(i / 8);
        words.writeUInt32LE((words.readUInt32LE(w * 4) | (blockAt(x, yy, z) << ((i % 8) * bits))) >>> 0, w * 4);
      }
  const count = Buffer.alloc(4);
  count.writeUInt32LE(palette.length);
  return Buffer.concat([Buffer.from([9, 1, y & 0xff, bits << 1]), words, count, ...palette.map(paletteEntry)]);
}

/** Data3D: a height map, then one single-biome storage per sub-chunk (24 for the overworld). */
function data3d(biome: number): Buffer {
  const parts = [Buffer.alloc(512)];
  for (let i = 0; i < 24; i++) {
    const id = Buffer.alloc(4);
    id.writeInt32LE(biome);
    parts.push(Buffer.from([0]), id);
  }
  return Buffer.concat(parts);
}

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mcsm-map-test-'));
const sortEntries = (e: Array<[Buffer, Buffer]>) => e.sort((a, b) => Buffer.compare(a[0], b[0]));

/** A world with grass at y = 64 in chunk (0,0), a pool of water at x 0..3, and stone under it. */
function world(dir: string, opts: { grass?: string } = {}) {
  const grass = opts.grass ?? 'minecraft:grass_block';
  const sub4 = subChunk(4, ['minecraft:air', grass, 'minecraft:water', 'minecraft:stone'], (x, y) => {
    if (y === 0 && x < 4) return 2; // water at y 64
    if (y === 0) return 1; // grass at y 64
    return 0;
  });
  const sub3 = subChunk(3, ['minecraft:stone'], () => 0);
  const entries: Array<[Buffer, Buffer]> = sortEntries([
    [ikey(chunkKey(0, 0, 0, TAG_SUBCHUNK, 4), 1), sub4],
    [ikey(chunkKey(0, 0, 0, TAG_SUBCHUNK, 3), 2), sub3],
    [ikey(chunkKey(0, 0, 0, TAG_DATA3D), 3), data3d(1)],
  ]);
  fs.writeFileSync(path.join(dir, '000005.ldb'), table(entries));
}

// ---- tests ----

test('LevelDB: reads tables, logs override older values, deletions hide keys', () => {
  const dir = tmp();
  const a = Buffer.from('alpha');
  const b = Buffer.from('beta');
  const c = Buffer.from('gamma');
  fs.writeFileSync(path.join(dir, '000001.ldb'), table(sortEntries([[ikey(a, 1), Buffer.from('1')], [ikey(b, 2), Buffer.from('2')], [ikey(c, 3), Buffer.from('3')]])));
  fs.writeFileSync(path.join(dir, '000002.log'), log(10, [[a, Buffer.from('newer')], [c, null]]));
  const db = LevelDb.open(dir);
  assert.equal(db.get(a)?.toString(), 'newer');
  assert.equal(db.get(b)?.toString(), '2');
  assert.equal(db.get(c), undefined);
  assert.equal(db.size, 2);
  db.close();
});

test('LevelDB: log records split across fragments are joined', () => {
  const frag = (type: number, payload: Buffer) => {
    const h = Buffer.alloc(7);
    h.writeUInt16LE(payload.length, 4);
    h[6] = type;
    return Buffer.concat([h, payload]);
  };
  const recs = logRecords(Buffer.concat([frag(2, Buffer.from('he')), frag(3, Buffer.from('ll')), frag(4, Buffer.from('o')), frag(1, Buffer.from('x'))]));
  assert.deepEqual(recs.map(String), ['hello', 'x']);
});

test('chunk keys round-trip, other keys are ignored', () => {
  assert.deepEqual(parseChunkKey(chunkKey(-3, 7, 0, TAG_SUBCHUNK, -4)), { x: -3, z: 7, dim: 0, tag: 47, sub: -4 });
  assert.deepEqual(parseChunkKey(chunkKey(5, -1, 1, TAG_DATA3D)), { x: 5, z: -1, dim: 1, tag: 43, sub: undefined });
  assert.equal(parseChunkKey(Buffer.from('~local_player')), null);
});

test('sub-chunks: palette indices and single-block storages (no palette count)', () => {
  const s = decodeSubChunk(subChunk(2, ['minecraft:air', 'minecraft:stone'], (x, y, z) => (x === 1 && y === 2 && z === 3 ? 1 : 0)), 0);
  assert.equal(s.y, 2);
  assert.equal(s.layers[0].palette[s.layers[0].indices[1 * 256 + 3 * 16 + 2]].name, 'minecraft:stone');
  assert.equal(s.layers[0].indices[0], 0);
  const one = decodeSubChunk(subChunk(-1, ['minecraft:deepslate'], () => 0), 0);
  assert.equal(one.y, -1);
  assert.deepEqual(one.layers[0].palette, [{ name: 'minecraft:deepslate', states: {} }]);
});

test('biomes: single-biome storages and "same as below" markers', () => {
  const id = Buffer.alloc(4);
  id.writeInt32LE(21);
  const st = parseBiomes(Buffer.concat([Buffer.alloc(512), Buffer.from([0]), id, Buffer.from([0xff])]));
  assert.equal(st.length, 2);
  assert.deepEqual(st[1].ids, [21]);
});

test('colours: known blocks, aliases, invisible and unknown blocks', () => {
  assert.equal(blockColor('minecraft:air'), 0);
  assert.notEqual(blockColor('minecraft:grass_block') & 0xff, 0);
  assert.equal(blockColor('minecraft:grass_block'), blockColor('minecraft:grass'));
  assert.equal(blockColor('someaddon:thing'), 0x808080ff);
});

test('PNG: encode and decode round-trip', () => {
  const px = new Uint8Array(4 * 4 * 4).map((_, i) => (i * 37) & 0xff);
  const back = decodePng(encodePng(4, 4, px));
  assert.equal(back.width, 4);
  assert.deepEqual([...back.rgba], [...px]);
});

test('render: draws the top block, water over the bottom, and records height and biome', () => {
  const dir = tmp();
  world(dir);
  const db = LevelDb.open(dir);
  const t = renderTile(db, 0, 0, 0);
  db.close();
  assert.equal(t.chunks, 1);
  const at = (x: number, z: number) => [...t.color.subarray((z * TILE + x) * 4, (z * TILE + x) * 4 + 4)];
  const data = (x: number, z: number) => [...t.data.subarray((z * TILE + x) * 4, (z * TILE + x) * 4 + 4)];
  const grass = at(8, 8);
  assert.equal(grass[3], 255);
  assert.ok(grass[1] > grass[0] && grass[1] > grass[2], `grass should be green, got ${grass}`);
  const water = at(1, 8);
  assert.ok(water[2] > water[0], `water should be blue, got ${water}`);
  assert.deepEqual(data(8, 8), [1, 0, 128, 255]); // plains, y 64 (+64 = 128)
  assert.equal(at(100, 100)[3], 0); // outside the chunk: transparent
});

test('render job: writes tiles and zoom levels, then skips tiles that did not change', () => {
  const src = tmp();
  const out = tmp();
  world(src);
  const first = runJob({ source: { kind: 'bedrock', dbDir: src }, outDir: out, dims: [0, 1], previous: null });
  assert.deepEqual(first.dims[0].tiles, ['0,0']);
  assert.equal(first.changedTiles, 1);
  assert.ok(fs.existsSync(path.join(out, '0', '0', '0_0.png')));
  assert.ok(fs.existsSync(path.join(out, '0', '0', '0_0.data.png')));
  assert.equal(first.dims[1], undefined);
  const again = runJob({ source: { kind: 'bedrock', dbDir: src }, outDir: out, dims: [0], previous: first });
  assert.equal(again.changedTiles, 0);
  // change the world: the tile is redrawn
  fs.rmSync(path.join(src, '000005.ldb'));
  world(src, { grass: 'minecraft:sand' });
  const changed = runJob({ source: { kind: 'bedrock', dbDir: src }, outDir: out, dims: [0], previous: again });
  assert.equal(changed.changedTiles, 1);
});

test('world lock: snapshots of one server run one at a time', async () => {
  const order: string[] = [];
  const slow = (name: string, ms: number) => withWorldLock('srv', async () => {
    order.push(`${name}+`);
    await new Promise((r) => setTimeout(r, ms));
    order.push(`${name}-`);
  });
  await Promise.all([slow('a', 30), slow('b', 1), withWorldLock('other', async () => void order.push('o'))]);
  assert.deepEqual(order.filter((o) => o !== 'o'), ['a+', 'a-', 'b+', 'b-']);
  assert.ok(order.indexOf('o') < order.indexOf('a-'));
});

test('places: villages and portals from records, structures from their blocks', () => {
  const int = (name: string, v: number) => {
    const b = Buffer.alloc(4);
    b.writeInt32LE(v);
    return Buffer.concat([Buffer.from([3]), nbtString(name), b]);
  };
  const village = Buffer.concat([Buffer.from([10]), nbtString(''), int('X0', -40), int('X1', 0), int('Z0', 100), int('Z1', 140), Buffer.from([0])]);
  const portal = Buffer.concat([int('DimId', 1), int('TpX', 12), int('TpY', 70), int('TpZ', -8), Buffer.from([0])]);
  const portals = Buffer.concat([
    Buffer.from([10]), nbtString(''),
    Buffer.from([10]), nbtString('data'),
    Buffer.from([9]), nbtString('PortalRecords'), Buffer.from([10, 1, 0, 0, 0]), portal,
    Buffer.from([0, 0]),
  ]);
  const dir = tmp();
  const vk = Buffer.from('VILLAGE_Overworld_0a1b2c3d-0000-4000-8000-000000000001_INFO');
  // a bastion: gilded blackstone in two neighbouring nether chunks
  const gilded = subChunk(3, ['minecraft:air', 'minecraft:gilded_blackstone'], (x, y) => (y === 0 && x < 2 ? 1 : 0));
  fs.writeFileSync(
    path.join(dir, '000001.ldb'),
    table(sortEntries([
      [ikey(vk, 1), village],
      [ikey(Buffer.from('portals'), 2), portals],
      [ikey(chunkKey(4, 4, 1, TAG_SUBCHUNK, 3), 3), gilded],
      [ikey(chunkKey(5, 4, 1, TAG_SUBCHUNK, 3), 4), gilded],
    ])),
  );
  const out = tmp();
  const m = runJob({ source: { kind: 'bedrock', dbDir: dir }, outDir: out, dims: [0, 1], previous: null });
  const find = (kind: string) => m.markers.find((x) => x.kind === kind);
  assert.deepEqual(find('village'), { dim: 0, kind: 'village', label: 'Village', x: -20, z: 120, exact: true });
  assert.deepEqual(find('portal'), { dim: 1, kind: 'portal', label: 'Nether portal', x: 12, z: -8, exact: true });
  const bastion = find('bastion');
  assert.equal(bastion?.dim, 1);
  assert.equal(bastion?.exact, false);
  assert.ok(bastion!.x > 64 && bastion!.x < 96, `bastion at ${bastion!.x}`);
  // a second run reuses the saved block counts for unchanged tiles and finds the same places
  const again = runJob({ source: { kind: 'bedrock', dbDir: dir }, outDir: out, dims: [0, 1], previous: m });
  assert.equal(again.changedTiles, 0);
  assert.deepEqual(again.markers, m.markers);
});
