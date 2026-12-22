#!/usr/bin/env node
// Checks the parts of the add-on that can be checked outside the game:
//   1. the script turns player states into the expected slots,
//   2. the generated HUD, fed the script's titles, ends up showing the right icon and number per slot, and
//   3. the HUD keeps to the rules learned on a real device (see the notes at the top of build.mjs).
// The HUD's expressions are evaluated by a small interpreter of the JSON UI operators, under both possible readings
// of string subtraction (remove the first match / remove every match), with `%.Ns` counting bytes as documented.
//   node addons/armor-hud/build.mjs && node addons/armor-hud/test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPayload, describe, durabilityPercent, iconFor } from './src/behavior/scripts/hud.js';
import { CROPS, ICON_W, PREFIX, SLOTS, SLOT_W, cropIcon } from './src/behavior/scripts/layout.js';
import { ICONS, LONGEST_ICON } from './src/behavior/scripts/icons.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const hud = JSON.parse(fs.readFileSync(path.join(here, 'build', 'BlockhostArmorHUD_RP', 'ui', 'hud_screen.json'), 'utf8'));

/* ---- a tiny JSON UI expression interpreter ---- */
function evaluate(source, vars, removeAll) {
  let pos = 0;
  const ws = () => { while (source[pos] === ' ') pos++; };
  const operand = () => {
    ws();
    if (source[pos] === '(') {
      pos++;
      let left = expr();
      ws();
      assert.equal(source[pos], ')', `expected ) at ${pos} in ${source}`);
      pos++;
      return left;
    }
    if (source[pos] === "'") {
      const end = source.indexOf("'", pos + 1);
      const s = source.slice(pos + 1, end);
      pos = end + 1;
      return s;
    }
    if (source.startsWith('not ', pos)) {
      pos += 4;
      return !operand();
    }
    const m = /^#[a-z_]+/.exec(source.slice(pos));
    assert.ok(m, `unexpected token at ${pos} in ${source}`);
    pos += m[0].length;
    assert.ok(m[0] in vars, `unknown binding ${m[0]}`);
    return vars[m[0]];
  };
  const apply = (op, a, b) => {
    if (op === '+') return a + b;
    if (op === '=') return a === b;
    if (op === 'and') return a && b;
    if (op === '-') return removeAll ? a.split(b === '' ? '\u0000' : b).join('') : a.replace(b, '');
    if (op === '*') {
      const n = Number(/^%\.(\d+)s$/.exec(a)[1]);
      return Buffer.from(b, 'utf8').subarray(0, n).toString('utf8');
    }
    throw new Error(`operator ${op}`);
  };
  const expr = () => {
    let left = operand();
    for (;;) {
      ws();
      const m = /^(and|[-+*=])/.exec(source.slice(pos));
      if (!m) return left;
      pos += m[0].length;
      left = apply(m[0], left, operand());
    }
  };
  const result = expr();
  ws();
  assert.equal(pos, source.length, `trailing input in ${source}`);
  return result;
}

/**
 * A stand-in for the HUD, following the pack's bindings: one helper remembers the last HUD title, and every element
 * computes its properties from it. `receive` plays one title; `shown` evaluates what each slot displays.
 */
function createHud(removeAll) {
  const root = hud.bhud_root.controls.map((c) => Object.entries(c)[0]);
  const [, helper] = root.find(([name]) => name === 'bhud_data');
  let preserved = helper.property_bag['#preserved_text'];
  const properties = (control) => {
    // Bindings run in order; a later one may use a property an earlier one set.
    const own = {};
    for (const b of control.bindings ?? []) {
      const vars = b.source_control_name ? { '#preserved_text': preserved } : own;
      if (b.source_control_name) assert.equal(b.source_control_name, 'bhud_data');
      own[b.target_property_name] = evaluate(b.source_property_name, vars, removeAll);
    }
    return own;
  };
  return {
    receive(title) {
      const flicker = evaluate(helper.bindings[2].source_property_name, { '#hud_title_text_string': title, '#preserved_text': preserved }, removeAll);
      if (flicker) preserved = title; // the visibility change copies the title
    },
    shown() {
      const out = {};
      for (const [name, columnDef] of root) {
        if (name === 'bhud_data') continue;
        const visible = properties(columnDef)['#visible'];
        for (const control of columnDef.controls) {
          const [rowName, rowDef] = Object.entries(control)[0];
          const icon = rowDef.controls[0].icon;
          const value = rowDef.controls[1].value;
          // Cut-out faces of 3D-model items: which of them are showing.
          const crops = rowDef.controls.slice(2).map((c) => Object.entries(c)[0]).filter(([, def]) => properties(def)['#visible']).map(([n]) => n.replace(/^.*_crop_/, ''));
          out[rowName.replace('bhud_', '')] = {
            visible,
            texture: icon.bindings ? properties(icon)['#texture'] : icon.texture,
            text: properties(value)['#text'],
            crops,
          };
        }
      }
      return out;
    },
  };
}

/* ---- script logic ---- */
assert.equal(iconFor('minecraft:diamond_sword'), 'items/diamond_sword');
assert.equal(iconFor('minecraft:golden_helmet'), 'items/gold_helmet');
assert.equal(iconFor('minecraft:wooden_pickaxe'), 'items/wood_pickaxe');
assert.equal(iconFor('minecraft:leather_boots'), 'items/leather_boots');
assert.equal(iconFor('minecraft:totem_of_undying'), 'items/totem');
assert.equal(iconFor('minecraft:bow'), 'items/bow_standby');
assert.equal(iconFor('minecraft:elytra'), 'items/elytra');
// 3D-model items: cut out of their model texture by the HUD
assert.equal(iconFor('minecraft:shield'), 'bhud/crop_shield');
assert.equal(iconFor('minecraft:player_head'), 'bhud/crop_player_head');
assert.equal(iconFor('minecraft:dragon_head'), 'bhud/crop_dragon_head');
assert.equal(iconFor('minecraft:banner'), 'bhud/crop_banner');
for (const id of Object.keys(CROPS)) assert.equal(iconFor(`minecraft:${id}`), cropIcon(id));
// blocks added after Mojang's block table was last complete
assert.equal(iconFor('minecraft:polished_calcite'), 'blocks/polished_calcite');
// names that differ between the item id and its texture
assert.equal(iconFor('minecraft:cooked_chicken'), 'items/chicken_cooked');
assert.equal(iconFor('minecraft:chicken'), 'items/chicken_raw');
assert.equal(iconFor('minecraft:cod'), 'items/fish_raw');
assert.equal(iconFor('minecraft:red_dye'), 'items/dye_powder_red');
assert.equal(iconFor('minecraft:allay_spawn_egg'), 'items/spawn_eggs/spawn_egg_allay');
// blocks come from Mojang's block table
assert.equal(iconFor('minecraft:cobblestone'), 'blocks/cobblestone');
assert.equal(iconFor('minecraft:oak_log'), 'blocks/log_oak');
assert.equal(iconFor('minecraft:oak_planks'), 'blocks/planks_oak');
assert.equal(iconFor('minecraft:spruce_planks'), 'blocks/planks_spruce');
assert.equal(iconFor('minecraft:crafting_table'), 'blocks/crafting_table_front');
// not a vanilla item: the generic icon
assert.equal(iconFor('someaddon:laser'), 'ui/missing_item');
// every path fits its field and uses only characters the wire format allows
assert.ok(LONGEST_ICON <= ICON_W, `longest icon path (${LONGEST_ICON}) must fit the ${ICON_W}-byte field`);
for (const [id, icon] of Object.entries(ICONS)) assert.ok(/^[A-Za-z0-9_/]+$/.test(icon) && icon.length <= ICON_W, `${id}: ${icon}`);
assert.ok(Object.keys(ICONS).length > 1500);
assert.equal(durabilityPercent(0, 1561), 100);
assert.equal(durabilityPercent(1, 1561), 99);
assert.equal(durabilityPercent(1560, 1561), 1);
assert.equal(durabilityPercent(1561, 1561), 0);

const tool = (id, damage, maxDurability) => ({ id, amount: 1, maxAmount: 1, damage, maxDurability });
const stack = (id, amount, maxAmount = 64) => ({ id, amount, maxAmount });
const reference = {
  // The player in examples/armor.png
  mainhand: tool('minecraft:diamond_sword', 0, 1561),
  head: tool('minecraft:iron_helmet', 101, 165),
  chest: tool('minecraft:iron_chestplate', 0, 240),
  legs: tool('minecraft:diamond_leggings', 104, 495),
  feet: tool('minecraft:leather_boots', 65, 65),
  offhand: stack('minecraft:totem_of_undying', 1, 1),
  counts: new Map([['minecraft:diamond_sword', 1], ['minecraft:bow', 1], ['minecraft:arrow', 144], ['minecraft:totem_of_undying', 5], ['minecraft:golden_apple', 8], ['minecraft:cobblestone', 64]]),
  freeSlots: 6,
};
const naked = { mainhand: null, offhand: null, head: null, chest: null, legs: null, feet: null, counts: new Map(), freeSlots: 36 };
const builder = { ...naked, mainhand: stack('minecraft:cobblestone', 64), counts: new Map([['minecraft:cobblestone', 2304]]), freeSlots: 0 };
const collector = {
  ...naked,
  mainhand: stack('minecraft:dragon_head', 1),
  offhand: tool('minecraft:shield', 84, 336),
  head: stack('minecraft:zombie_head', 1),
  counts: new Map([['minecraft:dragon_head', 1], ['minecraft:zombie_head', 3], ['minecraft:shield', 1]]),
  freeSlots: 30,
};

const entries = describe(reference);
assert.deepEqual(entries.mainhand, { icon: 'items/diamond_sword', text: '100%', color: 'a' });
assert.deepEqual(entries.head, { icon: 'items/iron_helmet', text: '39%', color: 'e' });
assert.deepEqual(entries.legs, { icon: 'items/diamond_leggings', text: '79%', color: 'b' });
assert.deepEqual(entries.feet, { icon: 'items/leather_boots', text: '0%', color: 'c' });
assert.deepEqual(entries.offhand, { icon: 'items/totem', text: '5', color: 'f' });
assert.deepEqual(describe(builder).mainhand, { icon: 'blocks/cobblestone', text: '2304', color: 'f' });
assert.deepEqual(entries.arrows, { icon: 'items/arrow', text: '144', color: 'f' });
assert.equal(describe(naked).arrows, null);
assert.deepEqual(describe(collector).offhand, { icon: 'bhud/crop_shield', text: '75%', color: 'b' });
assert.deepEqual(describe(collector).head, { icon: 'bhud/crop_zombie_head', text: '3', color: 'f' });

/* ---- wire format and HUD ---- */
assert.deepEqual(entries.free, { text: '6', color: 'f' });
const expectedBytes = Buffer.byteLength(PREFIX) + SLOTS.length * SLOT_W;
const states = { reference, collector, naked, builder };
for (const removeAll of [false, true]) {
  // One HUD lives through all three states in turn, like a player changing gear.
  const screen = createHud(removeAll);
  for (const slot of SLOTS) assert.equal(screen.shown()[slot.key].visible, false, 'nothing is drawn before the first title');
  for (const [label, state] of Object.entries(states)) {
    const payload = buildPayload(state);
    assert.equal(Buffer.byteLength(payload, 'utf8'), expectedBytes, `${label}: payload must be fixed-width`);
    assert.ok(/^[\x20-\x7e\u00a7]+$/.test(payload), 'printable ASCII plus the colour sign only');
    screen.receive(payload);
    screen.receive('Welcome to the server!'); // an ordinary title must not disturb anything
    screen.receive('');
    const want = describe(state);
    const shown = screen.shown();
    for (const slot of SLOTS) {
      const entry = want[slot.key];
      assert.equal(shown[slot.key].visible, true);
      assert.equal(shown[slot.key].texture, `textures/${slot.icon ?? entry?.icon ?? 'bhud/empty'}`, `${label}/${slot.key} texture (removeAll=${removeAll})`);
      assert.equal(shown[slot.key].text, `\u00a7${entry ? entry.color : 'f'}${(entry ? entry.text : '').padStart(5)}`, `${label}/${slot.key} text (removeAll=${removeAll})`);
      // Exactly the matching cut-out face shows over a cropped item's (transparent) icon, and none otherwise.
      const crop = Object.keys(CROPS).find((id) => !slot.icon && entry?.icon === cropIcon(id));
      assert.deepEqual(shown[slot.key].crops, crop ? [crop] : [], `${label}/${slot.key} crops (removeAll=${removeAll})`);
    }
  }
}

// HUD titles are hidden from the normal title display; ordinary titles are not.
const titleVisible = hud.hud_title_text.bindings[1].source_property_name;
for (const removeAll of [false, true]) {
  assert.equal(evaluate(titleVisible, { '#hud_title_text_string': buildPayload(reference) }, removeAll), false);
  assert.equal(evaluate(titleVisible, { '#hud_title_text_string': 'Welcome!' }, removeAll), true);
}

/* ---- rules learned on a real device ---- */
const names = new Map(); // control name -> how many controls carry it
const sources = [];
(function walk(node) {
  if (Array.isArray(node)) return node.forEach(walk);
  if (!node || typeof node !== 'object') return;
  for (const b of node.bindings ?? []) {
    if (b.source_control_name) sources.push(b);
    // A texture path built straight from another control's data stays on the missing-texture pattern.
    if (b.target_property_name === '#texture') assert.equal(b.source_control_name, undefined, '#texture must be computed from the image\'s own property');
  }
  for (const control of node.controls ?? []) {
    const name = Object.keys(control)[0].split('@')[0];
    names.set(name, (names.get(name) ?? 0) + 1);
    walk(control[Object.keys(control)[0]]);
  }
  for (const [key, value] of Object.entries(node)) if (key !== 'controls' && key !== 'bindings') walk(value);
})(hud);
assert.ok(sources.length > 0);
// `source_control_name` resolves to the first control with that name anywhere on the HUD, so it must be unambiguous.
for (const b of sources) assert.equal(names.get(b.source_control_name), 1, `control name "${b.source_control_name}" must be unique`);

/* ---- cut-out icons for 3D-model items ---- */
const rp = path.join(here, 'build', 'BlockhostArmorHUD_RP');
for (const [id, crop] of Object.entries(CROPS)) {
  // A transparent file under the cropped icon's name, so the image beneath the face is never the missing pattern.
  assert.ok(fs.existsSync(path.join(rp, 'textures', `${cropIcon(id)}.png`)), `placeholder for ${id}`);
  const [w, h] = crop.size ?? [16, 16];
  assert.ok(w <= 16 && h <= 16, `${id} fits the icon box`);
  // Same proportions as the face it shows, within a pixel.
  assert.ok(Math.abs(w / h - crop.uv_size[0] / crop.uv_size[1]) * Math.max(w, h) <= 1, `${id} keeps its proportions`);
}
const cropControls = [];
(function find(node) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) return node.forEach(find);
  for (const [key, value] of Object.entries(node)) {
    if (/_crop_/.test(key)) cropControls.push([key, value]);
    find(value);
  }
})(hud);
assert.equal(cropControls.length, Object.keys(CROPS).length * SLOTS.filter((s) => !s.icon).length);
for (const [key, def] of cropControls) {
  const crop = CROPS[key.replace(/^.*_crop_/, '')];
  assert.equal(def.texture, `textures/${crop.texture}`);
  assert.deepEqual([def.uv, def.uv_size], [crop.uv, crop.uv_size]);
}

console.log(`ok: ${SLOTS.length} slots, ${expectedBytes}-byte payload, HUD simulation and device rules verified`);
