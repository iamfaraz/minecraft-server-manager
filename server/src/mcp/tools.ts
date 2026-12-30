/**
 * The MCP tools: views of servers for an AI assistant to monitor them and find what to optimize, and (writeTools.ts)
 * tools that act on them. Each tool needs one of the existing token permissions, checked per server exactly like the
 * HTTP API; write tools a token has no permission for are not listed.
 */
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { listAddons, listPacks } from '../addons.js';
import { authorize, canSeeServer, type StoredToken } from '../api/tokens.js';
import { config } from '../config.js';
import { bridgePerf, bridgeStatus, deviceSupport, fillMissingDevices } from '../inventory/bedrock.js';
import { describeDevice, MEMORY_TIERS } from '../servers/device.js';
import { HOST_MARK } from '../servers/hostlog.js';
import type { ServerInstance } from '../servers/instance.js';
import { issueSummary, issuesFor, matchIssues, WARNING_LINE } from '../servers/logscan.js';
import { manager } from '../servers/manager.js';
import { sampleThreads } from '../servers/threads.js';
import { measureTicks, tickQueryPlan } from '../servers/ticks.js';
import type { StatsSample } from '../servers/types.js';
import { notFound, PropertiesFile } from '../util.js';
import type { PromptDef, ToolDef } from './protocol.js';
import { writeTools } from './writeTools.js';

export interface McpContext {
  /** The access token making the call; absent only in tests that call tools directly. */
  token?: StoredToken;
}

type Tool = ToolDef<McpContext>;

const need = (ctx: McpContext, scope: string, serverId?: string) => {
  if (ctx.token) authorize(ctx.token, scope, serverId);
};
const may = (ctx: McpContext, scope: string) => !ctx.token || ctx.token.scopes.includes(scope);

/** A server by id or (case-insensitive) name, checked against the token's permission and server limit. */
function server(ctx: McpContext, ref: unknown, scope: string): ServerInstance {
  const key = String(ref ?? '').trim();
  const byId = manager.instances.get(key);
  const inst = byId ?? [...manager.instances.values()].find((i) => i.rec.name.toLowerCase() === key.toLowerCase() && canSeeServer(ctx.token, i.id));
  if (!inst || !canSeeServer(ctx.token, inst.id)) throw notFound(`No server "${key}". Call list_servers for the ids.`);
  need(ctx, scope, inst.id);
  return inst;
}

const SERVER_ARG = { server: { type: 'string', description: 'Server id or name, from list_servers.' } };
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object' as const, properties, required, additionalProperties: false });
const int = (v: unknown, def: number, min: number, max: number) => Math.max(min, Math.min(max, Math.round(Number(v ?? def)) || def));
const r1 = (n: number) => Math.round(n * 10) / 10;
const uptimeSec = (i: ServerInstance) => (i.isActive && i.startedAt ? Math.round((Date.now() - i.startedAt.getTime()) / 1000) : null);

function agg(values: number[]) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return { avg: r1(values.reduce((a, b) => a + b, 0) / values.length), min: sorted[0], p95: sorted[Math.min(sorted.length - 1, Math.floor(0.95 * sorted.length))], max: sorted[sorted.length - 1] };
}

function statsWindow(samples: StatsSample[]) {
  return {
    samples: samples.length,
    minutes: samples.length > 1 ? r1((samples[samples.length - 1].t - samples[0].t) / 60000) : 0,
    cpuPercent: agg(samples.map((s) => s.cpu)),
    memoryMb: agg(samples.map((s) => s.memMb)),
    players: agg(samples.map((s) => s.players)),
    pingMs: agg(samples.map((s) => s.latencyMs).filter((x): x is number => x !== null)),
  };
}

const SECRET_KEY = /pass(word)?|secret|token|private[-_.]?key/i;
const redact = (props: Record<string, string>) => Object.fromEntries(Object.entries(props).map(([k, v]) => [k, SECRET_KEY.test(k) && v ? '(hidden)' : v]));

/** Config files that hold most performance settings on Java servers. */
const PERF_FILES = [
  'bukkit.yml',
  'spigot.yml',
  'config/paper-global.yml',
  'config/paper-world-defaults.yml',
  'paper.yml',
  'purpur.yml',
  'pufferfish.yml',
  'config/forge-server.toml',
  'config/neoforge-server.toml',
  'config/lithium.properties',
  'config/c2me.toml',
  'config/ferritecore.mixin.properties',
  'config/servercore/config.yml',
  'plugins/spark/config.json',
];
const MAX_CONFIG_BYTES = 96 * 1024;

const tools: Tool[] = [
  {
    name: 'list_servers',
    title: 'List servers',
    description:
      'Every server with its state, version, uptime, players online, latest CPU (percent of ONE core; 100 = a full core) and memory (RSS), Java heap limit, disk use and recent lag. Start here to get server ids.',
    inputSchema: obj({}),
    async run(_a, ctx) {
      need(ctx, 'servers:read');
      return {
        servers: manager.list()
          .filter((s) => canSeeServer(ctx.token, s.id))
          .map((s) => {
            const i = manager.get(s.id);
            return {
              id: s.id,
              name: s.name,
              edition: s.edition,
              type: s.type,
              version: s.version,
              state: s.state,
              uptimeSec: uptimeSec(i),
              players: { online: s.players.length, max: s.ping?.ok ? (s.ping.max ?? null) : null, names: s.players.map((p) => p.name) },
              cpuPercent: s.lastStats?.cpu ?? null,
              memoryMb: s.lastStats?.memMb ?? null,
              javaHeapMaxMb: s.java?.xmxMb ?? null,
              diskMb: Math.round(s.diskBytes / 1048576),
              lagLast15m: i.ticks.lagSummary(15 * 60_000).warnings,
              lastExit: s.lastExit,
              error: s.error,
            };
          }),
      };
    },
  },
  {
    name: 'get_server_stats',
    title: 'Resource history',
    description:
      'CPU, memory, player count and ping for one server over the last 15 minutes (a sample every 5 s): averages, p95 and peaks, plus the samples themselves. CPU is percent of one core; Minecraft runs the game on one main thread, so use get_thread_cpu to see if that thread is the bottleneck.',
    inputSchema: obj({ ...SERVER_ARG, maxSamples: { type: 'integer', description: 'How many samples to return (evenly spaced, default 60, at most 180). 0 for the summary only.', minimum: 0, maximum: 180 } }, ['server']),
    async run(a, ctx) {
      const i = server(ctx, a.server, 'servers:read');
      const all = i.stats;
      const max = int(a.maxSamples, 60, 0, 180);
      const step = max ? Math.max(1, Math.ceil(all.length / max)) : 0;
      const now = Date.now();
      const last5 = all.filter((s) => now - s.t <= 5 * 60_000);
      return {
        server: { id: i.id, name: i.rec.name, edition: i.rec.edition, state: i.state, uptimeSec: uptimeSec(i) },
        memoryLimit: i.rec.java ? { javaHeapMaxMb: i.rec.java.xmxMb, javaHeapMinMb: i.rec.java.xmsMb, note: 'RSS includes the heap plus JVM overhead; RSS well above the heap limit is normal (about +20-40%).' } : { note: 'Bedrock has no heap limit; RSS is all the memory the server uses.' },
        last15m: statsWindow(all),
        last5m: statsWindow(last5),
        host: { cores: os.cpus().length },
        samplesColumns: ['secondsAgo', 'cpuPercent', 'memoryMb', 'players', 'pingMs'],
        samples: step ? all.filter((_s, k) => k % step === 0 || k === all.length - 1).map((s) => [Math.round((now - s.t) / 1000), s.cpu, s.memMb, s.players, s.latencyMs]) : [],
      };
    },
  },
  {
    name: 'get_tick_health',
    title: 'Tick rate and lag',
    description:
      'How well the server keeps its 20 ticks per second (50 ms per tick budget). Java: asks the server itself (Paper tps/mspt, vanilla "tick query", Forge/NeoForge tps) and counts "Can\'t keep up!" lag warnings. Bedrock: Bedrock has no tps command, so this reads the Blockhost Bridge script, which times every tick inside the game (TPS, average/p95/max tick time over 1 s, 10 s and 60 s) and records every stall over a second. The query commands are sent silently and only read state.',
    inputSchema: obj({ ...SERVER_ARG, measure: { type: 'boolean', description: 'Ask the running server for a fresh measurement (default true). false returns only recorded lag events.' } }, ['server']),
    async run(a, ctx) {
      const i = server(ctx, a.server, 'servers:read');
      const since = i.startedAt && i.isActive ? Date.now() - i.startedAt.getTime() : 0;
      const lag = { last15m: i.ticks.lagSummary(15 * 60_000), last1h: i.ticks.lagSummary(60 * 60_000), sinceStart: since ? i.ticks.lagSummary(since) : null };
      const measure = a.measure !== false && i.state === 'running';
      if (i.rec.edition === 'java') {
        const plan = tickQueryPlan(i.rec);
        let measurement: unknown = i.ticks.last;
        if (measure && plan.supported) measurement = await measureTicks(i).catch((e) => ({ error: (e as Error).message }));
        return { server: i.rec.name, edition: 'java', state: i.state, budgetMsPerTick: 50, measurement, measurable: plan.supported ? true : plan.reason, lagWarnings: lag };
      }
      const bridge = await bridgeStatus(i);
      let measurement: unknown = null;
      let hint: string | null = null;
      if (!bridge.installed) hint = 'The Blockhost Bridge is not installed on this server, so its tick rate cannot be measured. Install it from the server\'s Overview page in Blockhost (or install_bedrock_bridge if the token allows); it takes effect at the next restart.';
      else if (bridge.outdated) hint = 'The Blockhost Bridge on this server is older than 1.1 and cannot measure the tick rate. Update it from the server\'s Overview page in Blockhost (or install_bedrock_bridge if the token allows); it takes effect at the next restart.';
      else if (i.state === 'running' && !bridge.ready) hint = 'The bridge is installed but has not reported in yet (it starts with the world). If this persists, restart the server.';
      if (measure && bridge.ready) measurement = await bridgePerf(i, { entities: false }).then((r) => r.tick).catch((e) => ({ error: (e as Error).message }));
      return { server: i.rec.name, edition: 'bedrock', state: i.state, budgetMsPerTick: 50, measurement, bridge, hint, stalls: lag, note: 'A stall is one tick that took over a second. tps below 20 or p95 above 50 ms means players feel lag.' };
    },
  },
  {
    name: 'get_thread_cpu',
    title: 'Per-thread CPU',
    description:
      'Samples the server process\'s threads for a few seconds and shows the busiest ones. Minecraft runs the game on one main thread ("Server thread" on Java, "MC_SERVER" on Bedrock): if it is near 100% of a core the server is tick-bound (too many entities, redstone, chunks, scripts), and more cores will not help; if other threads are busy instead, look at chunk generation, garbage collection or networking. Run it while the lag is happening.',
    inputSchema: obj({ ...SERVER_ARG, seconds: { type: 'integer', description: 'Sample length, 1-10 s (default 3).', minimum: 1, maximum: 10 } }, ['server']),
    async run(a, ctx) {
      const i = server(ctx, a.server, 'servers:read');
      const pid = i.proc?.pid;
      if (!pid || !i.isActive) throw new Error(`${i.rec.name} is ${i.state}; start it to sample its threads.`);
      return { server: i.rec.name, players: i.players.size, host: { cores: os.cpus().length, load: os.loadavg().map(r1) }, ...(await sampleThreads(pid, int(a.seconds, 3, 1, 10))) };
    },
  },
  {
    name: 'get_entity_counts',
    title: 'Entity counts (Bedrock)',
    description:
      'Bedrock only, through the Blockhost Bridge: loaded entities per dimension and by type (dropped items, mobs, minecarts…), and for each online player how many entities are within the radius and where they are. Too many entities near one player (farms, item piles) is the most common cause of Bedrock lag. Player names and positions need the "See players" permission.',
    inputSchema: obj({ ...SERVER_ARG, radius: { type: 'integer', description: 'Blocks around each player to count (8-128, default 64).', minimum: 8, maximum: 128 } }, ['server']),
    async run(a, ctx) {
      const i = server(ctx, a.server, 'servers:read');
      if (i.rec.edition !== 'bedrock') throw new Error('Entity counts are only available on Bedrock (through the Blockhost Bridge). On Java, install the spark plugin/mod and use its profiler.');
      if (i.state !== 'running') throw new Error(`${i.rec.name} is ${i.state}, not running.`);
      const r = await bridgePerf(i, { entities: true, radius: int(a.radius, 64, 8, 128) });
      const entities = r.entities ?? {};
      if (!may(ctx, 'players:read')) entities.players = `${entities.players?.length ?? 0} players online (names and positions need the "See players" permission)`;
      return { server: i.rec.name, tick: r.tick?.last10s ?? null, ...entities };
    },
  },
  {
    name: 'list_players',
    title: 'Online players and their devices',
    description:
      "Who is online on a server, since when, and on Bedrock what kind of device each player uses, reported by the Blockhost Bridge 1.3+: platform (Desktop, Mobile or Console), input (touch, controller, keyboard and mouse...), Bedrock's memory tier (Super low to Super high), the furthest render distance the device allows and the graphics mode. Useful when one player lags: a low memory tier or a small max render distance points at a weak device rather than the server. Bedrock does not expose the device model or hardware specs. Java servers report no device information. IP addresses are not included.",
    inputSchema: obj({ ...SERVER_ARG }, ['server']),
    async run(a, ctx) {
      const i = server(ctx, a.server, 'players:read');
      await fillMissingDevices(i);
      const support = deviceSupport(i);
      const notes: Record<string, string> = {
        java: "Java servers do not report anything about a player's device.",
        outdated: "The Blockhost Bridge on this server is older than 1.3, so devices are not reported. Update it from the server's Overview page in Blockhost, then restart the server.",
        'no-bridge': 'The Blockhost Bridge has not reported in on this server, so devices are not known. Install or update it from the Overview page.',
        stopped: `${i.rec.name} is ${i.state}.`,
      };
      const now = Date.now();
      return {
        server: i.rec.name,
        edition: i.rec.edition,
        online: [...i.players.values()].map((p) => ({
          name: p.name,
          onlineMinutes: Math.round((now - new Date(p.joinedAt).getTime()) / 60000),
          ...(p.device
            ? {
                device: {
                  summary: describeDevice(p.device),
                  platform: p.device.platform ?? null,
                  inputMode: p.device.inputMode ?? null,
                  memoryTier: p.device.memoryTier !== undefined ? MEMORY_TIERS[p.device.memoryTier] : null,
                  maxRenderDistanceChunks: p.device.maxRenderDistance ?? null,
                  graphicsMode: p.device.graphicsMode ?? null,
                },
              }
            : {}),
        })),
        ...(notes[support] ? { note: notes[support] } : {}),
      };
    },
  },
  {
    name: 'get_logs',
    title: 'Console logs',
    description:
      'Recent console lines (Blockhost keeps the last 1000). filter: "all" (default), "warnings" (WARN/ERROR lines), or "issues" (lines matching known problems such as lag warnings, out of memory, crashes, script errors, Bedrock world compaction). Always returns a summary of the known issues found in the whole buffer, with what each usually means. Logs can contain player IPs and chat.',
    inputSchema: obj(
      {
        ...SERVER_ARG,
        lines: { type: 'integer', description: 'How many matching lines to return, newest last (default 200, at most 1000).', minimum: 1, maximum: 1000 },
        filter: { type: 'string', enum: ['all', 'warnings', 'issues'] },
        contains: { type: 'string', description: 'Only lines containing this text (case-insensitive).' },
      },
      ['server'],
    ),
    async run(a, ctx) {
      const i = server(ctx, a.server, 'console:read');
      const all = i.logs.map((l) => (l.startsWith(HOST_MARK) ? l.slice(HOST_MARK.length) : l));
      const issues = issuesFor(i.rec.edition);
      const needle = typeof a.contains === 'string' && a.contains ? a.contains.toLowerCase() : null;
      const filtered = all.filter((l) => {
        if (needle && !l.toLowerCase().includes(needle)) return false;
        if (a.filter === 'warnings') return WARNING_LINE.test(l);
        if (a.filter === 'issues') return matchIssues(issues, l).length > 0;
        return true;
      });
      const n = int(a.lines, 200, 1, 1000);
      return { server: i.rec.name, state: i.state, bufferLines: all.length, matched: filtered.length, knownIssues: issueSummary(i.rec.edition, all), lines: filtered.slice(-n) };
    },
  },
  {
    name: 'get_server_settings',
    title: 'Server settings',
    description:
      'Blockhost settings (Java heap, JVM flag preset and extra arguments, auto-restart, backups, cross-play, network transport) and every server.properties value, with passwords and secrets hidden. Key performance settings: view-distance and simulation-distance (Java), view-distance, tick-distance and max-threads (Bedrock), and the heap size.',
    inputSchema: obj(SERVER_ARG, ['server']),
    async run(a, ctx) {
      const i = server(ctx, a.server, 'servers:read');
      const r = i.rec;
      const props = await PropertiesFile.load(path.join(i.root, 'server.properties'));
      return {
        server: { id: r.id, name: r.name, edition: r.edition, type: r.type, version: r.version, loader: r.build?.loaderVersion ?? null, modpack: r.modpack ? { title: r.modpack.title, version: r.modpack.versionNumber } : null },
        blockhost: {
          java: r.java ? { heapMaxMb: r.java.xmxMb, heapMinMb: r.java.xmsMb, flagPreset: r.java.preset, javaVersion: r.java.major, extraArgs: r.java.extraArgs || null } : null,
          autoStart: r.autoStart,
          restartOnCrash: r.restartOnCrash,
          backups: r.backup,
          crossPlay: r.edition === 'java' ? { geyser: r.geyser, port: r.geyserPort ?? null } : null,
          bedrockTransport: r.edition === 'bedrock' ? (r.transport ?? 'raknet') : null,
          xboxBroadcast: r.broadcast?.enabled ?? false,
          port: r.port,
        },
        hostMemory: { totalMb: Math.round(os.totalmem() / 1048576), heapAllocatedToRunningServersMb: manager.totalXmxMb() },
        properties: redact(props.entries()),
      };
    },
  },
  {
    name: 'get_config_files',
    title: 'Performance config files',
    description: `Java only: the contents of the config files that hold most performance settings, when present (${PERF_FILES.join(', ')}). Secret-looking lines are hidden.`,
    inputSchema: obj({ ...SERVER_ARG, files: { type: 'array', items: { type: 'string' }, description: 'Limit to some of the files above (default all present).' } }, ['server']),
    async run(a, ctx) {
      const i = server(ctx, a.server, 'files:read');
      if (i.rec.edition !== 'java') throw new Error('Bedrock has no config files beyond server.properties; use get_server_settings and list_addons.');
      const wanted = Array.isArray(a.files) && a.files.length ? PERF_FILES.filter((f) => (a.files as unknown[]).includes(f)) : PERF_FILES;
      const files: Record<string, string> = {};
      for (const f of wanted) {
        let text: string;
        try {
          text = await fsp.readFile(path.join(i.root, f), 'utf8');
        } catch {
          continue;
        }
        if (text.length > MAX_CONFIG_BYTES) text = text.slice(0, MAX_CONFIG_BYTES) + '\n… (truncated)';
        files[f] = text
          .split('\n')
          .map((l) => (SECRET_KEY.test(l.split(/[:=]/)[0] ?? '') && /[:=]\s*\S/.test(l) ? l.replace(/([:=]\s*).*/, '$1(hidden)') : l))
          .join('\n');
      }
      return { server: i.rec.name, type: i.rec.type, found: Object.keys(files), missing: wanted.filter((f) => !(f in files)), files };
    },
  },
  {
    name: 'list_addons',
    title: 'Mods, plugins and packs',
    description:
      'Java: the mods or plugins installed (file, enabled, size, Modrinth title). Bedrock: the behaviour and resource packs, and whether each is active in the world. Script-heavy behaviour packs run every tick on Bedrock and are a common source of lag; on Java, performance mods (Lithium, FerriteCore, C2ME…) or plugins may be missing or conflicting.',
    inputSchema: obj({ ...SERVER_ARG, includeInactive: { type: 'boolean', description: 'Bedrock: also list packs installed but not active (default false).' } }, ['server']),
    async run(a, ctx) {
      const i = server(ctx, a.server, 'content:read');
      if (i.rec.edition === 'bedrock') {
        const packs = (await listPacks(i)).filter((p) => a.includeInactive || p.active);
        return { server: i.rec.name, packs: packs.map((p) => ({ name: p.name, kind: p.kind, version: p.version.join('.'), active: p.active, folder: p.folder, description: p.description ?? null })) };
      }
      const r = await listAddons(i);
      return { server: i.rec.name, type: i.rec.type, dir: r.dir, count: r.addons.filter((x) => x.enabled).length, addons: r.addons.map((x) => ({ file: x.fileName, enabled: x.enabled, sizeKb: Math.round(x.size / 1024), title: x.modrinth?.title ?? null })) };
    },
  },
  {
    name: 'get_system',
    title: 'Host resources',
    description: 'The machine Blockhost runs on: CPU cores and load, memory (and the container limit, if any), disk space, and how the running servers share them.',
    inputSchema: obj({}),
    async run(_a, ctx) {
      need(ctx, 'system:read');
      const running = manager.list().filter((s) => s.state === 'running' || s.state === 'starting');
      const cgroup = async (f: string) => (await fsp.readFile(`/sys/fs/cgroup/${f}`, 'utf8').catch(() => '')).trim() || null;
      const memMax = await cgroup('memory.max');
      const cpuMax = await cgroup('cpu.max');
      const disk = await fsp.statfs(config.dataDir).catch(() => null);
      return {
        blockhost: config.version,
        cpu: { cores: os.cpus().length, model: os.cpus()[0]?.model ?? null, load1m5m15m: os.loadavg().map((x) => Math.round(x * 100) / 100), containerLimit: cpuMax && cpuMax !== 'max 100000' ? cpuMax : null },
        memory: {
          totalMb: Math.round(os.totalmem() / 1048576),
          availableMb: Math.round(os.freemem() / 1048576),
          containerLimitMb: memMax && memMax !== 'max' ? Math.round(Number(memMax) / 1048576) : null,
          javaHeapAllocatedMb: manager.totalXmxMb(),
          serversRssMb: running.reduce((s, x) => s + (x.lastStats?.memMb ?? 0), 0),
        },
        disk: disk ? { freeGb: r1((disk.bavail * disk.bsize) / 1e9), totalGb: r1((disk.blocks * disk.bsize) / 1e9) } : null,
        running: running.filter((s) => canSeeServer(ctx.token, s.id)).map((s) => ({ id: s.id, name: s.name, cpuPercent: s.lastStats?.cpu ?? null, memoryMb: s.lastStats?.memMb ?? null, players: s.players.length })),
      };
    },
  },
  ...writeTools(server),
];

const prompts: PromptDef[] = [
  {
    name: 'diagnose_lag',
    title: 'Diagnose lag',
    description: 'Walk through a server\'s tick rate, CPU, memory, logs, settings and add-ons to find why it lags and what to change.',
    arguments: [{ name: 'server', description: 'Server id or name', required: true }],
    render: ({ server: s }) =>
      `Find out why the Minecraft server "${s}" lags and what to change. Use the Blockhost tools:
1. get_tick_health: is the tick rate below 20 / tick time over 50 ms, and when were the stalls?
2. get_thread_cpu while it lags: is the main thread saturating one core (tick-bound) or is something else busy?
3. get_server_stats and get_system: CPU, memory against the heap limit or host RAM, other servers competing.
4. On Bedrock, get_entity_counts: crowded areas, item piles, farms near players. If only some players lag, list_players: a Mobile device, low memory tier or small max render distance points at the device, not the server.
5. get_logs with filter "issues", then "warnings": lag warnings, errors, script errors, out of memory, world compaction.
6. get_server_settings, list_addons and (Java) get_config_files: view/simulation/tick distance, max-threads, heap, flags, heavy add-ons.
Separate what the data shows from what you suspect. Then list concrete changes, most impactful first, with the exact setting and value, and what each costs players (e.g. a shorter view distance). Do not change anything until the user agrees. If they do and the access token allows it, apply settings with update_server_properties (take a create_backup first) and restart_server when no one is playing, then measure again.`,
  },
];

export const mcpTools = tools;
export const mcpPrompts = prompts;

export const MCP_INSTRUCTIONS = `Blockhost manages Minecraft Java and Bedrock servers. Use these tools to monitor servers and find what to optimize. Tools that change things (start_server, stop_server, restart_server, run_command, update_server_properties, create_backup, manage_player, install_bedrock_bridge) are listed only when the access token allows them; ask the user before using them, since restarts and some commands disconnect players.
Start with list_servers for ids. For lag: get_tick_health (TPS / tick time; Bedrock uses the Blockhost Bridge script since Bedrock has no tps command), get_thread_cpu (is the main thread saturated?), get_server_stats, get_logs (filter "issues"), get_entity_counts (Bedrock), get_server_settings, list_addons, get_config_files (Java), get_system. When only one player lags on Bedrock, list_players shows their device (platform, input, memory tier, max render distance).
CPU figures are percent of one core. A tick budget is 50 ms (20 TPS). Measure while the problem is happening: history only covers the last 15 minutes.`;
