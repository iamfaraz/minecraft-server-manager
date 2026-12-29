/**
 * Live map. Java: one-click BlueMap (a plugin or mod from Modrinth), configured to accept its resource download and
 * to listen on localhost only; Blockhost serves it through /api/servers/:id/map/view/ so it works wherever the web
 * app does, behind the same login. Bedrock: player positions from the Blockhost Bridge, drawn by the web app.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { installModrinth, listAddons, type AddonFile } from './addons.js';
import { bus, type BusEvent } from './events.js';
import type { ServerInstance } from './servers/instance.js';
import { exists, HttpError } from './util.js';

const BASE_PORT = 8100;
const BLUEMAP_TYPES = new Set(['PAPER', 'PURPUR', 'FABRIC', 'QUILT', 'FORGE', 'NEOFORGE']);

export function bluemapConfigDir(inst: ServerInstance): string {
  const t = inst.rec.type;
  return path.join(inst.root, t === 'PAPER' || t === 'PURPUR' ? 'plugins/BlueMap' : 'config/bluemap');
}

/** Turn on the resource download and pin the web server to localhost on our port. Returns whether anything changed. */
export function patchCoreConf(text: string): string {
  return text.replace(/^(\s*)accept-download\s*:\s*false\b/m, '$1accept-download: true');
}

export function patchWebserverConf(text: string, port: number): string {
  let out = /^\s*port\s*:/m.test(text) ? text.replace(/^(\s*)port\s*:\s*\d+/m, `$1port: ${port}`) : `${text.trimEnd()}\nport: ${port}\n`;
  out = /^\s*ip\s*:/m.test(out) ? out.replace(/^(\s*)ip\s*:\s*"[^"]*"/m, '$1ip: "127.0.0.1"') : out.replace(/^(\s*)port\s*:/m, '$1ip: "127.0.0.1"\n$1port:');
  return out;
}

async function bluemapInstalled(inst: ServerInstance): Promise<boolean> {
  if (!BLUEMAP_TYPES.has(inst.rec.type)) return false;
  const { addons } = await listAddons(inst).catch(() => ({ addons: [] as AddonFile[] }));
  return addons.some((a) => a.enabled && (/bluemap/i.test(a.fileName) || a.modrinth?.slug === 'bluemap'));
}

export class LiveMap {
  constructor(private readonly servers: () => ServerInstance[]) {}

  init(): void {
    // BlueMap writes its config on first start: patch it then and reload.
    bus.on('event', (ev: BusEvent) => {
      if (ev.type !== 'alert' || ev.alert.kind !== 'server.started' || !ev.alert.serverId) return;
      const inst = this.servers().find((s) => s.id === ev.alert.serverId);
      if (inst?.rec.map?.bluemapPort) setTimeout(() => void this.prepare(inst).catch(() => {}), 5000);
    });
  }

  private pickPort(inst: ServerInstance): number {
    if (inst.rec.map?.bluemapPort) return inst.rec.map.bluemapPort;
    const used = new Set(this.servers().map((s) => s.rec.map?.bluemapPort).filter(Boolean));
    let p = BASE_PORT;
    while (used.has(p)) p++;
    return p;
  }

  async status(inst: ServerInstance) {
    if (inst.rec.edition === 'bedrock') return { kind: 'positions' as const };
    if (!BLUEMAP_TYPES.has(inst.rec.type)) return { kind: 'unsupported' as const, reason: 'BlueMap needs Paper, Purpur, Fabric, Quilt, Forge or NeoForge.' };
    const installed = await bluemapInstalled(inst);
    let configured = false;
    if (installed && inst.rec.map?.bluemapPort) configured = await this.prepare(inst).then(() => true, () => false);
    const core = path.join(bluemapConfigDir(inst), 'core.conf');
    return {
      kind: 'bluemap' as const,
      installed,
      configured: configured && (await exists(core)),
      port: inst.rec.map?.bluemapPort ?? null,
      running: inst.state === 'running',
    };
  }

  async install(inst: ServerInstance): Promise<void> {
    if (inst.rec.edition !== 'java' || !BLUEMAP_TYPES.has(inst.rec.type)) throw new HttpError(409, 'BlueMap needs a Paper, Purpur, Fabric, Quilt, Forge or NeoForge server');
    if (!(await bluemapInstalled(inst))) {
      const added = await installModrinth(inst, 'bluemap');
      if (!added.length && !(await bluemapInstalled(inst))) throw new HttpError(404, `No BlueMap release for ${inst.rec.type} ${inst.rec.version} yet`);
    }
    inst.rec.map = { ...inst.rec.map, bluemapPort: this.pickPort(inst) };
    await inst.save();
    await this.prepare(inst);
    inst.pushLog(`[Blockhost] BlueMap installed.${inst.isActive ? ' Restart the server to load it.' : ''} The map renders in the background after the server starts.`);
  }

  /** Patch BlueMap's config once it exists; reload BlueMap if the server is running and something changed. */
  async prepare(inst: ServerInstance): Promise<void> {
    const dir = bluemapConfigDir(inst);
    const port = inst.rec.map?.bluemapPort;
    if (!port) return;
    let changed = false;
    for (const [file, fn] of [
      ['core.conf', patchCoreConf],
      ['webserver.conf', (t: string) => patchWebserverConf(t, port)],
    ] as const) {
      const f = path.join(dir, file);
      if (!(await exists(f))) continue;
      const text = await fsp.readFile(f, 'utf8');
      const next = fn(text);
      if (next !== text) {
        await fsp.writeFile(f, next);
        changed = true;
      }
    }
    if (changed && inst.state === 'running') {
      try {
        inst.sendSilent('bluemap reload');
      } catch {
        /* not running after all */
      }
    }
  }

  /** The upstream URL for a path inside the map, or an error the web app can show. */
  upstream(inst: ServerInstance, rest: string, query: string): string {
    const port = inst.rec.map?.bluemapPort;
    if (!port) throw new HttpError(404, 'BlueMap is not set up on this server');
    if (inst.state !== 'running') throw new HttpError(503, 'Start the server to see the map');
    const clean = rest.replace(/\\/g, '/').split('/').filter((s) => s && s !== '..' && s !== '.').join('/');
    return `http://127.0.0.1:${port}/${clean}${query ? `?${query}` : ''}`;
  }
}

let instance: LiveMap | null = null;
export function liveMap(): LiveMap {
  if (!instance) throw new Error('live map not started');
  return instance;
}
export function startLiveMap(servers: () => ServerInstance[]): LiveMap {
  instance = new LiveMap(servers);
  instance.init();
  return instance;
}
