/** Off-site backup copies (owner settings) and single-file restore from a backup. */
import type { FastifyInstance } from 'fastify';
import { requireAuth, requireOwner } from '../auth.js';
import { backupFile, listArchive, listBackups, restoreFiles } from '../backups.js';
import { offsite, type OffsiteSettings } from '../offsite.js';
import { manager } from '../servers/manager.js';
import { HttpError } from '../util.js';

const MAX_LIST = 20_000;

export async function offsiteRoutes(app: FastifyInstance) {
  // Settings and credentials: the owner only.
  await app.register(async (owner) => {
    owner.addHook('preHandler', requireOwner);
    owner.get('/api/offsite', async () => offsite.status());
    owner.put<{ Body: Partial<OffsiteSettings> }>('/api/offsite', async (req) => {
      await offsite.saveSettings(req.body ?? {});
      return offsite.status();
    });
    owner.put<{ Body: { text?: string } }>('/api/offsite/config', async (req) => {
      await offsite.saveConfig(String(req.body?.text ?? ''));
      return offsite.status();
    });
    owner.post('/api/offsite/test', async () => offsite.test());
  });

  // Per-server actions, checked against the caller's permissions like other server routes.
  await app.register(async (srv) => {
    srv.addHook('preHandler', requireAuth);
    srv.get<{ Params: { id: string } }>('/api/servers/:id/backups/offsite', async (req) => {
      manager.get(req.params.id);
      const s = offsite.current;
      if (!s.remote) return { configured: false, backups: [] };
      return { configured: true, remote: s.remote, backups: await offsite.list(req.params.id) };
    });
    srv.post<{ Params: { id: string; bid: string } }>('/api/servers/:id/backups/:bid/upload', async (req) => {
      const inst = manager.get(req.params.id);
      const meta = (await listBackups(inst.id)).find((b) => b.id === req.params.bid);
      if (!meta) throw new HttpError(404, 'Backup not found');
      await offsite.upload(inst, meta, backupFile(inst.id, meta.id));
      return { ok: true };
    });
    srv.post<{ Params: { id: string; bid: string } }>('/api/servers/:id/backups/offsite/:bid/fetch', async (req) => {
      await offsite.fetch(manager.get(req.params.id), req.params.bid);
      return { ok: true };
    });
    srv.get<{ Params: { id: string; bid: string } }>('/api/servers/:id/backups/:bid/files', async (req) => {
      manager.get(req.params.id);
      const entries = await listArchive(req.params.id, req.params.bid);
      return { entries: entries.slice(0, MAX_LIST), truncated: entries.length > MAX_LIST };
    });
    srv.post<{ Params: { id: string; bid: string }; Body: { paths?: string[] } }>('/api/servers/:id/backups/:bid/restore-files', async (req) => {
      const inst = manager.get(req.params.id);
      return { restored: await restoreFiles(inst, req.params.bid, Array.isArray(req.body?.paths) ? req.body.paths : []) };
    });
  });
}
