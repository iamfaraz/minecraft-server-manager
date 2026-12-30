/**
 * Advice on server.properties values that commonly cause lag or risk, shown next to the value in Settings.
 * Each rule says what is wrong in the reader's terms and, where there is one, a value to switch to.
 */
import type { Edition } from './types';

export type HintKind = 'performance' | 'security';

export interface SettingHint {
  kind: HintKind;
  message: string;
  /** A value that fixes it, offered as a one-click change. */
  recommended?: string;
}

type Rule = (value: string, all: Record<string, string>) => SettingHint | null;

const num = (v: string) => (v.trim() === '' ? NaN : Number(v));

const BEDROCK: Record<string, Rule> = {
  'view-distance': (v) => {
    const n = num(v);
    if (n > 24) return { kind: 'performance', message: `${n} chunks is a lot of terrain to load and send to every player; joins, flying and teleports cause CPU spikes. 12–16 is typical.`, recommended: '16' };
    if (n < 5) return { kind: 'performance', message: 'Bedrock needs at least 5.', recommended: '10' };
    return null;
  },
  'tick-distance': (v) => {
    const n = num(v);
    if (n > 6) return { kind: 'performance', message: `Every step up ticks many more chunks around each player (mobs, crops, redstone). ${n} is heavy; 4 is the default.`, recommended: '4' };
    return null;
  },
  'compression-threshold': (v) => {
    const n = num(v);
    if (n >= 0 && n < 64) return { kind: 'performance', message: 'Compresses even tiny packets, which costs CPU for almost no bandwidth saved.', recommended: '256' };
    return null;
  },
  'online-mode': (v, all) => {
    if (v !== 'false') return null;
    return { kind: 'security', message: `Players are not checked against Xbox accounts, so anyone can join under any name${all['allow-list'] === 'true' ? ', including names on the allowlist' : ''}.`, recommended: 'true' };
  },
};

const JAVA: Record<string, Rule> = {
  'view-distance': (v) => {
    const n = num(v);
    if (n > 16) return { kind: 'performance', message: `${n} chunks makes the server load and send far more terrain per player. 10–12 is typical; players can still see further with client mods.`, recommended: '10' };
    return null;
  },
  'simulation-distance': (v) => {
    const n = num(v);
    if (n > 12) return { kind: 'performance', message: `Entities, crops and redstone are ticked ${n} chunks around each player. 8–10 keeps the tick rate up.`, recommended: '10' };
    return null;
  },
  'network-compression-threshold': (v) => {
    const n = num(v);
    if (n >= 0 && n < 64) return { kind: 'performance', message: 'Compresses even tiny packets, which costs CPU for almost no bandwidth saved.', recommended: '256' };
    return null;
  },
  'entity-broadcast-range-percentage': (v) => {
    const n = num(v);
    if (n > 150) return { kind: 'performance', message: 'Players are sent entities from much further away, which costs bandwidth and CPU.', recommended: '100' };
    return null;
  },
  'online-mode': (v) => {
    if (v !== 'false') return null;
    return { kind: 'security', message: 'Players are not checked against Mojang accounts, so anyone can join under any name, including an operator\'s. Keep it off only behind a proxy that checks accounts.', recommended: 'true' };
  },
};

export function settingHint(edition: Edition, key: string, value: string, all: Record<string, string>): SettingHint | null {
  const rule = (edition === 'bedrock' ? BEDROCK : JAVA)[key];
  return rule ? rule(value ?? '', all) : null;
}

/** Every key with a hint, for the summary above the table. */
export function settingHints(edition: Edition, all: Record<string, string>): Record<string, SettingHint> {
  const out: Record<string, SettingHint> = {};
  for (const [k, v] of Object.entries(all)) {
    const h = settingHint(edition, k, v, all);
    if (h) out[k] = h;
  }
  return out;
}
