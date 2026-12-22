import type { FastifyInstance } from 'fastify';
import path from 'node:path';
import { requireAuth } from '../auth.js';
import { visibleTo } from '../api/guard.js';
import { tokens } from '../api/tokens.js';
import { manager, type StartResolve } from '../servers/manager.js';
import { HOST_MARK } from '../servers/hostlog.js';
import { bad, PropertiesFile } from '../util.js';
import type { CreateServerInput, ServerRecord, ServerType } from '../servers/types.js';
import { playit } from '../playit.js';
import { broadcaster } from '../broadcaster.js';
import { createGuard, serverPorts, tunnelsOfServer, tunnelView } from '../playitServer.js';

const othersThan = (id: string) => [...manager.instances.values()].filter((i) => i.id !== id).map((i) => i.rec);

export async function serverRoutes(app: FastifyInstance) {
  app.addHook('preHandler', requireAuth);

  const withRemote = (s: ReturnType<typeof manager.list>[number]) => {
    const remote = playit.tunnelsForPort(s.port, s.edition === 'bedrock');
    if (s.geyser && s.geyserPort) remote.push(...playit.tunnelsForPort(s.geyserPort, true).map((a) => `${a} (Bedrock via Geyser)`));
    s.address.remote = remote;
    return s;
  };

  app.get('/api/servers', async (req) => manager.list().filter((s) => visibleTo(req, s.id)).map(withRemote));

  app.post<{ Body: CreateServerInput }>('/api/servers', async (req, reply) => {
    const s = await manager.create(req.body);
    reply.code(201);
    return withRemote(s);
  });

  app.get<{ Params: { id: string } }>('/api/servers/:id', async (req) => withRemote(manager.get(req.params.id).summary()));

  app.patch<{ Params: { id: string }; Body: Partial<ServerRecord> }>('/api/servers/:id', async (req) => withRemote(await manager.updateSettings(req.params.id, req.body || {})));

  app.delete<{ Params: { id: string }; Querystring: { deleteFiles?: string } }>('/api/servers/:id', async (req) => {
    const rec = { ...manager.get(req.params.id).rec };
    await manager.remove(req.params.id, req.query.deleteFiles !== 'false');
    await tokens.forgetServer(req.params.id);
    // Free playit accounts get few tunnels; don't leave this server's behind, but never touch a port another
    // server shares or now uses. Runs after the response: playit's API can be slow and the delete is done.
    if (playit.status().state === 'running') {
      const others = [...manager.instances.values()].map((i) => i.rec);
      void (async () => {
        await playit.refreshTunnels(true);
        if (playit.status().tunnelsError) return; // can't tell what's there; leave it rather than guess
        for (const t of tunnelsOfServer(rec, playit.status().tunnels, others)) {
          await playit.deleteTunnel(t.id).catch((e) => req.log.warn(`could not delete playit tunnel ${t.id}: ${(e as Error).message}`));
        }
      })().catch((e) => req.log.warn(`playit tunnel cleanup failed: ${(e as Error).message}`));
    }
    return { ok: true };
  });

  app.post<{ Params: { id: string }; Body: { resolve?: StartResolve } }>('/api/servers/:id/start', async (req) => {
    await manager.startServer(req.params.id, req.body?.resolve);
    return { ok: true };
  });
  app.post<{ Params: { id: string } }>('/api/servers/:id/stop', async (req) => {
    await manager.get(req.params.id).stop();
    return { ok: true };
  });
  app.post<{ Params: { id: string }; Body: { resolve?: StartResolve } }>('/api/servers/:id/restart', async (req) => {
    const inst = manager.get(req.params.id);
    if (inst.isActive) await inst.stop();
    await manager.startServer(req.params.id, req.body?.resolve);
    return { ok: true };
  });

  /* ---------------- Ports ---------------- */
  app.get('/api/ports', async () => manager.portMap());
  app.post<{ Params: { id: string }; Body: { port?: number | 'auto'; geyserPort?: number | 'auto'; share?: boolean } }>('/api/servers/:id/ports', async (req) =>
    manager.assignPorts(req.params.id, req.body || {}),
  );
  app.post<{ Params: { id: string } }>('/api/servers/:id/ports/release', async (req) => manager.releasePorts(req.params.id));

  app.post<{ Params: { id: string } }>('/api/servers/:id/kill', async (req) => {
    manager.get(req.params.id).kill();
    return { ok: true };
  });
  app.post<{ Params: { id: string }; Body: { command: string } }>('/api/servers/:id/command', async (req) => {
    const cmd = req.body?.command;
    if (!cmd || typeof cmd !== 'string' || cmd.length > 2000) throw bad('Invalid command');
    manager.get(req.params.id).send(cmd);
    return { ok: true };
  });

  app.get<{ Params: { id: string }; Querystring: { tail?: string } }>('/api/servers/:id/logs', async (req) => {
    const inst = manager.get(req.params.id);
    const n = Math.min(Number(req.query.tail || 500), 1000);
    return { lines: inst.logs.slice(-n).map((l) => (l.startsWith(HOST_MARK) ? l.slice(HOST_MARK.length) : l)) };
  });

  app.get<{ Params: { id: string } }>('/api/servers/:id/stats', async (req) => ({ samples: manager.get(req.params.id).stats }));

  app.get<{ Params: { id: string } }>('/api/servers/:id/properties', async (req) => {
    const inst = manager.get(req.params.id);
    const pf = await PropertiesFile.load(path.join(inst.root, 'server.properties'));
    return { properties: pf.entries(), running: inst.isActive };
  });

  app.put<{ Params: { id: string }; Body: { properties: Record<string, string> } }>('/api/servers/:id/properties', async (req) => {
    const inst = manager.get(req.params.id);
    const pf = await PropertiesFile.load(path.join(inst.root, 'server.properties'));
    const locked = new Set(['server-port', 'server-portv6', 'level-name', 'transport']);
    for (const [k, v] of Object.entries(req.body?.properties || {})) {
      if (!/^[a-zA-Z0-9_.-]+$/.test(k) || locked.has(k)) continue;
      if (/[\r\n]/.test(String(v))) continue;
      pf.set(k, String(v));
    }
    await pf.save();
    if (inst.isActive) inst.pushLog('[Blockhost] server.properties updated; restart to apply.');
    return { properties: pf.entries() };
  });

  app.post<{ Params: { id: string }; Body: { version: string; type?: ServerType; javaMajor?: number | 'auto'; backupFirst?: boolean } }>(
    '/api/servers/:id/version',
    async (req) => {
      if (!req.body?.version) throw bad('version is required');
      await manager.changeVersion(req.params.id, req.body);
      return { ok: true };
    },
  );
  app.post<{ Params: { id: string } }>('/api/servers/:id/reinstall', async (req) => {
    await manager.reinstall(req.params.id);
    return { ok: true };
  });

  /* ---------------- Console broadcast (Xbox Live) ---------------- */
  // The MCXboxBroadcast build is shared by every server: see it, check GitHub, update or go back to the bundled build.
  app.get<{ Querystring: { check?: string } }>('/api/broadcaster', async (req) => broadcaster.versionInfo(req.query.check === '1' ? 'auto' : 'cached'));
  app.post('/api/broadcaster/check', async () => broadcaster.versionInfo('force'));
  app.post('/api/broadcaster/update', async () => broadcaster.update());
  app.post('/api/broadcaster/revert', async () => broadcaster.revert());
  app.get<{ Params: { id: string } }>('/api/servers/:id/broadcast', async (req) => broadcaster.status(manager.get(req.params.id)));
  app.post<{ Params: { id: string }; Body: { enabled: boolean; switchTransport?: boolean } }>('/api/servers/:id/broadcast', async (req) => {
    const inst = manager.get(req.params.id);
    if (req.body?.enabled && req.body?.switchTransport && inst.rec.edition === 'bedrock' && inst.rec.transport !== 'nethernet') {
      await manager.updateSettings(inst.id, { transport: 'nethernet' });
    }
    await broadcaster.setEnabled(inst, !!req.body?.enabled);
    return broadcaster.status(inst);
  });
  app.post<{ Params: { id: string } }>('/api/servers/:id/broadcast/restart', async (req) => {
    const inst = manager.get(req.params.id);
    await broadcaster.restart(inst);
    return broadcaster.status(inst);
  });
  app.post<{ Params: { id: string } }>('/api/servers/:id/broadcast/signout', async (req) => {
    const inst = manager.get(req.params.id);
    await broadcaster.signOut(inst);
    return broadcaster.status(inst);
  });

  app.get<{ Params: { id: string } }>('/api/servers/:id/tunnels', async (req) => {
    const inst = manager.get(req.params.id);
    if (playit.status().state === 'running') await playit.refreshTunnels();
    return tunnelView(inst.rec, playit.status(), othersThan(inst.id));
  });

  app.post<{ Params: { id: string }; Body: { kind?: 'game' | 'geyser' } }>('/api/servers/:id/tunnel', async (req) => {
    const inst = manager.get(req.params.id);
    const kind = req.body?.kind === 'geyser' ? 'geyser' : 'game';
    if (playit.status().state === 'running') await playit.refreshTunnels(true);
    const st = playit.status();
    if (st.state === 'running') createGuard(serverPorts(inst.rec, st.tunnels, othersThan(inst.id)), kind, st.tunnelsError);
    const t = await playit.createTunnel(inst.rec, kind);
    return { tunnel: t };
  });
}
