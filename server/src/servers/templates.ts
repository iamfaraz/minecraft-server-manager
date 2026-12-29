/**
 * Clone a server, save one as a template, and create servers from templates. A copy keeps the settings, mods,
 * plugins, add-ons and configs (and the world when asked); it gets its own id and ports, and leaves behind what is
 * tied to the original: its share link, Discord channel, map port, console broadcast account and run history.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { bus } from '../events.js';
import { serverBackupsDir, serverDir, serverRecordFile, serverRoot } from '../store.js';
import { bad, exists, notFound, readJson, rmrf, slugify, uid, writeJson } from '../util.js';
import { worldDirs } from '../backups.js';
import { ServerInstance } from './instance.js';
import { manager } from './manager.js';
import type { ServerRecord, ServerSummary } from './types.js';

export interface TemplateMeta {
  id: string;
  name: string;
  description?: string;
  edition: ServerRecord['edition'];
  type: ServerRecord['type'];
  version: string;
  withWorld: boolean;
  createdAt: string;
  bytes: number;
}

const SKIP_ROOT = new Set(['logs', 'crash-reports', '.console_history', 'debug', 'session.lock']);
const DIR_FILES = ['addons.json'];
export const templatesDir = () => path.join(config.dataDir, 'templates');

/** What a copy keeps from the original record. */
export function copyRecord(src: ServerRecord, id: string, name: string, now = new Date().toISOString()): ServerRecord {
  const {
    publicPage: _p,
    chatBridge: _c,
    map: _m,
    broadcast: _b,
    sleeping: _s,
    lastUpdateAlert: _u,
    portsReleased: _r,
    ...rest
  } = src;
  return {
    ...rest,
    id,
    name,
    lastRunning: false,
    autoStart: false,
    installed: true,
    schedules: src.schedules?.map(({ lastRunAt: _a, lastResult: _l, lastMessage: _x, ...t }) => t),
    createdAt: now,
    updatedAt: now,
  };
}

async function copyTree(from: string, to: string, skip: (rel: string) => boolean): Promise<void> {
  await fsp.mkdir(to, { recursive: true });
  for (const e of await fsp.readdir(from)) {
    if (skip(e)) continue;
    await fsp.cp(path.join(from, e), path.join(to, e), { recursive: true, force: true, verbatimSymlinks: true });
  }
}

function skipper(rec: ServerRecord, withWorld: boolean) {
  const worlds = worldDirs(rec);
  return (entry: string) => SKIP_ROOT.has(entry) || (!withWorld && (worlds.includes(entry) || (rec.edition === 'bedrock' && entry === 'worlds')));
}

async function register(rec: ServerRecord, filesFrom: string, dirFrom: string | null, withWorld: boolean, srcRec: ServerRecord): Promise<ServerSummary> {
  // New ports from the ranges, like a new server.
  rec.port = manager.allocatePort(rec.edition, undefined, rec.edition === 'bedrock' ? 2 : 1);
  rec.portV6 = rec.edition === 'bedrock' ? rec.port + 1 : undefined;
  if (rec.edition === 'java' && rec.geyser) rec.geyserPort = manager.allocatePort('udp', undefined, 2, new Set([rec.port]));
  await fsp.mkdir(serverBackupsDir(rec.id), { recursive: true });
  try {
    await copyTree(filesFrom, serverRoot(rec.id), skipper(srcRec, withWorld));
    if (dirFrom) for (const f of DIR_FILES) if (await exists(path.join(dirFrom, f))) await fsp.cp(path.join(dirFrom, f), path.join(serverDir(rec.id), f));
    await writeJson(serverRecordFile(rec.id), rec);
  } catch (e) {
    await rmrf(serverDir(rec.id));
    throw e;
  }
  const inst = new ServerInstance(rec);
  await inst.load();
  manager.adopt(inst);
  bus.publish({ type: 'server.changed', id: rec.id });
  inst.pushLog(`[Blockhost] Created as a copy of "${srcRec.name}"${withWorld ? ' with its world' : ' without its world (a new one is generated at the first start)'}.`);
  return inst.summary();
}

export async function cloneServer(id: string, opts: { name?: string; withWorld?: boolean }): Promise<ServerSummary> {
  const src = manager.get(id);
  if (src.state === 'installing') throw bad('Wait for the install to finish');
  const name = (opts.name ?? '').trim() || `${src.rec.name} (copy)`;
  const rec = copyRecord(src.rec, `${slugify(name)}-${uid(4)}`, name);
  if (src.isActive && opts.withWorld) src.pushLog('[Blockhost] Copying the world while the server runs; the copy may miss the last few seconds of changes.');
  return register(rec, src.root, src.dir, !!opts.withWorld, src.rec);
}

/* ------------------------------ templates ------------------------------ */

export async function listTemplates(): Promise<TemplateMeta[]> {
  const dir = templatesDir();
  const out: TemplateMeta[] = [];
  for (const e of await fsp.readdir(dir).catch(() => [] as string[])) {
    const m = await readJson<{ meta: TemplateMeta } | null>(path.join(dir, e, 'template.json'), null);
    if (m?.meta) out.push(m.meta);
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

async function dirSize(p: string): Promise<number> {
  let n = 0;
  for (const e of await fsp.readdir(p, { withFileTypes: true }).catch(() => [])) {
    const f = path.join(p, e.name);
    if (e.isDirectory()) n += await dirSize(f);
    else n += (await fsp.stat(f).catch(() => ({ size: 0 }))).size;
  }
  return n;
}

export async function saveTemplate(id: string, opts: { name?: string; description?: string; withWorld?: boolean }): Promise<TemplateMeta> {
  const src = manager.get(id);
  const name = (opts.name ?? '').trim() || src.rec.name;
  const tid = `${slugify(name)}-${uid(4)}`;
  const dir = path.join(templatesDir(), tid);
  try {
    await copyTree(src.root, path.join(dir, 'files'), skipper(src.rec, !!opts.withWorld));
    for (const f of DIR_FILES) if (await exists(path.join(src.dir, f))) await fsp.cp(path.join(src.dir, f), path.join(dir, f));
    const meta: TemplateMeta = {
      id: tid,
      name,
      description: (opts.description ?? '').trim().slice(0, 300) || undefined,
      edition: src.rec.edition,
      type: src.rec.type,
      version: src.rec.version,
      withWorld: !!opts.withWorld,
      createdAt: new Date().toISOString(),
      bytes: await dirSize(path.join(dir, 'files')),
    };
    await writeJson(path.join(dir, 'template.json'), { meta, record: copyRecord(src.rec, 'template', name) });
    return meta;
  } catch (e) {
    await rmrf(dir);
    throw e;
  }
}

export async function createFromTemplate(tid: string, opts: { name?: string }): Promise<ServerSummary> {
  if (!/^[a-z0-9-]+$/.test(tid)) throw bad('Bad template id');
  const dir = path.join(templatesDir(), tid);
  const t = await readJson<{ meta: TemplateMeta; record: ServerRecord } | null>(path.join(dir, 'template.json'), null);
  if (!t) throw notFound('No such template');
  const name = (opts.name ?? '').trim() || t.meta.name;
  const rec = copyRecord(t.record, `${slugify(name)}-${uid(4)}`, name);
  return register(rec, path.join(dir, 'files'), dir, true, { ...t.record, name: `template ${t.meta.name}` });
}

export async function deleteTemplate(tid: string): Promise<void> {
  if (!/^[a-z0-9-]+$/.test(tid)) throw bad('Bad template id');
  const dir = path.join(templatesDir(), tid);
  if (!(await exists(path.join(dir, 'template.json')))) throw notFound('No such template');
  await rmrf(dir);
}
