/**
 * MCP tools that change things: power, console commands, server.properties, backups, players and the Bedrock Bridge.
 * Each needs the same token permission as the matching HTTP route, so a read-only token (the "AI assistant (MCP)"
 * preset) never sees them work. They are marked as not read-only, so MCP clients ask the user before each call.
 */
import { createBackup } from '../backups.js';
import { bus, type BusEvent } from '../events.js';
import { installBridge, bridgeStatus } from '../inventory/bedrock.js';
import { playerAction, type PlayerAction } from '../players.js';
import { HOST_MARK } from '../servers/hostlog.js';
import type { ServerInstance } from '../servers/instance.js';
import { manager } from '../servers/manager.js';
import { updateProperties } from '../servers/properties.js';
import { fmtBytes, HttpError } from '../util.js';
import type { ToolDef } from './protocol.js';
import type { McpContext } from './tools.js';

type Tool = ToolDef<McpContext>;
type ServerLookup = (ctx: McpContext, ref: unknown, scope: string) => ServerInstance;

const SERVER_ARG = { server: { type: 'string', description: 'Server id or name, from list_servers.' } };
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object' as const, properties, required, additionalProperties: false });
const MCP_PLAYER_ACTIONS: PlayerAction[] = ['whitelist-add', 'whitelist-remove', 'op', 'deop', 'kick', 'ban', 'pardon'];

/** Console lines the server prints in the next `ms` milliseconds (to show what a command did). */
export function captureLines(id: string, ms: number): Promise<string[]> {
  return new Promise((resolve) => {
    const lines: string[] = [];
    const on = (ev: BusEvent) => {
      if (ev.type === 'server.log' && ev.id === id) lines.push(ev.line.startsWith(HOST_MARK) ? ev.line.slice(HOST_MARK.length) : ev.line);
    };
    bus.on('event', on);
    setTimeout(() => {
      bus.off('event', on);
      resolve(lines.slice(-50));
    }, ms);
  });
}

/** Wait until the server reaches one of the states, or give up after `ms`. */
function waitForState(inst: ServerInstance, states: string[], ms: number): Promise<boolean> {
  if (states.includes(inst.state)) return Promise.resolve(true);
  return new Promise((resolve) => {
    const on = (ev: BusEvent) => {
      if (ev.type === 'server.state' && ev.id === inst.id && states.includes(ev.state)) done(true);
    };
    const timer = setTimeout(() => done(false), ms);
    const done = (ok: boolean) => {
      clearTimeout(timer);
      bus.off('event', on);
      resolve(ok);
    };
    bus.on('event', on);
  });
}

const status = (i: ServerInstance) => ({ id: i.id, name: i.rec.name, state: i.state, players: i.players.size });

/** The permission each write tool needs (also checked per server when it runs). */
export const WRITE_TOOL_SCOPES: Record<string, string> = {
  start_server: 'servers:power',
  stop_server: 'servers:power',
  restart_server: 'servers:power',
  run_command: 'console:write',
  update_server_properties: 'servers:settings',
  create_backup: 'backups:create',
  manage_player: 'players:manage',
  install_bedrock_bridge: 'content:write'
};

export function writeTools(server: ServerLookup): Tool[] {
  const tools: Tool[] = [
    {
      name: 'start_server',
      title: 'Start a server',
      description: 'Start a stopped server and wait (up to 2 minutes) until it is running. Needs the "Start and stop" permission.',
      inputSchema: obj(SERVER_ARG, ['server']),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      async run(a, ctx) {
        const i = server(ctx, a.server, 'servers:power');
        if (i.isActive) return { ...status(i), note: 'Already running or starting.' };
        await manager.startServer(i.id);
        const ok = await waitForState(i, ['running', 'crashed', 'error'], 120_000);
        return { ...status(i), note: ok ? (i.state === 'running' ? 'Running.' : `Did not start: ${i.state}. Check get_logs.`) : 'Still starting after 2 minutes; check again with list_servers.' };
      },
    },
    {
      name: 'stop_server',
      title: 'Stop a server',
      description: 'Stop a server gracefully (the world is saved; online players are disconnected). Needs the "Start and stop" permission.',
      inputSchema: obj(SERVER_ARG, ['server']),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
      async run(a, ctx) {
        const i = server(ctx, a.server, 'servers:power');
        if (!i.isActive) return { ...status(i), note: 'Already stopped.' };
        const online = i.players.size;
        await i.stop();
        return { ...status(i), note: `Stopped.${online ? ` ${online} player${online === 1 ? ' was' : 's were'} disconnected.` : ''}` };
      },
    },
    {
      name: 'restart_server',
      title: 'Restart a server',
      description: 'Stop and start a server, for example to apply server.properties changes. Online players are disconnected. Waits (up to 2 minutes) until it is running again. Needs the "Start and stop" permission.',
      inputSchema: obj(SERVER_ARG, ['server']),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
      async run(a, ctx) {
        const i = server(ctx, a.server, 'servers:power');
        if (i.isActive) await i.stop();
        await manager.startServer(i.id);
        const ok = await waitForState(i, ['running', 'crashed', 'error'], 120_000);
        return { ...status(i), note: ok ? (i.state === 'running' ? 'Running again.' : `Did not start: ${i.state}. Check get_logs.`) : 'Still starting after 2 minutes; check again with list_servers.' };
      },
    },
    {
      name: 'run_command',
      title: 'Run a console command',
      description:
        'Run a console command on a running server (without the leading slash) and return what the console printed in the next 2 seconds. Commands can do anything an operator can, including op, give and kill. Needs the "Run console commands" permission.',
      inputSchema: obj({ ...SERVER_ARG, command: { type: 'string', description: 'For example "list", "say Restarting in 5 minutes", "kill @e[type=item]".' } }, ['server', 'command']),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
      async run(a, ctx) {
        const i = server(ctx, a.server, 'console:write');
        const cmd = String(a.command ?? '').replace(/^\//, '').trim();
        if (!cmd || cmd.length > 2000 || /[\r\n]/.test(cmd)) throw new HttpError(400, 'command must be one line of up to 2000 characters');
        if (i.state !== 'running') throw new HttpError(409, `The server is ${i.state}, not running`);
        const capture = captureLines(i.id, 2000);
        i.send(cmd);
        return { server: i.rec.name, command: cmd, output: await capture };
      },
    },
    {
      name: 'update_server_properties',
      title: 'Change server.properties',
      description:
        'Change server.properties values, for example {"view-distance": "12"}. Ports, level-name and transport are managed by Blockhost and are refused. Changes take effect at the next restart (restart_server). Returns each change with its old value. Needs the "Change settings" permission.',
      inputSchema: obj({ ...SERVER_ARG, properties: { type: 'object', description: 'Keys and new values; values are written as text.', additionalProperties: { type: ['string', 'number', 'boolean'] } } }, ['server', 'properties']),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      async run(a, ctx) {
        const i = server(ctx, a.server, 'servers:settings');
        if (!a.properties || typeof a.properties !== 'object') throw new HttpError(400, 'properties must be an object');
        const r = await updateProperties(i, a.properties as Record<string, unknown>);
        return { server: i.rec.name, changed: r.changed, skipped: r.skipped, restartNeeded: i.isActive && r.changed.length > 0 };
      },
    },
    {
      name: 'create_backup',
      title: 'Take a backup',
      description: 'Take a backup now (safe while running). scope "world" (default) saves the world; "full" saves the whole server folder. Needs the "Take backups" permission.',
      inputSchema: obj({ ...SERVER_ARG, label: { type: 'string', description: 'Optional name, e.g. "before-settings-change".' }, scope: { type: 'string', enum: ['world', 'full'] } }, ['server']),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      async run(a, ctx) {
        const i = server(ctx, a.server, 'backups:create');
        const meta = await createBackup(i, { label: typeof a.label === 'string' ? a.label : 'MCP', scope: a.scope === 'full' ? 'full' : 'world' });
        i.pushLog(`[Blockhost] Backup "${meta.label}" created (${fmtBytes(meta.bytes)})`);
        return { server: i.rec.name, backup: { id: meta.id, label: meta.label, scope: meta.scope, size: fmtBytes(meta.bytes), createdAt: meta.createdAt } };
      },
    },
    {
      name: 'manage_player',
      title: 'Manage a player',
      description: `Act on a player: ${MCP_PLAYER_ACTIONS.join(', ')}. Needs the "Manage players" permission.`,
      inputSchema: obj({ ...SERVER_ARG, player: { type: 'string', description: 'Player name.' }, action: { type: 'string', enum: MCP_PLAYER_ACTIONS }, reason: { type: 'string', description: 'Optional, for kick and ban.' } }, ['server', 'player', 'action']),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
      async run(a, ctx) {
        const i = server(ctx, a.server, 'players:manage');
        const action = String(a.action) as PlayerAction;
        if (!MCP_PLAYER_ACTIONS.includes(action)) throw new HttpError(400, `action must be one of ${MCP_PLAYER_ACTIONS.join(', ')}`);
        const r = await playerAction(i, action, String(a.player ?? ''), typeof a.reason === 'string' ? a.reason : undefined);
        return { server: i.rec.name, player: a.player, action, message: r.message };
      },
    },
    {
      name: 'install_bedrock_bridge',
      title: 'Install or update the Blockhost Bridge',
      description: 'Bedrock only: install or update the Blockhost Bridge script, which get_tick_health and get_entity_counts need. Takes effect at the next restart. Needs the "Change mods and modpacks" permission.',
      inputSchema: obj(SERVER_ARG, ['server']),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      async run(a, ctx) {
        const i = server(ctx, a.server, 'content:write');
        if (i.rec.edition !== 'bedrock') throw new HttpError(400, 'The Blockhost Bridge is for Bedrock servers only');
        const before = await bridgeStatus(i);
        if (before.installed && !before.outdated) return { server: i.rec.name, bridge: before, note: before.ready ? 'Already installed, current and running.' : 'Already installed and current; it turns on at the next start.' };
        await installBridge(i);
        return { server: i.rec.name, bridge: await bridgeStatus(i), note: i.isActive ? 'Installed. Restart the server (restart_server) to turn it on.' : 'Installed. It turns on when the server starts.' };
      },
    },
  ];
  for (const t of tools) t.available = (ctx) => !ctx.token || ctx.token.scopes.includes(WRITE_TOOL_SCOPES[t.name]);
  return tools;
}
