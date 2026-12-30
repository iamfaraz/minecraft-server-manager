/**
 * Audit log: who changed what, when, and how (web session, access token or MCP). Every request that changes
 * something (POST, PUT, PATCH, DELETE under /api) is recorded once its response is sent, plus logins and MCP tool
 * calls that make changes. Appended to <data>/audit.jsonl; the newest entries are kept in memory for the UI.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { config } from './config.js';

export interface AuditEntry {
  at: string;
  actor: string;
  via: 'session' | 'token' | 'mcp' | 'system';
  action: string;
  method: string;
  route: string;
  path: string;
  status: number;
  serverId?: string;
  serverName?: string;
  ip?: string;
  detail?: string;
}

const KEEP = 2000;
const MAX_FILE_BYTES = 20 * 1024 * 1024;

/** Plain-language names for the routes people care about; others show as method + path. */
const ACTIONS: Record<string, string> = {
  'POST /api/servers': 'Created a server',
  'DELETE /api/servers/:id': 'Deleted a server',
  'PATCH /api/servers/:id': 'Changed server settings',
  'POST /api/servers/:id/start': 'Started the server',
  'POST /api/servers/:id/stop': 'Stopped the server',
  'POST /api/servers/:id/restart': 'Restarted the server',
  'POST /api/servers/:id/kill': 'Force-killed the server',
  'POST /api/servers/:id/command': 'Ran a console command',
  'PUT /api/servers/:id/properties': 'Changed server.properties',
  'POST /api/servers/:id/version': 'Changed the version',
  'POST /api/servers/:id/reinstall': 'Reinstalled the server',
  'POST /api/servers/:id/updates/apply': 'Applied a server update',
  'POST /api/servers/:id/players/action': 'Managed a player',
  'POST /api/servers/:id/inventory/:player': 'Edited an inventory',
  'POST /api/servers/:id/world': 'Changed the world (time, weather, rules)',
  'POST /api/servers/:id/backups': 'Took a backup',
  'POST /api/servers/:id/backups/:bid/restore': 'Restored a backup',
  'POST /api/servers/:id/backups/:bid/restore-files': 'Restored files from a backup',
  'POST /api/servers/:id/backups/:bid/upload': 'Copied a backup off-site',
  'POST /api/servers/:id/backups/offsite/:bid/fetch': 'Downloaded an off-site backup',
  'PUT /api/offsite': 'Changed off-site backup settings',
  'PUT /api/servers/:id/public': 'Changed the public status page',
  'PUT /api/servers/:id/chat-bridge': 'Changed the Discord chat bridge',
  'POST /api/servers/:id/map/bluemap': 'Installed BlueMap',
  'POST /api/servers/:id/clone': 'Cloned the server',
  'POST /api/servers/:id/template': 'Saved the server as a template',
  'POST /api/templates/:tid/create': 'Created a server from a template',
  'DELETE /api/templates/:tid': 'Deleted a template',
  'POST /api/servers/:id/world-tools/clear-items': 'Cleared dropped items',
  'POST /api/servers/:id/world-tools/ticking-areas': 'Added a ticking area',
  'DELETE /api/servers/:id/world-tools/ticking-areas/:name': 'Removed a ticking area',
  'POST /api/servers/:id/pregen/install': 'Installed Chunky',
  'POST /api/servers/:id/pregen/start': 'Started world pre-generation',
  'PUT /api/discord': 'Changed the Discord bot token',
  'PUT /api/offsite/config': 'Changed the rclone config',
  'DELETE /api/servers/:id/backups/:bid': 'Deleted a backup',
  'DELETE /api/servers/:id/backups': 'Deleted all backups',
  'PUT /api/servers/:id/files/content': 'Edited a file',
  'POST /api/servers/:id/files/upload': 'Uploaded a file',
  'POST /api/servers/:id/files/delete': 'Deleted files',
  'POST /api/servers/:id/files/rename': 'Renamed a file',
  'POST /api/servers/:id/addons/install': 'Installed an add-on',
  'POST /api/servers/:id/addons/upload': 'Uploaded an add-on',
  'POST /api/servers/:id/addons/toggle': 'Turned an add-on on or off',
  'DELETE /api/servers/:id/addons': 'Removed an add-on',
  'POST /api/servers/:id/inventory/bridge': 'Installed the Blockhost Bridge',
  'PUT /api/servers/:id/schedule': 'Changed scheduled tasks or auto-stop',
  'POST /api/servers/:id/schedule/:tid/run': 'Ran a scheduled task now',
  'POST /api/tokens': 'Created an access token',
  'DELETE /api/tokens/:id': 'Revoked an access token',
  'POST /api/users': 'Added a user',
  'PUT /api/users/:uid': 'Changed a user',
  'DELETE /api/users/:uid': 'Removed a user',
  'POST /api/notifications/channels': 'Added a notification channel',
  'PUT /api/notifications/channels/:cid': 'Changed a notification channel',
  'DELETE /api/notifications/channels/:cid': 'Removed a notification channel',
  'POST /api/auth/password': 'Changed their password',
  'POST /api/auth/2fa/confirm': 'Turned on 2FA',
  'POST /api/auth/2fa/disable': 'Turned off 2FA',
  'POST /api/playit/enable': 'Turned on remote play',
  'POST /api/playit/disable': 'Turned off remote play',
};

/** Routes that change nothing worth keeping (logins are recorded separately with their outcome). */
const SKIP = new Set(['POST /api/auth/login', 'POST /api/auth/login/2fa', 'POST /api/auth/logout', 'POST /api/auth/setup', 'POST /api/mcp', 'POST /api/notifications/channels/:cid/test', 'POST /api/auth/2fa/setup']);

export function actionFor(method: string, route: string): string {
  return ACTIONS[`${method} ${route}`] ?? `${method} ${route.replace(/^\/api/, '')}`;
}

export class AuditLog {
  private entries: AuditEntry[] = [];
  private stream: fs.WriteStream | null = null;

  /** Looks up a server name for entries that only have its id (set at startup). */
  resolveName: (id: string) => string | undefined = () => undefined;

  constructor(private readonly file: string) {}

  async load(): Promise<void> {
    try {
      const stat = await fsp.stat(this.file);
      if (stat.size > MAX_FILE_BYTES) await fsp.rename(this.file, `${this.file}.1`); // keep one old file
    } catch {
      /* no log yet */
    }
    try {
      const text = await fsp.readFile(this.file, 'utf8');
      this.entries = text
        .split('\n')
        .filter(Boolean)
        .slice(-KEEP)
        .map((l) => {
          try {
            return JSON.parse(l) as AuditEntry;
          } catch {
            return null;
          }
        })
        .filter((e): e is AuditEntry => !!e);
    } catch {
      this.entries = [];
    }
  }

  record(e: Omit<AuditEntry, 'at'> & { at?: string }): AuditEntry {
    const entry: AuditEntry = { at: new Date().toISOString(), ...e };
    if (entry.serverId && !entry.serverName) entry.serverName = this.resolveName(entry.serverId);
    this.entries.push(entry);
    if (this.entries.length > KEEP) this.entries.splice(0, this.entries.length - KEEP);
    try {
      this.stream ??= fs.createWriteStream(this.file, { flags: 'a' });
      this.stream.write(`${JSON.stringify(entry)}\n`);
    } catch {
      /* the in-memory copy still shows it */
    }
    return entry;
  }

  list(filter: { serverId?: string; actor?: string; limit?: number; before?: string } = {}): AuditEntry[] {
    let out = this.entries;
    if (filter.serverId) out = out.filter((e) => e.serverId === filter.serverId);
    if (filter.actor) out = out.filter((e) => e.actor === filter.actor);
    if (filter.before) out = out.filter((e) => e.at < filter.before!);
    return out.slice(-(filter.limit ?? 200)).reverse();
  }

  async close(): Promise<void> {
    await new Promise<void>((r) => (this.stream ? this.stream.end(r) : r()));
    this.stream = null;
  }
}

export const audit = new AuditLog(path.join(config.dataDir, 'audit.jsonl'));

/** Who made a request: the session user, or the token's name. */
function actorOf(req: FastifyRequest): { actor: string; via: AuditEntry['via'] } | null {
  const token = (req as any).apiToken as { name: string } | undefined;
  if (token) return { actor: token.name, via: 'token' };
  const user = (req as any).user as string | undefined;
  return user ? { actor: user, via: 'session' } : null;
}

/** Record every changing request once its response is sent. */
export function registerAudit(app: FastifyInstance, log: AuditLog = audit): void {
  app.addHook('onResponse', async (req, reply) => {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return;
    const route = req.routeOptions.url;
    if (!route || !route.startsWith('/api/') || SKIP.has(`${req.method} ${route}`)) return;
    const who = actorOf(req);
    if (!who) return; // refused before anyone was identified
    const params = req.params as Record<string, string> | undefined;
    let detail: string | undefined;
    const body = req.body as Record<string, unknown> | undefined;
    if (route === '/api/servers/:id/command' && typeof body?.command === 'string') detail = body.command.slice(0, 200);
    else if (route === '/api/servers/:id/players/action' && body) detail = `${body.action} ${body.name}`;
    else if (route === '/api/servers/:id/properties' && body?.properties && typeof body.properties === 'object') detail = Object.keys(body.properties as object).join(', ').slice(0, 200);
    log.record({ ...who, action: actionFor(req.method, route), method: req.method, route, path: req.url.split('?')[0], status: reply.statusCode, serverId: route.startsWith('/api/servers/:id') || route.startsWith('/api/v1/servers/:id') ? params?.id : undefined, ip: req.ip, detail });
  });
}
