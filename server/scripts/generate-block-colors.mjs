#!/usr/bin/env node
/**
 * Build server/src/worldmap/block-colors.ts: one average top-face colour per Bedrock block, for the map renderer.
 * Reads blocks.json and terrain_texture.json from Mojang/bedrock-samples and averages each texture (PNG or TGA).
 * Carried textures (the pre-tinted ones the game shows in the inventory) are preferred, so grass and leaves come
 * out green. Run: node server/scripts/generate-block-colors.mjs   (caches downloads in server/scripts/.cache)
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CACHE = path.join(HERE, '.cache');
const OUT = path.join(HERE, '../src/worldmap/block-colors.ts');
const SAMPLES = 'https://raw.githubusercontent.com/Mojang/bedrock-samples/main/resource_pack';

fs.mkdirSync(CACHE, { recursive: true });

async function fetchCached(rel) {
  const file = path.join(CACHE, rel.replace(/[\\/]/g, '_'));
  if (fs.existsSync(file)) return fs.readFileSync(file);
  const res = await fetch(`${SAMPLES}/${rel}`);
  if (res.status === 404) {
    fs.writeFileSync(file, '');
    return Buffer.alloc(0);
  }
  if (!res.ok) throw new Error(`${rel}: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(file, buf);
  return buf;
}

const json = (buf) => JSON.parse(buf.toString('utf8').replace(/^\s*\/\/.*$/gm, ''));

// ---- image decoders: return { width, height, rgba } ----

function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let pos = 8;
  let w = 0, h = 0, depth = 0, ctype = 0, interlace = 0;
  let plte = null, trns = null;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    pos += 12 + len;
    if (type === 'IHDR') {
      w = data.readUInt32BE(0); h = data.readUInt32BE(4); depth = data[8]; ctype = data[9]; interlace = data[12];
    } else if (type === 'PLTE') plte = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
  }
  if (interlace) throw new Error('interlaced PNG');
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ctype];
  const bpp = Math.max(1, (channels * depth) >> 3);
  const stride = Math.ceil((w * channels * depth) / 8);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const px = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[y * stride + x - bpp] : 0;
      const b = y > 0 ? px[(y - 1) * stride + x] : 0;
      const c = x >= bpp && y > 0 ? px[(y - 1) * stride + x - bpp] : 0;
      let v = line[x];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      px[y * stride + x] = v & 0xff;
    }
  }
  const rgba = Buffer.alloc(w * h * 4);
  const sample = (y, i) => {
    // i-th sample of the row, at any bit depth (16-bit samples use the high byte)
    if (depth === 8) return px[y * stride + i];
    if (depth === 16) return px[y * stride + i * 2];
    const bit = i * depth;
    return (px[y * stride + (bit >> 3)] >> (8 - depth - (bit & 7))) & ((1 << depth) - 1);
  };
  const scale = depth < 8 ? 255 / ((1 << depth) - 1) : 1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      if (ctype === 3) {
        const i = sample(y, x);
        rgba[o] = plte[i * 3]; rgba[o + 1] = plte[i * 3 + 1]; rgba[o + 2] = plte[i * 3 + 2];
        rgba[o + 3] = trns && i < trns.length ? trns[i] : 255;
      } else if (ctype === 0 || ctype === 4) {
        const g = Math.round(sample(y, x * channels) * scale);
        rgba[o] = rgba[o + 1] = rgba[o + 2] = g;
        rgba[o + 3] = ctype === 4 ? sample(y, x * 2 + 1) : 255;
      } else {
        rgba[o] = sample(y, x * channels); rgba[o + 1] = sample(y, x * channels + 1); rgba[o + 2] = sample(y, x * channels + 2);
        rgba[o + 3] = ctype === 6 ? sample(y, x * 4 + 3) : 255;
      }
    }
  }
  return { width: w, height: h, rgba };
}

function decodeTga(buf) {
  const idLen = buf[0], cmapType = buf[1], type = buf[2];
  const w = buf.readUInt16LE(12), h = buf.readUInt16LE(14), bits = buf[16], desc = buf[17];
  if (cmapType || (type !== 2 && type !== 10)) throw new Error(`unsupported TGA type ${type}`);
  const bpp = bits >> 3;
  let pos = 18 + idLen;
  const rgba = Buffer.alloc(w * h * 4);
  const put = (i, p) => {
    rgba[i * 4] = buf[p + 2]; rgba[i * 4 + 1] = buf[p + 1]; rgba[i * 4 + 2] = buf[p];
    rgba[i * 4 + 3] = bpp === 4 ? buf[p + 3] : 255;
  };
  let i = 0;
  while (i < w * h) {
    if (type === 2) { put(i++, pos); pos += bpp; continue; }
    const hdr = buf[pos++];
    const n = (hdr & 0x7f) + 1;
    if (hdr & 0x80) { for (let k = 0; k < n; k++) put(i++, pos); pos += bpp; }
    else for (let k = 0; k < n; k++) { put(i++, pos); pos += bpp; }
  }
  if (!(desc & 0x20)) {
    // bottom-up: flip (only matters for frames, but keep it right)
    const row = w * 4, tmp = Buffer.alloc(row);
    for (let y = 0; y < h >> 1; y++) {
      const a = y * row, b = (h - 1 - y) * row;
      rgba.copy(tmp, 0, a, a + row); rgba.copy(rgba, a, b, b + row); tmp.copy(rgba, b);
    }
  }
  return { width: w, height: h, rgba };
}

/** Average colour of the first frame (animated textures stack frames vertically), weighted by alpha. */
function average(img) {
  const size = Math.min(img.width, img.height);
  let r = 0, g = 0, b = 0, a = 0, n = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < img.width; x++) {
      const o = (y * img.width + x) * 4;
      const al = img.rgba[o + 3];
      n++;
      if (al < 16) continue;
      r += img.rgba[o] * al; g += img.rgba[o + 1] * al; b += img.rgba[o + 2] * al; a += al;
    }
  }
  if (!a) return null;
  return { r: Math.round(r / a), g: Math.round(g / a), b: Math.round(b / a), cover: a / 255 / n };
}

async function textureColor(texPath) {
  for (const ext of ['.png', '.tga']) {
    const buf = await fetchCached(texPath + ext);
    if (!buf.length) continue;
    try {
      return average(ext === '.png' ? decodePng(buf) : decodeTga(buf));
    } catch (e) {
      console.warn(`skip ${texPath}${ext}: ${e.message}`);
    }
  }
  return null;
}

function firstPath(entry) {
  if (!entry) return null;
  let t = entry.textures;
  if (Array.isArray(t)) t = t[0];
  if (t && typeof t === 'object') t = t.path;
  return typeof t === 'string' ? t : null;
}

// Grey textures the game tints by biome: give them a typical temperate tint.
const TINTS = {
  water: [63, 118, 228],
  flowing_water: [63, 118, 228],
  short_grass: [121, 192, 90],
  tall_grass: [121, 192, 90],
  fern: [121, 192, 90],
  large_fern: [121, 192, 90],
  vine: [72, 181, 24],
  lily_pad: [32, 128, 48],
  sugar_cane: [140, 200, 100],
  mangrove_leaves: [141, 177, 39],
};

const blocks = json(await fetchCached('blocks.json'));
const terrain = json(await fetchCached('textures/terrain_texture.json')).texture_data;

const out = {};
const names = Object.keys(blocks).filter((n) => n !== 'format_version' && typeof blocks[n] === 'object').sort();
let done = 0;
for (const name of names) {
  const def = blocks[name];
  const pick = (t) => (t == null ? null : typeof t === 'string' ? t : t.up ?? t.side ?? t.down ?? null);
  const candidates = [pick(def.carried_textures), pick(def.textures)].filter(Boolean);
  let color = null;
  for (const tex of candidates) {
    const p = firstPath(terrain[tex]);
    if (p) color = await textureColor(p);
    if (color) break;
  }
  if (!color) continue;
  let { r, g, b } = color;
  const tint = TINTS[name];
  if (tint) {
    const lum = (r + g + b) / 3 / 255;
    [r, g, b] = tint.map((c) => Math.min(255, Math.round(c * Math.max(0.6, lum * 1.3))));
  }
  // alpha: how much of the top face the block covers (flowers and torches are mostly see-through)
  const a = Math.max(1, Math.min(255, Math.round(color.cover * 255)));
  out[name] = ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
  if (++done % 200 === 0) console.log(`${done}/${names.length}`);
}

const lines = Object.entries(out).map(([k, v]) => `  ${/^[a-z_][a-z0-9_]*$/.test(k) ? k : JSON.stringify(k)}: 0x${v.toString(16).padStart(8, '0')},`);
fs.writeFileSync(
  OUT,
  `/* Generated by server/scripts/generate-block-colors.mjs from Mojang/bedrock-samples. Do not edit. */
/** Average top-face colour per block, as 0xRRGGBBAA; alpha is how much of the face the texture covers. */
export const BLOCK_COLORS: Record<string, number> = {
${lines.join('\n')}
};
`,
);
console.log(`wrote ${Object.keys(out).length} colours to ${path.relative(process.cwd(), OUT)}`);
