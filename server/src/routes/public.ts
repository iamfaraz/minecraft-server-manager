/**
 * Public status pages: a server can opt in to a page anyone with its link can open (no login), showing whether it
 * is up, who is online and how to join. The link holds a random token, so pages cannot be found by guessing ids.
 */
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { requireAuth } from '../auth.js';
import { manager } from '../servers/manager.js';
import type { ServerInstance } from '../servers/instance.js';
import { HttpError } from '../util.js';

const newToken = () => crypto.randomBytes(9).toString('base64url');

function publicView(inst: ServerInstance) {
  const p = inst.rec.publicPage!;
  const rec = inst.rec;
  const ping = inst.ping as { online?: number; max?: number; motd?: string } | null | undefined;
  const addresses = p.address ? [p.address] : inst.remoteAddresses;
  return {
    name: rec.name,
    edition: rec.edition,
    version: rec.version,
    state: inst.state === 'running' ? 'online' : inst.state === 'starting' ? 'starting' : rec.sleeping ? 'sleeping' : 'offline',
    sleeping: !!rec.sleeping && !inst.isActive,
    online: inst.state === 'running' ? inst.players.size : 0,
    max: ping?.max ?? null,
    motd: ping?.motd ?? null,
    players: p.showPlayers && inst.state === 'running' ? [...inst.players.values()].map((pl) => pl.name).sort((a, b) => a.localeCompare(b)) : null,
    message: p.message ?? null,
    addresses,
    port: rec.port,
    bedrockPort: rec.edition === 'java' && rec.geyser ? (rec.geyserPort ?? null) : null,
    geyser: rec.edition === 'java' && !!rec.geyser,
    console: rec.edition === 'bedrock' && !!rec.broadcast?.enabled,
    updatedAt: new Date().toISOString(),
  };
}

export async function publicRoutes(app: FastifyInstance) {
  // No login: only servers that opted in, found by their secret token.
  app.get<{ Params: { token: string } }>('/api/public/:token', async (req, reply) => {
    const inst = manager.all().find((i) => i.rec.publicPage?.enabled && i.rec.publicPage.token === req.params.token);
    if (!inst) throw new HttpError(404, 'This page does not exist or was turned off');
    reply.header('cache-control', 'no-store');
    return publicView(inst);
  });

  await app.register(async (srv) => {
    srv.addHook('preHandler', requireAuth);
    srv.put<{ Params: { id: string }; Body: { enabled?: boolean; showPlayers?: boolean; address?: string; message?: string; newLink?: boolean } }>('/api/servers/:id/public', async (req) => {
      const inst = manager.get(req.params.id);
      const b = req.body ?? {};
      const cur = inst.rec.publicPage ?? { enabled: false, token: newToken(), showPlayers: true };
      const address = b.address !== undefined ? String(b.address).trim().slice(0, 120) : cur.address;
      const message = b.message !== undefined ? String(b.message).replace(/\s+/g, ' ').trim().slice(0, 300) : cur.message;
      inst.rec.publicPage = {
        enabled: b.enabled !== undefined ? !!b.enabled : cur.enabled,
        token: b.newLink ? newToken() : cur.token,
        showPlayers: b.showPlayers !== undefined ? !!b.showPlayers : cur.showPlayers,
        ...(address ? { address } : {}),
        ...(message ? { message } : {}),
      };
      await inst.save();
      return inst.rec.publicPage;
    });
  });
}
