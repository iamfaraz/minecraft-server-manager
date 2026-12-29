import type { FastifyInstance } from 'fastify';
import { requireAuth, requireOwner } from '../auth.js';
import { visibleTo } from '../api/guard.js';
import { ALERT_KINDS, notifier, type ChannelInput } from '../notify.js';
import { vapidKeys } from '../webpush.js';

/**
 * Notification channels hold webhook URLs, which are secrets: managing them is for the logged-in admin only.
 * The recent alerts are readable with "servers:read", filtered to the servers the caller may see.
 */
export async function notificationRoutes(app: FastifyInstance) {
  app.get('/api/notifications', { preHandler: requireOwner }, async () => ({ channels: notifier.list(), kinds: ALERT_KINDS }));
  // The key browsers subscribe with for push notifications to this Blockhost.
  app.get('/api/notifications/push-key', { preHandler: requireOwner }, async () => ({ publicKey: (await vapidKeys()).publicKey }));
  app.post<{ Body: ChannelInput }>('/api/notifications/channels', { preHandler: requireOwner }, async (req) => notifier.create(req.body ?? {}));
  app.put<{ Params: { cid: string }; Body: ChannelInput }>('/api/notifications/channels/:cid', { preHandler: requireOwner }, async (req) => notifier.update(req.params.cid, req.body ?? {}));
  app.delete<{ Params: { cid: string } }>('/api/notifications/channels/:cid', { preHandler: requireOwner }, async (req) => {
    await notifier.remove(req.params.cid);
    return { ok: true };
  });
  app.post<{ Params: { cid: string } }>('/api/notifications/channels/:cid/test', { preHandler: requireOwner }, async (req) => notifier.test(req.params.cid));
  app.get<{ Querystring: { server?: string; limit?: string } }>('/api/alerts', { preHandler: requireAuth }, async (req) => {
    const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 300);
    return { alerts: notifier.recentAlerts(300, req.query.server).filter((a) => !a.serverId || visibleTo(req, a.serverId)).slice(0, limit) };
  });
}
