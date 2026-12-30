import { BLOCK_COLORS } from './block-colors.js';

/** World block names that blocks.json files under an older name. */
const ALIASES: Record<string, string> = {
  grass_block: 'grass',
  iron_chain: 'chain',
  straw_bed: 'bed',
};

/** Never drawn: the map looks through them. */
const INVISIBLE = new Set(['air', 'cave_air', 'void_air', 'structure_void', 'barrier', 'light_block', 'piston_arm_collision', 'sticky_piston_arm_collision', 'moving_block', 'border_block']);

export const UNKNOWN_COLOR = 0x808080ff;
export const WATER_NAMES = new Set(['water', 'flowing_water']);

const cache = new Map<string, number>();
const unknown = new Set<string>();

/** 0xRRGGBBAA for a block name (with or without the minecraft: prefix); alpha 0 = invisible. */
export function blockColor(fullName: string): number {
  let c = cache.get(fullName);
  if (c !== undefined) return c;
  const name = fullName.startsWith('minecraft:') ? fullName.slice(10) : fullName;
  if (INVISIBLE.has(name) || name.startsWith('light_block')) c = 0;
  else c = BLOCK_COLORS[name] ?? BLOCK_COLORS[ALIASES[name] ?? ''];
  if (c === undefined) {
    // add-on blocks and blocks newer than the table: neutral grey, and remember them for the status page
    c = UNKNOWN_COLOR;
    if (unknown.size < 200) unknown.add(fullName);
  }
  cache.set(fullName, c);
  return c;
}

export function unknownBlocks(): string[] {
  return [...unknown].sort();
}
