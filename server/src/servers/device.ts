/**
 * What Bedrock tells the Blockhost Bridge about a player's device (Player.clientSystemInfo, graphicsMode, inputInfo).
 * Bedrock does not expose the device model or its hardware: only the kind of platform, a memory tier, the furthest
 * render distance the device allows, the graphics mode and how the player is giving input. Java servers get none of
 * this: the vanilla server logs nothing about the client.
 */
export type Platform = 'Desktop' | 'Mobile' | 'Console';
export type InputMode = 'KeyboardAndMouse' | 'Touch' | 'Gamepad' | 'GamepadAndMouse' | 'MotionController';
export type GraphicsMode = 'Simple' | 'Fancy' | 'Deferred' | 'RayTraced';

export interface PlayerDevice {
  platform?: Platform;
  /** 0 (SuperLow) to 4 (SuperHigh): Bedrock's rough measure of how much memory the device has. */
  memoryTier?: number;
  /** The furthest render distance the device allows, in chunks. */
  maxRenderDistance?: number;
  graphicsMode?: GraphicsMode;
  inputMode?: InputMode;
  touchOnlyAffectsHotbar?: boolean;
  /** When the bridge last reported this. */
  at: string;
}

const PLATFORMS = new Set<string>(['Desktop', 'Mobile', 'Console']);
const INPUTS = new Set<string>(['KeyboardAndMouse', 'Touch', 'Gamepad', 'GamepadAndMouse', 'MotionController']);
const GRAPHICS = new Set<string>(['Simple', 'Fancy', 'Deferred', 'RayTraced']);
export const MEMORY_TIERS = ['Super low', 'Low', 'Mid', 'High', 'Super high'];

/** Keeps only the known fields with sane values; null when nothing usable was reported. */
export function cleanDevice(raw: unknown, now = new Date().toISOString()): PlayerDevice | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const d: PlayerDevice = { at: now };
  if (typeof r.platform === 'string' && PLATFORMS.has(r.platform)) d.platform = r.platform as Platform;
  const tier = Number(r.memoryTier);
  if (r.memoryTier !== undefined && Number.isInteger(tier) && tier >= 0 && tier <= 4) d.memoryTier = tier;
  const rd = Number(r.maxRenderDistance);
  if (r.maxRenderDistance !== undefined && Number.isFinite(rd) && rd > 0 && rd <= 1024) d.maxRenderDistance = Math.round(rd);
  if (typeof r.graphicsMode === 'string' && GRAPHICS.has(r.graphicsMode)) d.graphicsMode = r.graphicsMode as GraphicsMode;
  if (typeof r.inputMode === 'string' && INPUTS.has(r.inputMode)) d.inputMode = r.inputMode as InputMode;
  if (typeof r.touchOnlyAffectsHotbar === 'boolean') d.touchOnlyAffectsHotbar = r.touchOnlyAffectsHotbar;
  return Object.keys(d).length > 1 ? d : null;
}

const INPUT_LABEL: Record<InputMode, string> = { KeyboardAndMouse: 'keyboard and mouse', Touch: 'touch', Gamepad: 'controller', GamepadAndMouse: 'controller and mouse', MotionController: 'VR motion controller' };

/** One line for people and AI tools, e.g. "Mobile, touch, memory tier Low, render distance up to 12 chunks". */
export function describeDevice(d: PlayerDevice): string {
  const parts: string[] = [];
  if (d.platform) parts.push(d.platform);
  if (d.inputMode) parts.push(INPUT_LABEL[d.inputMode]);
  if (d.memoryTier !== undefined) parts.push(`memory tier ${MEMORY_TIERS[d.memoryTier]}`);
  if (d.maxRenderDistance) parts.push(`render distance up to ${d.maxRenderDistance} chunks`);
  if (d.graphicsMode) parts.push(`${d.graphicsMode} graphics`);
  return parts.join(', ') || 'unknown';
}
