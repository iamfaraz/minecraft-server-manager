// The wire format between the script (behavior pack) and the HUD (resource pack).
//
// The script sends one hidden title per change: PREFIX followed by one fixed-width field pair per slot. The HUD
// cuts the fields back out by byte position, so every width here is in BYTES and both sides must agree (build.mjs
// generates the HUD from these same constants).

/** Marks a title as HUD data. Bump the number whenever the format changes, so old and new packs never mix. */
export const PREFIX = 'bhud3:';

/** Texture path below `textures/`, right-padded with PAD. */
export const ICON_W = 48;
export const PAD = '~';

/** Colour code (the section sign is 2 bytes, its letter 1) plus TEXT_CHARS characters of text. */
export const TEXT_CHARS = 5;
export const TEXT_W = 3 + TEXT_CHARS;

export const SLOT_W = ICON_W + TEXT_W;

/** Shown for a slot with nothing in it: a transparent texture shipped in the resource pack. */
export const EMPTY_ICON = 'bhud/empty';

/**
 * Slots in wire order. `side` and `row` place them around the hotbar (row 0 is the top one, row 3 sits level with
 * the hotbar), matching the reference layout: weapon and upper armour on the left, off hand and lower armour on the
 * right. A slot with `icon` always shows that texture and ignores its icon field.
 */
export const SLOTS = [
  { key: 'mainhand', side: 'left', row: 0 },
  { key: 'head', side: 'left', row: 1 },
  { key: 'chest', side: 'left', row: 2 },
  { key: 'arrows', side: 'left', row: 3 },
  { key: 'offhand', side: 'right', row: 0 },
  { key: 'legs', side: 'right', row: 1 },
  { key: 'feet', side: 'right', row: 2 },
  { key: 'free', side: 'right', row: 3, icon: 'items/bundle' },
];

/**
 * Items the game draws as 3D models, so there is no flat icon file for them. Their HUD icon is cut out of the
 * model's own texture in the player's game: `uv` and `uv_size` pick the face, in texture pixels, from the model's
 * box UVs (Mojang's geometry files). `size` keeps the face's proportions inside the 16x16 icon box.
 * The script sends `cropIcon(id)` for these; the resource pack ships a transparent file under that name, and the
 * HUD lays the cut-out face over it.
 */
export const CROPS = {
  shield: { texture: 'entity/shield', uv: [1, 1], uv_size: [12, 22], size: [9, 16] },
  skeleton_skull: { texture: 'entity/skulls/skeleton', uv: [8, 8], uv_size: [8, 8] },
  wither_skeleton_skull: { texture: 'entity/skulls/wither_skeleton', uv: [8, 8], uv_size: [8, 8] },
  zombie_head: { texture: 'entity/skulls/zombie', uv: [8, 8], uv_size: [8, 8] },
  creeper_head: { texture: 'entity/skulls/creeper', uv: [8, 8], uv_size: [8, 8] },
  player_head: { texture: 'entity/steve', uv: [8, 8], uv_size: [8, 8] },
  piglin_head: { texture: 'entity/piglin/piglin', uv: [8, 8], uv_size: [10, 8], size: [16, 13] },
  dragon_head: { texture: 'entity/dragon/dragon', uv: [128, 46], uv_size: [16, 16] },
  // The plain (white) banner: the item does not tell the script its colours or patterns.
  banner: { texture: 'entity/banner/banner_base', uv: [1, 1], uv_size: [20, 40], size: [8, 16] },
};

/** Icon field value for a cropped item, e.g. `bhud/crop_shield`. */
export const cropIcon = (id) => `bhud/crop_${id}`;
