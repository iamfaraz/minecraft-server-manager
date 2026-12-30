/** Managing users and reading the audit log: the owner only, never a token. */
import type { FastifyInstance } from 'fastify';
import { requireOwner } from '../auth.js';
import { audit } from '../audit.js';
import { SCOPES } from '../api/scopes.js';
import { manager } from '../servers/manager.js';
import { getAppConfig } from '../store.js';
import { ROLES, users, type UserInput } from '../users.js';

export async function userRoutes(app: FastifyInstance) {
  app.addHook('preHandler', requireOwner);
  const serverIds = () => manager.list().map((s) => s.id);

  app.get('/api/users', async () => ({ owner: getAppConfig().admin?.username ?? null, users: users.list(), roles: ROLES, scopes: SCOPES }));
  app.post<{ Body: UserInput }>('/api/users', async (req, reply) => {
    const u = await users.create(req.body ?? {}, getAppConfig().admin?.username, serverIds());
    reply.code(201);
    return u;
  });
  app.put<{ Params: { uid: string }; Body: UserInput }>('/api/users/:uid', async (req) => {
    const { username: _ignored, ...rest } = req.body ?? {};
    return users.update(req.params.uid, rest, serverIds());
  });
  app.post<{ Params: { uid: string } }>('/api/users/:uid/reset-2fa', async (req) => users.resetTwoFactor(req.params.uid));
  app.delete<{ Params: { uid: string } }>('/api/users/:uid', async (req) => {
    await users.remove(req.params.uid);
    return { ok: true };
  });

  app.get<{ Querystring: { server?: string; actor?: string; limit?: string; before?: string } }>('/api/audit', async (req) => ({
    entries: audit.list({ serverId: req.query.server || undefined, actor: req.query.actor || undefined, before: req.query.before || undefined, limit: Math.min(Math.max(Number(req.query.limit) || 200, 1), 1000) }),
  }));
}
