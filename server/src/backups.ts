import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import * as tar from 'tar';
import { bus } from './events.js';
import { serverBackupsDir } from './store.js';
import { exists, readJson, rmrf, slugify, writeJson, HttpError, sleep } from './util.js';
import type { ServerInstance } from './servers/instance.js';
import type { BackupScope, ServerRecord } from './servers/types.js';

export interface BackupMeta {
  id: string;
  label: string;
  scope: BackupScope;
  createdAt: string;
  bytes: number;
  edition: ServerRecord['edition'];
  type: ServerRecord['type'];
  version: string;
  levelName: string;
  auto: boolean;
  hot: boolean;
  consistent: boolean;
  note?: string;
  /** The copy in off-site storage (rclone), if one was made. */
  offsite?: { uploadedAt?: string; error?: string; remote?: string };
}

type BackupHook = (inst: ServerInstance, meta: BackupMeta, file: string) => void;
const hooks: BackupHook[] = [];
/** Run after every new backup (off-site copies use this). */
export function onBackupCreated(fn: BackupHook): void {
  hooks.push(fn);
}

/** Change a backup's stored details. */
export async function updateBackupMeta(id: string, backupId: string, patch: Partial<BackupMeta>): Promise<void> {
  const f = path.join(serverBackupsDir(id), `${backupId}.json`);
  const meta = await readJson<BackupMeta | null>(f, null);
  if (!meta) return;
  await writeJson(f, { ...meta, ...patch });
  bus.publish({ type: 'backup.changed', id });
}

const stamp = (d = new Date()) =>
  d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, '').replace('T', '-');

export function worldDirs(rec: ServerRecord): string[] {
  if (rec.edition === 'bedrock') return [path.join('worlds', rec.levelName)];
  return [rec.levelName, `${rec.levelName}_nether`, `${rec.levelName}_the_end`];
}

export async function listBackups(id: string): Promise<BackupMeta[]> {
  const dir = serverBackupsDir(id);
  let entries: string[] = [];
  try {
    entries = await fsp.readdir(dir);
  } catch {
    return [];
  }
  const out: BackupMeta[] = [];
  for (const e of entries) {
    if (!e.endsWith('.json')) continue;
    const meta = await readJson<BackupMeta | null>(path.join(dir, e), null);
    if (meta && (await exists(path.join(dir, `${meta.id}.tar.gz`)))) out.push(meta);
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export const backupFile = (id: string, backupId: string) => path.join(serverBackupsDir(id), `${backupId}.tar.gz`);

/**
 * Create a backup. When the server is running the world is frozen first:
 *   Java:    save-off -> save-all flush -> wait "Saved the game" -> copy -> save-on
 *   Bedrock: save hold -> poll save query until file list -> copy+truncate -> save resume
 */
export async function createBackup(inst: ServerInstance, opts: { label?: string; scope?: BackupScope; auto?: boolean }): Promise<BackupMeta> {
  const rec = inst.rec;
  const scope = opts.scope || 'world';
  const dir = serverBackupsDir(rec.id);
  await fsp.mkdir(dir, { recursive: true });
  const id = `${stamp()}-${slugify(opts.label || scope)}`;
  const file = path.join(dir, `${id}.tar.gz`);
  const running = inst.state === 'running';
  let consistent = true;
  let note: string | undefined;

  let stagingDir: string | null = null;
  const cleanup = async () => {
    if (stagingDir) await rmrf(stagingDir);
  };

  try {
    let worldSource = inst.root; // directory that contains the world dirs
    if (running && rec.edition === 'java') {
      inst.send('save-off');
      const saved = inst.waitFor((ev) => ev?.kind === 'saved', 90_000);
      inst.send('save-all flush');
      try {
        await saved;
      } catch {
        consistent = false;
        note = 'Server did not confirm the save; backup may be slightly stale';
      }
    } else if (running && rec.edition === 'bedrock') {
      inst.send('save hold');
      let files: { path: string; length: number }[] | null = null;
      for (let i = 0; i < 40 && !files; i++) {
        await sleep(500);
        const p = inst.waitFor((ev) => ev?.kind === 'bedrock-save-files', 1500);
        inst.send('save query');
        try {
          const { ev } = await p;
          if (ev?.kind === 'bedrock-save-files') files = ev.files;
        } catch {
          /* retry */
        }
      }
      if (files) {
        // Copy exactly the bytes the server told us are consistent.
        stagingDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'mcsm-bds-'));
        const worldsStage = path.join(stagingDir, 'worlds');
        for (const f of files) {
          const rel = f.path.replace(/\\/g, '/');
          const src = (await exists(path.join(inst.root, 'worlds', rel))) ? path.join(inst.root, 'worlds', rel) : path.join(inst.root, rel);
          const dst = path.join(worldsStage, rel);
          await fsp.mkdir(path.dirname(dst), { recursive: true });
          try {
            await fsp.copyFile(src, dst);
            await fsp.truncate(dst, f.length);
          } catch {
            /* file vanished between query and copy */
          }
        }
        worldSource = stagingDir;
      } else {
        consistent = false;
        note = 'Bedrock did not report a frozen file list; copied live files';
      }
    }

    // Build the archive
    const entries: { cwd: string; paths: string[] }[] = [];
    const worlds = worldDirs(rec);
    const existingWorlds: string[] = [];
    for (const w of worlds) if (await exists(path.join(worldSource, w))) existingWorlds.push(w);
    if (scope === 'world') {
      if (!existingWorlds.length) throw new HttpError(409, 'No world directory found to back up');
      entries.push({ cwd: worldSource, paths: existingWorlds });
    } else {
      const rootEntries = (await fsp.readdir(inst.root)).filter(
        (e) => !['logs', 'cache', 'crash-reports', '.console_history'].includes(e) && !worlds.includes(e) && !(rec.edition === 'bedrock' && e === 'worlds'),
      );
      entries.push({ cwd: inst.root, paths: rootEntries });
      if (existingWorlds.length) entries.push({ cwd: worldSource, paths: existingWorlds });
    }

    // tar supports a single cwd; stage world + root into one tree when they differ.
    if (entries.length === 1) {
      await tar.c({ gzip: true, file, cwd: entries[0].cwd, portable: true }, entries[0].paths);
    } else {
      const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'mcsm-full-'));
      try {
        for (const e of entries) for (const p of e.paths) await fsp.cp(path.join(e.cwd, p), path.join(tmp, p), { recursive: true, force: true });
        await tar.c({ gzip: true, file, cwd: tmp, portable: true }, await fsp.readdir(tmp));
      } finally {
        await rmrf(tmp);
      }
    }
  } finally {
    if (running && inst.state === 'running') {
      try {
        inst.send(rec.edition === 'java' ? 'save-on' : 'save resume');
      } catch {
        /* server went away */
      }
    }
    await cleanup();
  }

  const st = await fsp.stat(file);
  const meta: BackupMeta = {
    id,
    label: opts.label || (opts.auto ? 'Scheduled' : scope === 'world' ? 'World' : 'Full'),
    scope,
    createdAt: new Date().toISOString(),
    bytes: st.size,
    edition: rec.edition,
    type: rec.type,
    version: rec.version,
    levelName: rec.levelName,
    auto: !!opts.auto,
    hot: running,
    consistent,
    note,
  };
  await writeJson(path.join(dir, `${id}.json`), meta);
  bus.publish({ type: 'backup.changed', id: rec.id });
  for (const h of hooks) {
    try {
      h(inst, meta, file);
    } catch {
      /* a hook must not fail the backup */
    }
  }
  return meta;
}

export async function deleteBackup(id: string, backupId: string): Promise<void> {
  const dir = serverBackupsDir(id);
  await fsp.rm(path.join(dir, `${backupId}.tar.gz`), { force: true });
  await fsp.rm(path.join(dir, `${backupId}.json`), { force: true });
  bus.publish({ type: 'backup.changed', id });
}

/** Extract a backup's world directories into `targetRoot`, renaming the level if needed. */
export async function extractWorld(archive: string, meta: BackupMeta, targetRoot: string, targetLevel: string): Promise<void> {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'mcsm-restore-'));
  try {
    await tar.x({ file: archive, cwd: tmp });
    const srcDirs = worldDirs({ edition: meta.edition, levelName: meta.levelName } as ServerRecord);
    const dstDirs = worldDirs({ edition: meta.edition, levelName: targetLevel } as ServerRecord);
    for (let i = 0; i < srcDirs.length; i++) {
      const src = path.join(tmp, srcDirs[i]);
      if (!(await exists(src))) continue;
      const dst = path.join(targetRoot, dstDirs[i]);
      await rmrf(dst);
      await fsp.mkdir(path.dirname(dst), { recursive: true });
      await fsp.cp(src, dst, { recursive: true });
    }
  } finally {
    await rmrf(tmp);
  }
}

export async function restoreBackup(inst: ServerInstance, backupId: string): Promise<void> {
  if (inst.isActive || inst.state === 'installing') throw new HttpError(409, 'Stop the server before restoring');
  const dir = serverBackupsDir(inst.id);
  const meta = await readJson<BackupMeta | null>(path.join(dir, `${backupId}.json`), null);
  const archive = path.join(dir, `${backupId}.tar.gz`);
  if (!meta || !(await exists(archive))) throw new HttpError(404, 'Backup not found');
  if (meta.scope === 'world') {
    await extractWorld(archive, meta, inst.root, inst.rec.levelName);
  } else {
    await tar.x({ file: archive, cwd: inst.root });
    if (meta.levelName !== inst.rec.levelName) {
      inst.rec.levelName = meta.levelName;
      await inst.save();
    }
  }
  inst.pushLog(`[Blockhost] Restored backup ${meta.label} (${meta.createdAt})`);
}

export interface Retention {
  /** The newest automatic backups to keep. */
  keep: number;
  /** Also keep the newest automatic backup of each of the last N days. */
  keepDaily?: number;
  /** Also keep the newest automatic backup of each of the last N weeks. */
  keepWeekly?: number;
}

const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
function weekKey(d: Date): string {
  const t = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  t.setDate(t.getDate() - ((t.getDay() + 6) % 7)); // back to Monday
  return dayKey(t);
}

/** Which automatic backups to delete (newest first in, ids out). Manual backups are never deleted. */
export function retentionPlan(backups: Pick<BackupMeta, 'id' | 'createdAt' | 'auto'>[], r: Retention): string[] {
  const autos = backups.filter((b) => b.auto).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const keep = new Set(autos.slice(0, Math.max(1, r.keep || 0)).map((b) => b.id));
  const bucket = (n: number | undefined, key: (d: Date) => string) => {
    if (!n || n < 1) return;
    const seen = new Set<string>();
    for (const b of autos) {
      const k = key(new Date(b.createdAt));
      if (seen.has(k)) continue;
      seen.add(k);
      if (seen.size > n) break;
      keep.add(b.id);
    }
  };
  bucket(r.keepDaily, dayKey);
  bucket(r.keepWeekly, weekKey);
  return autos.filter((b) => !keep.has(b.id)).map((b) => b.id);
}

export async function applyRetention(id: string, r: Retention | number): Promise<void> {
  const rules = typeof r === 'number' ? { keep: r } : r;
  if (!rules.keep || rules.keep < 1) return;
  for (const bid of retentionPlan(await listBackups(id), rules)) await deleteBackup(id, bid);
}

/* ------------------------------ single files ------------------------------ */

export interface ArchiveEntry {
  path: string;
  size: number;
  dir: boolean;
}

const listings = new Map<string, ArchiveEntry[]>();

/** Every file and folder in a backup (cached: backups never change). */
export async function listArchive(id: string, backupId: string): Promise<ArchiveEntry[]> {
  const file = backupFile(id, backupId);
  if (!(await exists(file))) throw new HttpError(404, 'Backup not found');
  const cached = listings.get(file);
  if (cached) return cached;
  const out: ArchiveEntry[] = [];
  await tar.t({
    file,
    onReadEntry: (e) => {
      const p = e.path.replace(/^\.\//, '').replace(/\/$/, '');
      if (p) out.push({ path: p, size: e.size ?? 0, dir: e.type === 'Directory' });
    },
  });
  if (listings.size > 20) listings.delete(listings.keys().next().value!);
  listings.set(file, out);
  return out;
}

/** Where a path from a backup goes in the server folder now (the world may have been renamed since). */
export function restoreTarget(p: string, meta: Pick<BackupMeta, 'edition' | 'levelName'>, levelName: string): string {
  const from = worldDirs({ edition: meta.edition, levelName: meta.levelName } as ServerRecord);
  const to = worldDirs({ edition: meta.edition, levelName } as ServerRecord);
  for (let i = 0; i < from.length; i++) if (p === from[i] || p.startsWith(`${from[i]}/`)) return to[i] + p.slice(from[i].length);
  return p;
}

/**
 * Put chosen files or folders from a backup back into the server folder, replacing what is there. World files can
 * only be restored while the server is stopped (it would overwrite them again, or crash).
 */
export async function restoreFiles(inst: ServerInstance, backupId: string, paths: string[]): Promise<string[]> {
  const dir = serverBackupsDir(inst.id);
  const meta = await readJson<BackupMeta | null>(path.join(dir, `${backupId}.json`), null);
  if (!meta) throw new HttpError(404, 'Backup not found');
  const clean = [...new Set(paths.map((p) => String(p).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')))].filter(Boolean);
  if (!clean.length) throw new HttpError(400, 'Choose at least one file');
  if (clean.length > 500) throw new HttpError(400, 'At most 500 paths at once');
  for (const p of clean) if (p.split('/').some((s) => s === '..' || s === '.')) throw new HttpError(400, `Bad path: ${p}`);
  const entries = await listArchive(inst.id, backupId);
  const known = new Set(entries.map((e) => e.path));
  const missing = clean.filter((p) => !known.has(p));
  if (missing.length) throw new HttpError(404, `Not in this backup: ${missing.slice(0, 3).join(', ')}`);
  const worlds = worldDirs(inst.rec);
  const touchesWorld = clean.some((p) => {
    const t = restoreTarget(p, meta, inst.rec.levelName);
    return worlds.some((w) => t === w || t.startsWith(`${w}/`)) || (inst.rec.edition === 'bedrock' && t === 'worlds');
  });
  if (touchesWorld && (inst.isActive || inst.state === 'installing')) throw new HttpError(409, 'Stop the server before restoring world files');

  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'mcsm-files-'));
  try {
    const want = (p: string) => {
      const n = p.replace(/^\.\//, '').replace(/\/$/, '');
      return clean.some((c) => n === c || n.startsWith(`${c}/`));
    };
    await tar.x({ file: backupFile(inst.id, backupId), cwd: tmp, filter: want });
    const restored: string[] = [];
    for (const p of clean) {
      const src = path.join(tmp, p);
      if (!(await exists(src))) continue;
      const rel = restoreTarget(p, meta, inst.rec.levelName);
      const dst = path.resolve(inst.root, rel);
      if (dst !== inst.root && !dst.startsWith(inst.root + path.sep)) throw new HttpError(400, `Bad path: ${p}`);
      const st = await fsp.stat(src);
      if (st.isDirectory()) await rmrf(dst);
      await fsp.mkdir(path.dirname(dst), { recursive: true });
      await fsp.cp(src, dst, { recursive: true, force: true });
      restored.push(rel);
    }
    inst.pushLog(`[Blockhost] Restored ${restored.length} item${restored.length === 1 ? '' : 's'} from backup ${meta.label} (${meta.createdAt}): ${restored.slice(0, 5).join(', ')}${restored.length > 5 ? ', …' : ''}`);
    return restored;
  } finally {
    await rmrf(tmp);
  }
}
