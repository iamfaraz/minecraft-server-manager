/**
 * Which MCXboxBroadcast build runs, and whether GitHub has a newer one.
 *
 * The Docker image bundles one build under /opt/mcxboxbroadcast (MCSM_MCXB_VERSION). An update from the web app
 * downloads a newer release into <runtimes>/mcxboxbroadcast/<tag>/ and records it in active.json, which then wins
 * over the bundled jar. Deleting active.json (or the whole runtime from Storage) goes back to the bundled build.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { exists, fetchJson } from './util.js';

export const REPO = 'MCXboxBroadcast/Broadcaster';
export const JAR_NAME = 'MCXboxBroadcastStandalone.jar';
export const BUNDLED_VERSION = process.env.MCSM_MCXB_VERSION || '162';
export const BUNDLED_JAR = process.env.MCSM_MCXB_BUNDLED_JAR || '/opt/mcxboxbroadcast/MCXboxBroadcastStandalone.jar';

const API_BASE = process.env.MCSM_MCXB_API_BASE || 'https://api.github.com';
const WEB_BASE = process.env.MCSM_MCXB_WEB_BASE || 'https://github.com';

export const runtimeRoot = () => path.join(config.runtimesDir, 'mcxboxbroadcast');
const activeFile = () => path.join(runtimeRoot(), 'active.json');

/** Release tags are build numbers ("167"); anything else is refused so a tag can never escape the runtime folder. */
export const validTag = (t: unknown): t is string => typeof t === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(t);

export const jarPathFor = (tag: string) => path.join(runtimeRoot(), tag, JAR_NAME);
export const downloadUrlFor = (tag: string) => `${WEB_BASE}/${REPO}/releases/download/${encodeURIComponent(tag)}/${JAR_NAME}`;

/** True when `latest` is a later build than `current`. Build numbers compare as numbers, other tags only by inequality. */
export function isNewer(latest: string, current: string): boolean {
  const a = Number(latest);
  const b = Number(current);
  if (Number.isFinite(a) && Number.isFinite(b) && /^\d+$/.test(latest) && /^\d+$/.test(current)) return a > b;
  return latest !== current;
}

export interface ActiveBuild {
  version: string;
  installedAt: string;
}

/** The downloaded build that replaces the bundled one, if it is recorded and its jar is still there. */
export async function readActive(): Promise<ActiveBuild | null> {
  try {
    const a = JSON.parse(await fsp.readFile(activeFile(), 'utf8')) as ActiveBuild;
    if (!validTag(a?.version) || !(await exists(jarPathFor(a.version)))) return null;
    return a;
  } catch {
    return null;
  }
}

export async function writeActive(version: string): Promise<ActiveBuild> {
  const a: ActiveBuild = { version, installedAt: new Date().toISOString() };
  await fsp.mkdir(runtimeRoot(), { recursive: true });
  const tmp = `${activeFile()}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(a, null, 2));
  await fsp.rename(tmp, activeFile());
  return a;
}

export async function clearActive(): Promise<void> {
  await fsp.rm(activeFile(), { force: true });
}

/** Delete downloaded builds other than `keep` (the bundled jar in /opt is never touched). */
export async function pruneBuilds(keep: string | null): Promise<void> {
  let entries: string[] = [];
  try {
    entries = await fsp.readdir(runtimeRoot());
  } catch {
    return;
  }
  for (const e of entries) {
    if (e === keep || !validTag(e) || e.endsWith('.json') || e.endsWith('.tmp')) continue;
    const dir = path.join(runtimeRoot(), e);
    if ((await fsp.stat(dir).catch(() => null))?.isDirectory()) await fsp.rm(dir, { recursive: true, force: true });
  }
}

export interface LatestRelease {
  version: string;
  name: string | null;
  publishedAt: string | null;
  url: string;
}

/**
 * Newest non-prerelease build on GitHub. The REST API allows only 60 anonymous requests an hour per IP, so when
 * it refuses, the tag is read from the redirect behind github.com/<repo>/releases/latest instead.
 */
export async function fetchLatest(): Promise<LatestRelease> {
  try {
    const r = await fetchJson<any>(`${API_BASE}/repos/${REPO}/releases/latest`, { headers: { Accept: 'application/vnd.github+json' } }, 15_000);
    if (!validTag(r?.tag_name)) throw new Error('No tag in the GitHub response');
    if (Array.isArray(r.assets) && !r.assets.some((a: any) => a?.name === JAR_NAME)) throw new Error(`Release ${r.tag_name} has no ${JAR_NAME}`);
    return { version: r.tag_name, name: r.name || null, publishedAt: r.published_at || null, url: r.html_url || `${WEB_BASE}/${REPO}/releases/tag/${r.tag_name}` };
  } catch (apiErr) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 15_000);
    try {
      const res = await fetch(`${WEB_BASE}/${REPO}/releases/latest`, { method: 'HEAD', redirect: 'manual', signal: ctl.signal, headers: { 'User-Agent': 'Blockhost' } });
      const tag = /\/releases\/tag\/([^/?#]+)/.exec(res.headers.get('location') || '')?.[1];
      const version = tag ? decodeURIComponent(tag) : '';
      if (!validTag(version)) throw new Error(`GitHub did not name the latest release (${(apiErr as Error).message})`);
      return { version, name: null, publishedAt: null, url: `${WEB_BASE}/${REPO}/releases/tag/${encodeURIComponent(version)}` };
    } finally {
      clearTimeout(t);
    }
  }
}

/** A jar is a zip: refuse an HTML error page or a truncated file before it replaces a working build. */
export async function looksLikeJar(file: string): Promise<boolean> {
  try {
    const fh = await fsp.open(file, 'r');
    try {
      const { size } = await fh.stat();
      const head = Buffer.alloc(4);
      await fh.read(head, 0, 4, 0);
      return size > 1024 * 1024 && head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04;
    } finally {
      await fh.close();
    }
  } catch {
    return false;
  }
}
