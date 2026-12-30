/**
 * Discord chat bridge: one Discord bot (its token set once by the owner) relays chat between each server and the
 * Discord channel chosen for it. Game to Discord: Java chat lines from the console, and joins, leaves, starts and
 * stops on both editions (Bedrock does not print chat to its console). Discord to game: messages in the channel are
 * shown in game with tellraw.
 *
 * The Discord side is a minimal gateway client (hello, heartbeat, identify, MESSAGE_CREATE) plus the REST call that
 * posts messages. The bot needs the Message Content intent turned on in the Discord developer portal.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { bus, type BusEvent } from './events.js';
import type { ServerInstance } from './servers/instance.js';
import { HttpError, readJson } from './util.js';

const API = 'https://discord.com/api/v10';
const GATEWAY = 'wss://gateway.discord.gg/?v=10&encoding=json';
const INTENTS = (1 << 0) | (1 << 9) | (1 << 15); // GUILDS, GUILD_MESSAGES, MESSAGE_CONTENT

export type BotState = 'off' | 'connecting' | 'ready' | 'error';

/** Java chat in the console: "[Server thread/INFO]: <Steve> hi", optionally "[Not Secure] <Steve> hi". */
export function parseJavaChat(line: string): { player: string; text: string } | null {
  const m = /\]:\s+(?:\[Not Secure\]\s+)?<([A-Za-z0-9_.\- ]{1,32})>\s(.*)$/.exec(line);
  return m ? { player: m[1], text: m[2] } : null;
}

/** Text from Discord, made safe for one line of game chat. */
export function cleanForGame(s: string): string {
  return s
    .replace(/<a?:(\w+):\d+>/g, ':$1:') // custom emoji
    .replace(/<@!?\d+>/g, '@user')
    .replace(/<#\d+>/g, '#channel')
    .replace(/§/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 256);
}

/** Text from the game, made safe for Discord (no mentions, no markdown surprises). */
export function cleanForDiscord(s: string): string {
  return s.replace(/§./g, '').replace(/([*_`~|>\\])/g, '\\$1').replace(/@/g, '@\u200b').slice(0, 1800);
}

/** The console command that shows a Discord message to everyone in game. */
export function tellraw(edition: 'java' | 'bedrock', author: string, text: string): string {
  if (edition === 'java') return `tellraw @a ${JSON.stringify(['', { text: '[Discord] ', color: 'blue' }, { text: `${author}: `, color: 'aqua' }, { text }])}`;
  return `tellraw @a ${JSON.stringify({ rawtext: [{ text: `§9[Discord]§b ${author}:§r ${text}` }] })}`;
}

interface Stored {
  token?: string;
}

export class ChatBridge {
  state: BotState = 'off';
  error: string | null = null;
  botName: string | null = null;
  private token: string | null = null;
  private ws: WebSocket | null = null;
  private heartbeat: NodeJS.Timeout | null = null;
  private seq: number | null = null;
  private retry = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private outbox = new Map<string, { lines: string[]; timer: NodeJS.Timeout | null }>();
  private readonly file: string;

  constructor(
    dataDir: string,
    private readonly servers: () => ServerInstance[],
  ) {
    this.file = path.join(dataDir, 'discord.json');
  }

  async load(): Promise<void> {
    this.token = (await readJson<Stored>(this.file, {})).token ?? null;
    bus.on('event', (ev: BusEvent) => this.onBus(ev));
    if (this.token && this.wanted()) this.connect();
  }

  status() {
    return { configured: !!this.token, state: this.state, error: this.error, bot: this.botName };
  }

  async setToken(token: string): Promise<void> {
    const t = token.trim();
    if (t && !/^[A-Za-z0-9._-]{50,100}$/.test(t)) throw new HttpError(400, 'That does not look like a Discord bot token');
    await fsp.mkdir(path.dirname(this.file), { recursive: true });
    await fsp.writeFile(this.file, JSON.stringify(t ? { token: t } : {}), { mode: 0o600 });
    this.token = t || null;
    this.disconnect();
    if (this.token) this.connect();
  }

  /** Re-check after a server's chat settings change. */
  refresh(): void {
    if (this.token && this.wanted() && !this.ws) this.connect();
  }

  stop(): void {
    this.disconnect();
  }

  private wanted(): boolean {
    return this.servers().some((s) => s.rec.chatBridge?.enabled && s.rec.chatBridge.channelId);
  }

  /* ------------------------------ gateway ------------------------------ */

  private connect(): void {
    if (!this.token || this.ws) return;
    const WS = (globalThis as { WebSocket?: typeof WebSocket }).WebSocket;
    if (!WS) {
      this.state = 'error';
      this.error = 'This Node.js has no WebSocket client';
      return;
    }
    this.state = 'connecting';
    const ws = new WS(GATEWAY);
    this.ws = ws;
    ws.onmessage = (m) => this.onGateway(JSON.parse(String(m.data)));
    ws.onclose = (e) => {
      if (this.ws !== ws) return;
      this.cleanupSocket();
      // 4004: bad token; 4014: intent not allowed. Retrying will not help.
      if (e.code === 4004 || e.code === 4014) {
        this.state = 'error';
        this.error = e.code === 4004 ? 'Discord rejected the bot token' : 'Turn on the Message Content intent for the bot in the Discord developer portal';
        return;
      }
      this.state = 'connecting';
      const delay = Math.min(60_000, 2000 * 2 ** this.retry++);
      this.reconnectTimer = setTimeout(() => this.connect(), delay);
    };
    ws.onerror = () => {
      /* close follows */
    };
  }

  private cleanupSocket(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
    this.ws = null;
  }

  private disconnect(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    const ws = this.ws;
    this.cleanupSocket();
    try {
      ws?.close(1000);
    } catch {
      /* already closed */
    }
    this.state = 'off';
    this.botName = null;
  }

  private send(op: number, d: unknown): void {
    this.ws?.send(JSON.stringify({ op, d }));
  }

  private onGateway(p: { op: number; d: any; s: number | null; t: string | null }): void {
    if (p.s !== null && p.s !== undefined) this.seq = p.s;
    switch (p.op) {
      case 10: // hello
        this.heartbeat = setInterval(() => this.send(1, this.seq), p.d.heartbeat_interval);
        this.send(2, { token: this.token, intents: INTENTS, properties: { os: 'linux', browser: 'blockhost', device: 'blockhost' } });
        break;
      case 1:
        this.send(1, this.seq);
        break;
      case 7: // reconnect
      case 9: // invalid session
        this.ws?.close(4000);
        break;
      case 0:
        if (p.t === 'READY') {
          this.state = 'ready';
          this.error = null;
          this.retry = 0;
          this.botName = p.d.user?.username ?? null;
        } else if (p.t === 'MESSAGE_CREATE') this.fromDiscord(p.d);
        break;
    }
  }

  private fromDiscord(m: { channel_id: string; content: string; author: { bot?: boolean; username: string; global_name?: string }; member?: { nick?: string }; attachments?: unknown[] }): void {
    if (m.author?.bot) return;
    const text = cleanForGame(m.content || (m.attachments?.length ? '[attachment]' : ''));
    if (!text) return;
    const author = cleanForGame(m.member?.nick || m.author.global_name || m.author.username).slice(0, 32);
    for (const inst of this.servers()) {
      const c = inst.rec.chatBridge;
      if (!c?.enabled || c.channelId !== m.channel_id || inst.state !== 'running') continue;
      try {
        inst.sendSilent(tellraw(inst.rec.edition, author, text));
        inst.pushLog(`[Discord] ${author}: ${text}`);
      } catch {
        /* server went away */
      }
    }
  }

  /* ------------------------------ game side ------------------------------ */

  private onBus(ev: BusEvent): void {
    if (!this.token) return;
    if (ev.type === 'server.log') {
      const inst = this.servers().find((s) => s.id === ev.id);
      if (!inst?.rec.chatBridge?.enabled || inst.rec.edition !== 'java') return;
      const chat = parseJavaChat(ev.line);
      if (chat) this.post(inst, `**${cleanForDiscord(chat.player)}**: ${cleanForDiscord(chat.text)}`);
    } else if (ev.type === 'alert' && ev.alert.serverId) {
      const inst = this.servers().find((s) => s.id === ev.alert.serverId);
      const c = inst?.rec.chatBridge;
      if (!inst || !c?.enabled) return;
      const a = ev.alert;
      const player = a.fields?.Player ? cleanForDiscord(String(a.fields.Player)) : '';
      if (c.joins && a.kind === 'player.joined') this.post(inst, `➡️ ${player} joined`);
      else if (c.joins && a.kind === 'player.left') this.post(inst, `⬅️ ${player} left`);
      else if (a.kind === 'server.started') this.post(inst, '🟢 Server is up');
      else if (a.kind === 'server.stopped') this.post(inst, '🔴 Server stopped');
      else if (a.kind === 'server.crashed') this.post(inst, '💥 Server crashed');
    }
  }

  /** Queue a line for the server's channel; lines within a second go out as one message (Discord rate limits). */
  private post(inst: ServerInstance, line: string): void {
    const channel = inst.rec.chatBridge!.channelId;
    const box = this.outbox.get(channel) ?? { lines: [], timer: null };
    this.outbox.set(channel, box);
    box.lines.push(line);
    if (!box.timer) box.timer = setTimeout(() => void this.flush(channel), 1000);
  }

  private async flush(channel: string): Promise<void> {
    const box = this.outbox.get(channel);
    if (!box) return;
    box.timer = null;
    const lines = box.lines.splice(0, 20);
    if (!lines.length) return;
    try {
      await this.rest(`/channels/${channel}/messages`, { content: lines.join('\n').slice(0, 2000), allowed_mentions: { parse: [] } });
    } catch (e) {
      this.error = (e as Error).message;
    }
    if (box.lines.length && !box.timer) box.timer = setTimeout(() => void this.flush(channel), 1500);
  }

  private async rest(route: string, body: unknown): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await fetch(`${API}${route}`, { method: 'POST', headers: { authorization: `Bot ${this.token}`, 'content-type': 'application/json', 'user-agent': 'DiscordBot (blockhost, 1)' }, body: JSON.stringify(body) });
      if (res.ok) return;
      if (res.status === 429) {
        const j = (await res.json().catch(() => ({}))) as { retry_after?: number };
        await new Promise((r) => setTimeout(r, Math.min(10_000, (j.retry_after ?? 1) * 1000)));
        continue;
      }
      const text = await res.text().catch(() => '');
      throw new Error(res.status === 403 ? 'The bot may not post in that channel (check its permissions)' : res.status === 404 ? 'Discord channel not found' : `Discord answered ${res.status}: ${text.slice(0, 120)}`);
    }
  }

  /** Post a test message to a channel (from the settings page). */
  async test(channelId: string): Promise<void> {
    if (!this.token) throw new HttpError(400, 'Set the bot token first (Notifications page)');
    if (!/^\d{15,25}$/.test(channelId)) throw new HttpError(400, 'Channel ids are long numbers: right-click the channel in Discord, Copy Channel ID');
    try {
      await this.rest(`/channels/${channelId}/messages`, { content: '✅ Blockhost chat bridge connected to this channel.', allowed_mentions: { parse: [] } });
    } catch (e) {
      throw new HttpError(502, (e as Error).message);
    }
  }
}

let instance: ChatBridge | null = null;
export function chatBridge(): ChatBridge {
  if (!instance) throw new Error('chat bridge not started');
  return instance;
}
export function startChatBridge(servers: () => ServerInstance[]): ChatBridge {
  instance = new ChatBridge(config.dataDir, servers);
  return instance;
}
