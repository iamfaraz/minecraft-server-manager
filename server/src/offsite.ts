/**
 * Off-site copies of backups with rclone (S3, Backblaze B2, Google Drive, SFTP, ... anything rclone supports).
 * The owner pastes an rclone.conf (made with `rclone config` anywhere) and picks a remote path; Blockhost then uploads
 * new backups to <remote>/<server id>/ and keeps the newest N there. The config holds credentials: it is stored with
 * mode 600 and never sent back to the browser.
 */
import { spawn } from 'node:child_process';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { onBackupCreated, updateBackupMeta, type BackupMeta } from './backups.js';
import { serverBackupsDir } from './store.js';
import { exists, HttpError, readJson, writeJson } from './util.js';
import type { ServerInstance } from './servers/instance.js';

export interface OffsiteSettings {
  enabled: boolean;
  /** rclone destination, e.g. "b2:my-bucket/blockhost". */
  remote: string;
  /** Upload scheduled (automatic) backups. */
  uploadAuto: boolean;
  /** Upload backups taken by hand. */
  uploadManual: boolean;
  /** Backups to keep per server in off-site storage (0 = keep all). */
  keepRemote: number;
}

export interface RemoteBackup {
  id: string;
  bytes: number;
  modTime: string;
  local: boolean;
}

const DEFAULTS: OffsiteSettings = { enabled: false, remote: '', uploadAuto: true, uploadManual: false, keepRemote: 14 };
const REMOTE_RE = /^[A-Za-z0-9_][A-Za-z0-9_. -]*:[^\0\n]*$/;

export function validRemote(r: string): boolean {
  return REMOTE_RE.test(r) && !r.startsWith('-') && r.length <= 300;
}

/** Arguments are passed straight to rclone (no shell); joining keeps "remote:" and "remote:path" right. */
export function remotePath(remote: string, ...parts: string[]): string {
  const base = remote.replace(/\/+$/, '');
  return [base, ...parts].reduce((a, p) => (a.endsWith(':') ? a + p : `${a}/${p}`));
}

export class Offsite {
  private settings: OffsiteSettings = { ...DEFAULTS };
  private chain: Promise<void> = Promise.resolve();
  private pending = 0;
  private version: string | null | undefined;
  readonly dir: string;
  readonly confFile: string;
  readonly file: string;

  constructor(dataDir: string, readonly bin = process.env.MCSM_RCLONE || 'rclone') {
    this.dir = path.join(dataDir, 'rclone');
    this.confFile = path.join(this.dir, 'rclone.conf');
    this.file = path.join(dataDir, 'offsite.json');
  }

  async load(): Promise<void> {
    this.settings = { ...DEFAULTS, ...(await readJson<Partial<OffsiteSettings>>(this.file, {})) };
  }

  attach(): void {
    onBackupCreated((inst, meta, file) => {
      const s = this.settings;
      if (!s.enabled || !s.remote || !(meta.auto ? s.uploadAuto : s.uploadManual)) return;
      this.enqueue(inst, meta, file);
    });
  }

  get current(): OffsiteSettings {
    return { ...this.settings };
  }

  /** Run rclone with Blockhost's config; rejects with rclone's own error text. */
  run(args: string[], timeoutMs = 10 * 60_000): Promise<string> {
    return new Promise((resolve, reject) => {
      const p = spawn(this.bin, ['--config', this.confFile, ...args], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, RCLONE_CONFIG: this.confFile } });
      let out = '';
      let err = '';
      p.stdout.on('data', (d) => (out += d));
      p.stderr.on('data', (d) => (err += d));
      const t = setTimeout(() => p.kill('SIGTERM'), timeoutMs);
      p.on('error', (e) => {
        clearTimeout(t);
        reject(new HttpError(503, (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'rclone is not installed in this image' : e.message));
      });
      p.on('close', (code) => {
        clearTimeout(t);
        if (code === 0) resolve(out);
        else reject(new HttpError(502, lastLine(err) || `rclone exited with code ${code}`));
      });
    });
  }

  async status() {
    if (this.version === undefined) this.version = await this.run(['version'], 10_000).then((o) => o.split('\n')[0].replace(/^rclone\s+/, '').trim(), () => null);
    const configured = await exists(this.confFile);
    const remotes = configured && this.version ? await this.run(['listremotes'], 15_000).then((o) => o.split('\n').map((l) => l.trim()).filter(Boolean), () => []) : [];
    return { settings: this.current, available: !!this.version, version: this.version, configured, remotes, uploading: this.pending };
  }

  async saveSettings(input: Partial<OffsiteSettings>): Promise<OffsiteSettings> {
    const next: OffsiteSettings = {
      enabled: input.enabled !== undefined ? !!input.enabled : this.settings.enabled,
      remote: input.remote !== undefined ? String(input.remote).trim() : this.settings.remote,
      uploadAuto: input.uploadAuto !== undefined ? !!input.uploadAuto : this.settings.uploadAuto,
      uploadManual: input.uploadManual !== undefined ? !!input.uploadManual : this.settings.uploadManual,
      keepRemote: input.keepRemote !== undefined ? Math.min(1000, Math.max(0, Math.round(Number(input.keepRemote)) || 0)) : this.settings.keepRemote,
    };
    if (next.remote && !validRemote(next.remote)) throw new HttpError(400, 'Remote must look like name:path, for example b2:my-bucket/blockhost');
    if (next.enabled && !next.remote) throw new HttpError(400, 'Choose where to upload first');
    this.settings = next;
    await writeJson(this.file, next);
    return this.current;
  }

  /** Replace the rclone config (empty text removes it). */
  async saveConfig(text: string): Promise<void> {
    if (text.length > 64 * 1024) throw new HttpError(400, 'Config is too large');
    await fsp.mkdir(this.dir, { recursive: true, mode: 0o700 });
    if (!text.trim()) {
      await fsp.rm(this.confFile, { force: true });
      return;
    }
    if (!/^\s*\[[^\]]+\]/m.test(text)) throw new HttpError(400, 'That does not look like an rclone.conf (it needs a [name] section)');
    await fsp.writeFile(this.confFile, text.endsWith('\n') ? text : `${text}\n`, { mode: 0o600 });
    await fsp.chmod(this.confFile, 0o600);
  }

  /** Write and read back a small file at the remote. */
  async test(): Promise<{ ok: true; listing: number }> {
    const r = this.settings.remote;
    if (!r) throw new HttpError(400, 'Choose where to upload first');
    const probe = remotePath(r, '.blockhost-test');
    await this.run(['touch', probe], 60_000);
    const list = await this.run(['lsf', r, '--max-depth', '1'], 60_000);
    await this.run(['deletefile', probe], 60_000).catch(() => {});
    return { ok: true, listing: list.split('\n').filter(Boolean).length };
  }

  private enqueue(inst: ServerInstance, meta: BackupMeta, file: string): void {
    this.pending++;
    this.chain = this.chain
      .then(() => this.upload(inst, meta, file))
      .catch(() => {})
      .finally(() => {
        this.pending--;
      });
  }

  /** Upload one backup now (also used by the "Upload" button). */
  async upload(inst: ServerInstance, meta: BackupMeta, file: string): Promise<void> {
    const r = this.settings.remote;
    if (!r) throw new HttpError(400, 'Off-site storage is not set up');
    const dest = remotePath(r, inst.id);
    try {
      await this.run(['copyto', file, remotePath(dest, `${meta.id}.tar.gz`)], 6 * 3600_000);
      await this.run(['copyto', path.join(serverBackupsDir(inst.id), `${meta.id}.json`), remotePath(dest, `${meta.id}.json`)], 10 * 60_000);
      await updateBackupMeta(inst.id, meta.id, { offsite: { uploadedAt: new Date().toISOString(), remote: r } });
      inst.pushLog(`[Blockhost] Backup copied off-site to ${dest}`);
      if (this.settings.keepRemote > 0) await this.prune(inst.id, this.settings.keepRemote).catch((e) => inst.pushLog(`[Blockhost] Could not tidy off-site backups: ${(e as Error).message}`));
    } catch (e) {
      const msg = (e as Error).message;
      await updateBackupMeta(inst.id, meta.id, { offsite: { error: msg.slice(0, 300), remote: r } });
      inst.pushLog(`[Blockhost] Off-site copy failed: ${msg}`);
      inst.alert({ kind: 'backup.failed', level: 'warning', title: 'Off-site copy failed', message: `The backup was kept locally but could not be copied off-site: ${msg}` });
      throw e;
    }
  }

  /** Backups of a server in off-site storage, newest first. */
  async list(serverId: string): Promise<RemoteBackup[]> {
    const r = this.settings.remote;
    if (!r) return [];
    let raw: string;
    try {
      raw = await this.run(['lsjson', remotePath(r, serverId), '--files-only'], 120_000);
    } catch (e) {
      if (/not found|doesn't exist|directory not found/i.test((e as Error).message)) return [];
      throw e;
    }
    const files = JSON.parse(raw || '[]') as { Name: string; Size: number; ModTime: string }[];
    const local = new Set((await fsp.readdir(serverBackupsDir(serverId)).catch(() => [] as string[])).filter((f) => f.endsWith('.tar.gz')));
    return files
      .filter((f) => f.Name.endsWith('.tar.gz'))
      .map((f) => ({ id: f.Name.slice(0, -'.tar.gz'.length), bytes: f.Size, modTime: f.ModTime, local: local.has(f.Name) }))
      .sort((a, b) => b.id.localeCompare(a.id));
  }

  async prune(serverId: string, keep: number): Promise<number> {
    const all = await this.list(serverId);
    const dest = remotePath(this.settings.remote, serverId);
    let n = 0;
    for (const b of all.slice(keep)) {
      await this.run(['deletefile', remotePath(dest, `${b.id}.tar.gz`)], 120_000);
      await this.run(['deletefile', remotePath(dest, `${b.id}.json`)], 120_000).catch(() => {});
      n++;
    }
    return n;
  }

  /** Download an off-site backup into the server's backups, so it can be restored. */
  async fetch(inst: ServerInstance, backupId: string): Promise<void> {
    const serverId = inst.id;
    if (!/^[A-Za-z0-9_.-]+$/.test(backupId)) throw new HttpError(400, 'Bad backup id');
    const dest = remotePath(this.settings.remote, serverId);
    const dir = serverBackupsDir(serverId);
    await fsp.mkdir(dir, { recursive: true });
    await this.run(['copyto', remotePath(dest, `${backupId}.tar.gz`), path.join(dir, `${backupId}.tar.gz`)], 6 * 3600_000);
    try {
      await this.run(['copyto', remotePath(dest, `${backupId}.json`), path.join(dir, `${backupId}.json`)], 10 * 60_000);
    } catch {
      // Without the details file the backup would not be listed: write a minimal one.
      const st = await fsp.stat(path.join(dir, `${backupId}.tar.gz`));
      await writeJson(path.join(dir, `${backupId}.json`), { id: backupId, label: 'From off-site', scope: 'full', createdAt: st.mtime.toISOString(), bytes: st.size, edition: inst.rec.edition, type: inst.rec.type, version: inst.rec.version, levelName: inst.rec.levelName, auto: false, hot: false, consistent: true, note: 'Downloaded from off-site storage without its details' });
    }
    await updateBackupMeta(serverId, backupId, { offsite: { uploadedAt: new Date().toISOString(), remote: this.settings.remote } });
  }
}

function lastLine(s: string): string {
  const lines = s.split('\n').map((l) => l.replace(/^\d{4}\/\d\d\/\d\d \d\d:\d\d:\d\d\s+/, '').trim()).filter(Boolean);
  return (lines.find((l) => /^(ERROR|CRITICAL|Failed)/.test(l)) ?? lines[lines.length - 1] ?? '').slice(0, 300);
}

export const offsite = new Offsite(config.dataDir);
