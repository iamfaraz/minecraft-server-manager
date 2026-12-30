import type { FastifyInstance } from 'fastify';
import type { WebSocket } from 'ws';
import { bus, type BusEvent } from './events.js';
import { userFromCookieHeader } from './auth.js';
import { mayReceive } from './api/events.js';
import { canSeeServer } from './api/tokens.js';
import { principalFor, type Principal } from './users.js';
import { manager } from './servers/manager.js';
import { playit } from './playit.js';
import { isCrossSite } from './security.js';

interface Client {
  ws: WebSocket;
  subs: Set<string>;
  alive: boolean;
  /** Limits for users other than the owner (undefined = the owner, who gets everything). */
  limits?: Pick<Principal, 'scopes' | 'servers'>;
}

/** Protocol pings find browsers that vanished without closing (sleep, network change), so they stop piling up. */
const PING_EVERY_MS = 30_000;

export async function wsRoutes(app: FastifyInstance) {
  const clients = new Set<Client>();

  bus.on('event', (ev: BusEvent) => {
    let payload: string | null = null;
    for (const c of clients) {
      if (c.limits ? !mayReceive(c.limits, ev, c.subs) : ev.type === 'server.log' && !c.subs.has(ev.id)) continue;
      if (c.ws.readyState !== c.ws.OPEN) continue;
      payload ??= JSON.stringify(ev);
      try {
        c.ws.send(payload);
      } catch {
        clients.delete(c);
      }
    }
  });

  const sweep = setInterval(() => {
    for (const c of clients) {
      if (!c.alive) {
        clients.delete(c);
        c.ws.terminate();
        continue;
      }
      c.alive = false;
      try {
        c.ws.ping();
      } catch {
        /* closed */
      }
    }
  }, PING_EVERY_MS);
  sweep.unref();
  app.addHook('onClose', async () => clearInterval(sweep));

  app.get('/ws', { websocket: true }, (socket, req) => {
    // a page on another site must not open this with the user's cookie
    const p = isCrossSite(req.headers, req.host) ? null : principalFor(userFromCookieHeader(req.headers.cookie));
    if (!p) {
      socket.close(4401, 'unauthorized');
      return;
    }
    const limits = p.owner ? undefined : { scopes: p.scopes, servers: p.servers };
    const client: Client = { ws: socket, subs: new Set(), alive: true, limits };
    const may = (scope: string, serverId?: string) => !limits || (limits.scopes.includes(scope) && canSeeServer(limits, serverId));
    socket.on('pong', () => (client.alive = true));
    clients.add(client);
    socket.send(JSON.stringify({ type: 'hello', servers: manager.list().filter((s) => canSeeServer(limits, s.id)), playit: !limits || (limits.scopes.includes('network:read') && !limits.servers) ? playit.status() : null }));
    socket.on('message', (raw) => {
      client.alive = true;
      try {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'subscribe' && typeof msg.id === 'string') {
          client.subs.add(msg.id);
          const inst = manager.instances.get(msg.id);
          if (inst && may('console:read', msg.id)) socket.send(JSON.stringify({ type: 'server.backlog', id: msg.id, lines: inst.logs.slice(-500) }));
        } else if (msg.type === 'unsubscribe' && typeof msg.id === 'string') {
          client.subs.delete(msg.id);
        } else if (msg.type === 'ping') {
          socket.send(JSON.stringify({ type: 'pong' }));
        }
      } catch {
        /* ignore malformed */
      }
    });
    socket.on('close', () => clients.delete(client));
    socket.on('error', () => clients.delete(client));
  });
}
