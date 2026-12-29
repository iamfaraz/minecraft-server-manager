/**
 * Notifications: alerts raised anywhere in Blockhost (raiseAlert in events.ts) are delivered to the channels the admin
 * set up: Discord webhooks, plain JSON webhooks and ntfy topics (phone push without an app account). Channels choose
 * which kinds of alert they get and, optionally, which servers. The last alerts are kept for the web UI.
 *
 * Stored in <data>/notifications.json. Webhook URLs are secrets (anyone with one can post), so the API that returns
 * them is for the logged-in admin only.
 */
import { pushRequest, validSubscription, type PushSubscription } from './webpush.js';
import crypto from 'node:crypto';
import path from 'node:path';
import { config } from './config.js';
import { bus, type Alert, type AlertKind, type BusEvent } from './events.js';
import { HttpError, readJson, writeJson } from './util.js';

export type ChannelKind = 'discord' | 'webhook' | 'ntfy' | 'webpush';

export interface Channel {
  id: string;
  name: string;
  kind: ChannelKind;
  url: string;
  /** For 'webpush': the browser's push subscription (url then holds its endpoint). */
  push?: PushSubscription;
  enabled: boolean;
  /** Alert kinds this channel gets. */
  events: AlertKind[];
  /** Only these servers; absent = all. Alerts not about a server always pass. */
  servers?: string[];
  createdAt: string;
  lastError?: { at: string; message: string };
  lastSentAt?: string;
}

export interface AlertKindInfo {
  kind: AlertKind;
  group: string;
  label: string;
  description: string;
  /** Ticked for a new channel. */
  default: boolean;
}

export const ALERT_KINDS: AlertKindInfo[] = [
  { kind: 'server.crashed', group: 'Servers', label: 'Crashed', description: 'A server stopped without being asked to.', default: true },
  { kind: 'server.oom', group: 'Servers', label: 'Out of memory', description: 'A server was killed for using too much memory.', default: true },
  { kind: 'server.started', group: 'Servers', label: 'Started', description: 'A server finished starting and players can join.', default: false },
  { kind: 'server.stopped', group: 'Servers', label: 'Stopped', description: 'A server was stopped.', default: false },
  { kind: 'lag.detected', group: 'Performance', label: 'Lag', description: 'A server could not keep up its tick rate for a while.', default: true },
  { kind: 'lag.recovered', group: 'Performance', label: 'Lag over', description: 'A server is keeping up again after lag.', default: false },
  { kind: 'player.joined', group: 'Players', label: 'Player joined', description: 'Someone joined a server.', default: false },
  { kind: 'player.left', group: 'Players', label: 'Player left', description: 'Someone left a server.', default: false },
  { kind: 'backup.completed', group: 'Backups', label: 'Backup done', description: 'A scheduled backup finished.', default: false },
  { kind: 'backup.failed', group: 'Backups', label: 'Backup failed', description: 'A backup could not be made or uploaded.', default: true },
  { kind: 'update.available', group: 'Updates', label: 'Update available', description: 'A newer server version or build is out.', default: false },
  { kind: 'schedule.ran', group: 'Schedule', label: 'Task ran', description: 'A scheduled task (restart, command, announcement) ran.', default: false },
  { kind: 'schedule.failed', group: 'Schedule', label: 'Task failed', description: 'A scheduled task could not run.', default: true },
];
const KIND_SET = new Set<string>([...ALERT_KINDS.map((k) => k.kind), 'test']);

export interface ChannelInput {
  name?: string;
  kind?: ChannelKind;
  url?: string;
  push?: PushSubscription;
  enabled?: boolean;
  events?: string[];
  servers?: string[] | null;
}

const RECENT = 300;
const COLORS: Record<Alert['level'], number> = { info: 0x3b82f6, warning: 0xf59e0b, error: 0xef4444 };
const NTFY_PRIORITY: Record<Alert['level'], string> = { info: 'default', warning: 'high', error: 'urgent' };

type Fetch = typeof fetch;

export class Notifier {
  private channels: Channel[] = [];
  private recent: Alert[] = [];
  private loaded = false;
  /** One delivery chain per channel, so each channel gets its alerts in order and is not flooded. */
  private chains = new Map<string, Promise<void>>();
  private saveTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly file: string,
    private readonly fetchImpl: Fetch = fetch,
    private readonly spacingMs = 400,
  ) {}

  async load(): Promise<void> {
    if (this.loaded) return;
    const data = await readJson<{ channels?: Channel[]; recent?: Alert[] }>(this.file, {});
    this.channels = data.channels ?? [];
    this.recent = data.recent ?? [];
    this.loaded = true;
  }

  /** Listen to the bus. Called once at startup. */
  attach(): void {
    bus.on('event', (ev: BusEvent) => {
      if (ev.type === 'alert') void this.handle(ev.alert);
    });
  }

  list(): Channel[] {
    return this.channels.map((c) => ({ ...c }));
  }

  recentAlerts(limit = 100, serverId?: string): Alert[] {
    const all = serverId ? this.recent.filter((a) => a.serverId === serverId) : this.recent;
    return all.slice(-limit).reverse();
  }

  async create(input: ChannelInput): Promise<Channel> {
    const c: Channel = {
      id: crypto.randomBytes(6).toString('hex'),
      name: '',
      kind: 'discord',
      url: '',
      enabled: true,
      events: ALERT_KINDS.filter((k) => k.default).map((k) => k.kind),
      createdAt: new Date().toISOString(),
    };
    this.apply(c, input, true);
    this.channels.push(c);
    await this.saveNow();
    return { ...c };
  }

  async update(id: string, input: ChannelInput): Promise<Channel> {
    const c = this.get(id);
    this.apply(c, input, false);
    await this.saveNow();
    return { ...c };
  }

  async remove(id: string): Promise<void> {
    this.get(id);
    this.channels = this.channels.filter((c) => c.id !== id);
    await this.saveNow();
  }

  /** Send a test alert to one channel now, and report whether it arrived. */
  async test(id: string): Promise<{ ok: boolean; error?: string }> {
    const c = this.get(id);
    const alert: Alert = { id: `test-${Date.now()}`, kind: 'test', level: 'info', title: 'Blockhost test notification', message: `Notifications for "${c.name}" are working.`, at: new Date().toISOString() };
    try {
      await this.deliver(c, alert);
      c.lastSentAt = alert.at;
      delete c.lastError;
      await this.saveNow();
      return { ok: true };
    } catch (e) {
      c.lastError = { at: alert.at, message: (e as Error).message };
      await this.saveNow();
      return { ok: false, error: (e as Error).message };
    }
  }

  private get(id: string): Channel {
    const c = this.channels.find((x) => x.id === id);
    if (!c) throw new HttpError(404, 'No such notification channel');
    return c;
  }

  private apply(c: Channel, input: ChannelInput, creating: boolean): void {
    if (input.kind !== undefined) {
      if (!['discord', 'webhook', 'ntfy', 'webpush'].includes(input.kind)) throw new HttpError(400, 'kind must be discord, webhook, ntfy or webpush');
      c.kind = input.kind;
    }
    if (c.kind === 'webpush') {
      if (input.push !== undefined) {
        if (!validSubscription(input.push)) throw new HttpError(400, 'That browser did not give a usable push subscription');
        c.push = { endpoint: input.push.endpoint, keys: { p256dh: input.push.keys.p256dh, auth: input.push.keys.auth } };
        c.url = c.push.endpoint;
      }
      if (!c.push) throw new HttpError(400, 'Turn on push from the browser that should get the notifications');
    } else {
      delete c.push;
      if (input.url !== undefined) c.url = input.url.trim();
      if (creating || input.url !== undefined || input.kind !== undefined) validateUrl(c.kind, c.url);
    }
    if (input.name !== undefined) c.name = input.name.trim().slice(0, 60);
    if (!c.name) c.name = c.kind === 'discord' ? 'Discord' : c.kind === 'ntfy' ? 'ntfy' : c.kind === 'webpush' ? 'This browser' : 'Webhook';
    if (input.enabled !== undefined) c.enabled = !!input.enabled;
    if (input.events !== undefined) {
      const bad = input.events.filter((e) => !KIND_SET.has(e));
      if (bad.length) throw new HttpError(400, `Unknown alert kinds: ${bad.join(', ')}`);
      c.events = [...new Set(input.events)] as AlertKind[];
    }
    if (input.servers !== undefined) {
      if (input.servers === null || !input.servers.length) delete c.servers;
      else c.servers = [...new Set(input.servers)];
    }
  }

  private wants(c: Channel, a: Alert): boolean {
    if (!c.enabled || !c.events.includes(a.kind)) return false;
    if (c.servers && a.serverId && !c.servers.includes(a.serverId)) return false;
    return true;
  }

  private async handle(a: Alert): Promise<void> {
    this.recent.push(a);
    if (this.recent.length > RECENT) this.recent.splice(0, this.recent.length - RECENT);
    this.saveSoon();
    for (const c of this.channels) {
      if (!this.wants(c, a)) continue;
      const prev = this.chains.get(c.id) ?? Promise.resolve();
      const next = prev.then(async () => {
        try {
          await this.deliver(c, a);
          c.lastSentAt = a.at;
          delete c.lastError;
        } catch (e) {
          c.lastError = { at: new Date().toISOString(), message: (e as Error).message };
        }
        this.saveSoon();
        await new Promise((r) => setTimeout(r, this.spacingMs));
      });
      this.chains.set(c.id, next);
    }
  }

  /** Post one alert, retrying once on a rate limit or a server error. */
  private async deliver(c: Channel, a: Alert): Promise<void> {
    const req = c.kind === 'webpush' ? await pushRequest(c.push!, pushPayload(a), a.level === 'info' ? 'normal' : 'high') : buildRequest(c, a);
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await this.fetchImpl(req.url, { method: 'POST', headers: req.headers, body: req.body, signal: AbortSignal.timeout(10_000) });
      if (res.ok) return;
      if ((res.status === 429 || res.status >= 500) && attempt === 0) {
        const retry = Number(res.headers.get('retry-after'));
        await new Promise((r) => setTimeout(r, Math.min(Number.isFinite(retry) && retry > 0 ? retry * 1000 : 2000, 10_000)));
        continue;
      }
      if (c.kind === 'webpush' && (res.status === 404 || res.status === 410)) {
        c.enabled = false; // the browser unsubscribed or the subscription expired
        throw new Error('This browser is no longer subscribed: turn push on again from it');
      }
      const text = (await res.text().catch(() => '')).slice(0, 200);
      throw new Error(`HTTP ${res.status}${text ? `: ${text}` : ''}`);
    }
  }

  private saveSoon(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => void this.saveNow().catch(() => {}), 3000);
    this.saveTimer.unref();
  }

  private async saveNow(): Promise<void> {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    await writeJson(this.file, { channels: this.channels, recent: this.recent });
  }

  async flush(): Promise<void> {
    if (this.saveTimer) await this.saveNow();
  }
}

function validateUrl(kind: ChannelKind, url: string): void {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new HttpError(400, 'Enter the full URL, starting with https://');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new HttpError(400, 'The URL must start with https:// or http://');
  if (kind === 'discord' && !/^(ptb\.|canary\.)?discord(app)?\.com$/.test(u.hostname)) throw new HttpError(400, 'A Discord webhook URL starts with https://discord.com/api/webhooks/');
  if (kind === 'discord' && !u.pathname.startsWith('/api/webhooks/')) throw new HttpError(400, 'A Discord webhook URL starts with https://discord.com/api/webhooks/');
  if (kind === 'ntfy' && u.pathname.split('/').filter(Boolean).length !== 1) throw new HttpError(400, 'An ntfy URL is the server and topic, like https://ntfy.sh/my-blockhost-alerts');
}

/** What the service worker shows for an alert. */
export function pushPayload(a: Alert) {
  return { title: a.serverName ? `${a.serverName}: ${a.title}` : a.title, body: a.message, tag: `${a.serverId ?? 'blockhost'}-${a.kind}`, url: a.serverId ? `/servers/${a.serverId}` : '/notifications', level: a.level };
}

/** The HTTP request that delivers an alert to a channel (exported for tests). */
export function buildRequest(c: Pick<Channel, 'kind' | 'url'>, a: Alert): { url: string; headers: Record<string, string>; body: string } {
  const subject = a.serverName ? `${a.serverName}: ${a.title}` : a.title;
  if (c.kind === 'discord') {
    const embed = {
      title: subject.slice(0, 256),
      description: a.message.slice(0, 4000),
      color: COLORS[a.level],
      timestamp: a.at,
      fields: Object.entries(a.fields ?? {})
        .slice(0, 25)
        .map(([name, value]) => ({ name: name.slice(0, 256), value: (value || '—').slice(0, 1024), inline: value.length < 40 })),
      footer: { text: 'Blockhost' },
    };
    return { url: c.url, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'Blockhost', embeds: [embed], allowed_mentions: { parse: [] } }) };
  }
  if (c.kind === 'ntfy') {
    const lines = [a.message, ...Object.entries(a.fields ?? {}).map(([k, v]) => `${k}: ${v}`)];
    // ntfy takes the title and priority as headers; header values must be plain ASCII.
    const ascii = (s: string) => s.replace(/[^\x20-\x7e]/g, '?');
    return { url: c.url, headers: { 'Content-Type': 'text/plain; charset=utf-8', Title: ascii(subject).slice(0, 200), Priority: NTFY_PRIORITY[a.level], Tags: a.kind.replace('.', '_') }, body: lines.join('\n') };
  }
  return {
    url: c.url,
    headers: { 'Content-Type': 'application/json', 'User-Agent': 'Blockhost' },
    body: JSON.stringify({ event: a.kind, level: a.level, title: a.title, message: a.message, server: a.serverId ? { id: a.serverId, name: a.serverName } : null, fields: a.fields ?? {}, at: a.at, id: a.id }),
  };
}

export const notifier = new Notifier(path.join(config.dataDir, 'notifications.json'));
