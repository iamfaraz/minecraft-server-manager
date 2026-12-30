/**
 * Consistent copies of a running Bedrock world. Bedrock keeps its LevelDB open, so the server is asked to hold
 * writes (`save hold`), reports which files and how many bytes are consistent (`save query`), and resumes after
 * the copy (`save resume`). Backups and the map renderer both use this, one at a time per server.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { ServerInstance } from './servers/instance.js';
import { exists, sleep } from './util.js';

export interface FrozenFile {
  path: string;
  length: number;
}

const locks = new Map<string, Promise<unknown>>();

/** Run fn with no other world snapshot of the same server in progress. */
export function withWorldLock<T>(serverId: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(serverId) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  const tail = run.catch(() => {});
  locks.set(serverId, tail);
  void tail.then(() => {
    if (locks.get(serverId) === tail) locks.delete(serverId);
  });
  return run;
}

/** Send `save hold` and poll `save query` until the server lists its frozen files. Null if it never did. */
export async function holdBedrockSave(inst: ServerInstance): Promise<FrozenFile[] | null> {
  inst.send('save hold');
  for (let i = 0; i < 40; i++) {
    await sleep(500);
    const p = inst.waitFor((ev) => ev?.kind === 'bedrock-save-files', 1500);
    inst.send('save query');
    try {
      const { ev } = await p;
      if (ev?.kind === 'bedrock-save-files') return ev.files;
    } catch {
      /* not ready yet: retry */
    }
  }
  return null;
}

export function resumeBedrockSave(inst: ServerInstance): void {
  if (inst.state !== 'running') return;
  try {
    inst.send('save resume');
  } catch {
    /* server went away */
  }
}

/** Copy frozen files (paths relative to worlds/) into dest, truncated to the consistent length. */
export async function copyFrozenFiles(inst: ServerInstance, files: FrozenFile[], dest: string, filter: (rel: string) => boolean = () => true): Promise<number> {
  let copied = 0;
  for (const f of files) {
    const rel = f.path.replace(/\\/g, '/');
    if (!filter(rel)) continue;
    const src = (await exists(path.join(inst.root, 'worlds', rel))) ? path.join(inst.root, 'worlds', rel) : path.join(inst.root, rel);
    const dst = path.join(dest, rel);
    await fsp.mkdir(path.dirname(dst), { recursive: true });
    try {
      await fsp.copyFile(src, dst);
      await fsp.truncate(dst, f.length);
      copied++;
    } catch {
      /* file vanished between query and copy */
    }
  }
  return copied;
}
