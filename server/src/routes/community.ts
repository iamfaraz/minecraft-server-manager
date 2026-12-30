/** Discord chat bridge settings and the live map (BlueMap proxy, Bedrock player positions). */
import fs from 'node:fs';
import { Readable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { requireAuth, requireOwner } from '../auth.js';
import { chatBridge } from '../chatBridge.js';
import { bridgePlayers } from '../inventory/bedrock.js';
import { liveMap } from '../map.js';
import { worldMap } from '../worldmap/service.js';
import { manager } from '../servers/manager.js';
import { HttpError } from '../util.js';

// fetch() decompresses gzip bodies itself, so content-encoding and content-length are not passed on.
const PASS_HEADERS = ['content-type', 'cache-control', 'etag', 'last-modified'];

export async function communityRoutes(app: FastifyInstance) {
  // The bot token: the owner only.
  await app.register(async (owner) => {
    owner.addHook('preHandler', requireOwner);
    owner.get('/api/discord', async () => chatBridge().status());
    owner.put<{ Body: { token?: string } }>('/api/discord', async (req) => {
      await chatBridge().setToken(String(req.body?.token ?? ''));
      return chatBridge().status();
    });
  });

  await app.register(async (srv) => {
    srv.addHook('preHandler', requireAuth);

    srv.put<{ Params: { id: string }; Body: { enabled?: boolean; channelId?: string; joins?: boolean } }>('/api/servers/:id/chat-bridge', async (req) => {
      const inst = manager.get(req.params.id);
      const b = req.body ?? {};
      const cur = inst.rec.chatBridge ?? { enabled: false, channelId: '', joins: true };
      const channelId = b.channelId !== undefined ? String(b.channelId).trim() : cur.channelId;
      if (channelId && !/^\d{15,25}$/.test(channelId)) throw new HttpError(400, 'Channel ids are long numbers: right-click the channel in Discord, Copy Channel ID');
      const enabled = b.enabled !== undefined ? !!b.enabled : cur.enabled;
      if (enabled && !channelId) throw new HttpError(400, 'Enter the Discord channel id first');
      inst.rec.chatBridge = { enabled, channelId, joins: b.joins !== undefined ? !!b.joins : cur.joins };
      await inst.save();
      chatBridge().refresh();
      return { chatBridge: inst.rec.chatBridge, bot: chatBridge().status() };
    });
    srv.get<{ Params: { id: string } }>('/api/servers/:id/chat-bridge', async (req) => {
      const inst = manager.get(req.params.id);
      const { configured, state, error, bot } = chatBridge().status();
      return { chatBridge: inst.rec.chatBridge ?? { enabled: false, channelId: '', joins: true }, bot: { configured, state, error, bot } };
    });
    srv.post<{ Params: { id: string }; Body: { channelId?: string } }>('/api/servers/:id/chat-bridge/test', async (req) => {
      const inst = manager.get(req.params.id);
      await chatBridge().test(String(req.body?.channelId ?? inst.rec.chatBridge?.channelId ?? ''));
      return { ok: true };
    });

    srv.get<{ Params: { id: string } }>('/api/servers/:id/map', async (req) => liveMap().status(manager.get(req.params.id)));
    srv.post<{ Params: { id: string } }>('/api/servers/:id/map/bluemap', async (req) => {
      const inst = manager.get(req.params.id);
      await liveMap().install(inst);
      return liveMap().status(inst);
    });
    srv.get<{ Params: { id: string } }>('/api/servers/:id/map/players', async (req) => {
      const inst = manager.get(req.params.id);
      if (inst.rec.edition !== 'bedrock') throw new HttpError(400, 'Player positions come from the Bedrock bridge; Java servers use BlueMap');
      if (inst.state !== 'running') return { running: false, players: [] };
      return { running: true, players: await bridgePlayers(inst) };
    });

    // Built-in Bedrock map: render status and controls, and the tiles it draws.
    srv.get<{ Params: { id: string } }>('/api/servers/:id/map/render', async (req) => worldMap().status(manager.get(req.params.id)));
    srv.post<{ Params: { id: string } }>('/api/servers/:id/map/render', async (req) => {
      const inst = manager.get(req.params.id);
      worldMap().startRender(inst);
      return worldMap().status(inst);
    });
    srv.put<{ Params: { id: string }; Body: { renderEveryHours?: number } }>('/api/servers/:id/map/render', async (req) => {
      const inst = manager.get(req.params.id);
      await worldMap().setSchedule(inst, Number(req.body?.renderEveryHours ?? 0));
      return worldMap().status(inst);
    });
    srv.delete<{ Params: { id: string } }>('/api/servers/:id/map/render', async (req) => {
      const inst = manager.get(req.params.id);
      await worldMap().clear(inst);
      return worldMap().status(inst);
    });
    srv.get<{ Params: { id: string; dim: string; zoom: string; file: string } }>('/api/servers/:id/map/tiles/:dim/:zoom/:file', async (req, reply) => {
      const inst = manager.get(req.params.id);
      const file = worldMap().tilePath(inst.id, req.params.dim, req.params.zoom, req.params.file);
      let st: fs.Stats;
      try {
        st = await fs.promises.stat(file);
      } catch {
        throw new HttpError(404, 'No such tile');
      }
      const etag = `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
      reply.header('cache-control', 'private, max-age=60').header('etag', etag).type('image/png');
      if (req.headers['if-none-match'] === etag) return reply.code(304).send();
      return reply.send(fs.createReadStream(file));
    });

    // BlueMap's web app, served through Blockhost (same login). A bare /view redirects so relative URLs resolve.
    srv.get<{ Params: { id: string } }>('/api/servers/:id/map/view', async (req, reply) => reply.redirect(`/api/servers/${req.params.id}/map/view/`));
    srv.get<{ Params: { id: string; '*': string } }>('/api/servers/:id/map/view/*', async (req, reply) => {
      const inst = manager.get(req.params.id);
      const query = req.url.includes('?') ? req.url.slice(req.url.indexOf('?') + 1) : '';
      const url = liveMap().upstream(inst, req.params['*'] ?? '', query);
      let res: Response;
      try {
        res = await fetch(url, { headers: { 'accept-encoding': String(req.headers['accept-encoding'] ?? 'gzip') }, signal: AbortSignal.timeout(30_000) });
      } catch {
        throw new HttpError(502, 'BlueMap is not answering yet: it starts a little after the server, and the first render can take a while');
      }
      reply.code(res.status);
      for (const h of PASS_HEADERS) {
        const v = res.headers.get(h);
        if (v) reply.header(h, v);
      }
      if (!res.body) return reply.send();
      return reply.send(Readable.fromWeb(res.body as never));
    });
  });
}
