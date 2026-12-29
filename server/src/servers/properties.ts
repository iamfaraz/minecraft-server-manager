import path from 'node:path';
import { PropertiesFile } from '../util.js';
import type { ServerInstance } from './instance.js';

/** Keys Blockhost manages itself (ports, the world folder, the Bedrock transport): never changed through the editor. */
export const LOCKED_PROPERTIES = new Set(['server-port', 'server-portv6', 'level-name', 'transport']);

export interface PropertiesChange {
  properties: Record<string, string>;
  changed: { key: string; from: string | null; to: string }[];
  skipped: { key: string; reason: string }[];
}

/** Apply changes to server.properties, skipping managed keys, odd key names and values with line breaks. */
export async function updateProperties(inst: ServerInstance, changes: Record<string, unknown>): Promise<PropertiesChange> {
  const pf = await PropertiesFile.load(path.join(inst.root, 'server.properties'));
  const before = pf.entries();
  const changed: PropertiesChange['changed'] = [];
  const skipped: PropertiesChange['skipped'] = [];
  for (const [k, raw] of Object.entries(changes || {})) {
    const v = String(raw);
    if (!/^[a-zA-Z0-9_.-]+$/.test(k)) skipped.push({ key: k, reason: 'not a valid property name' });
    else if (LOCKED_PROPERTIES.has(k)) skipped.push({ key: k, reason: 'managed by Blockhost (change it in Settings or Ports)' });
    else if (/[\r\n]/.test(v)) skipped.push({ key: k, reason: 'values cannot contain line breaks' });
    else {
      if (before[k] !== v) changed.push({ key: k, from: before[k] ?? null, to: v });
      pf.set(k, v);
    }
  }
  await pf.save();
  if (inst.isActive && changed.length) inst.pushLog('[Blockhost] server.properties updated; restart to apply.');
  return { properties: pf.entries(), changed, skipped };
}
