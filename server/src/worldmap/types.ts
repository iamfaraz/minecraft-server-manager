import type { MapMarker } from './structures.js';

/** Where a render reads blocks from. Only Bedrock today; a Java (Anvil) source can be added for Vanilla servers. */
export type WorldSource = { kind: 'bedrock'; dbDir: string };

export interface RenderJob {
  source: WorldSource;
  outDir: string;
  /** 0 overworld, 1 nether, 2 end */
  dims: number[];
  previous: MapManifest | null;
}

export interface DimManifest {
  tiles: string[];
  /** per zoom-0 tile: fingerprint of its chunks, to skip unchanged tiles next time */
  hashes: Record<string, string>;
  /** in blocks, tile-aligned */
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  /** most zoomed-out level drawn (0 = one pixel per block, -1 = half, ...) */
  minZoom: number;
  chunks: number;
  /** per zoom-0 tile: signature-block counts per chunk, kept so unchanged tiles needn't be scanned again */
  signatures?: Record<string, Record<string, Record<string, number>>>;
}

export interface MapManifest {
  version: 1;
  renderedAt: string;
  durationMs: number;
  dims: Record<number, DimManifest>;
  unknownBlocks: string[];
  changedTiles: number;
  markers: MapMarker[];
}
