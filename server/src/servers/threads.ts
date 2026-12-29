/**
 * Per-thread CPU of a server process, read from /proc (Linux only). Minecraft does almost all game work on one
 * main thread ("Server thread" on Java, "MC_SERVER" on Bedrock), so a main thread near 100% of a core means the
 * server is tick-bound however many cores are idle; spread-out use points elsewhere (chunk generation, GC, network).
 */
import fsp from 'node:fs/promises';

export interface ThreadUsage {
  tid: number;
  name: string;
  /** Percent of one core over the sample. */
  cpu: number;
}

/** Linux exposes clock ticks at 100 Hz to user space on every mainstream architecture. */
const CLK_TCK = 100;

/** CPU time (in clock ticks) and name of every thread, or null when /proc is not available. */
export async function readThreads(pid: number, procRoot = '/proc'): Promise<Map<number, { ticks: number; name: string }> | null> {
  let tids: string[];
  try {
    tids = await fsp.readdir(`${procRoot}/${pid}/task`);
  } catch {
    return null;
  }
  const out = new Map<number, { ticks: number; name: string }>();
  await Promise.all(
    tids.map(async (tid) => {
      try {
        const stat = await fsp.readFile(`${procRoot}/${pid}/task/${tid}/stat`, 'utf8');
        const t = parseStat(stat);
        if (t) out.set(Number(tid), t);
      } catch {
        /* thread exited */
      }
    }),
  );
  return out;
}

/** utime + stime and the name from a /proc/<pid>/task/<tid>/stat line. The name is in parentheses and may hold spaces. */
export function parseStat(stat: string): { ticks: number; name: string } | null {
  const open = stat.indexOf('(');
  const close = stat.lastIndexOf(')');
  if (open < 0 || close < open) return null;
  const rest = stat.slice(close + 2).split(' ');
  // rest[0] is the state (field 3); utime and stime are fields 14 and 15.
  const utime = Number(rest[11]);
  const stime = Number(rest[12]);
  if (!Number.isFinite(utime) || !Number.isFinite(stime)) return null;
  return { ticks: utime + stime, name: stat.slice(open + 1, close) };
}

/** Busy threads between two readings, busiest first. */
export function diffThreads(a: Map<number, { ticks: number; name: string }>, b: Map<number, { ticks: number; name: string }>, seconds: number): ThreadUsage[] {
  const out: ThreadUsage[] = [];
  for (const [tid, cur] of b) {
    const prev = a.get(tid);
    if (!prev) continue;
    out.push({ tid, name: cur.name, cpu: Math.round(((cur.ticks - prev.ticks) / CLK_TCK / seconds) * 1000) / 10 });
  }
  return out.sort((x, y) => y.cpu - x.cpu);
}

const MAIN_THREAD = /^(Server thread|MC_SERVER)$/;

/** Sample a process's threads for `seconds` and say whether the main thread is the bottleneck. */
export async function sampleThreads(pid: number, seconds = 3) {
  const a = await readThreads(pid);
  if (!a) return { supported: false as const, reason: 'Per-thread CPU needs Linux /proc, which this host does not have.' };
  await new Promise((r) => setTimeout(r, seconds * 1000));
  const b = await readThreads(pid);
  if (!b) return { supported: false as const, reason: 'The server process exited during the sample.' };
  const threads = diffThreads(a, b, seconds);
  const main = threads.find((t) => MAIN_THREAD.test(t.name)) ?? null;
  const total = Math.round(threads.reduce((s, t) => s + t.cpu, 0) * 10) / 10;
  return {
    supported: true as const,
    seconds,
    totalCpuPercent: total,
    threadCount: threads.length,
    mainThread: main,
    /** Main thread above 85% of a core: the server cannot finish its ticks on time. */
    mainThreadSaturated: !!main && main.cpu >= 85,
    busiest: threads.filter((t) => t.cpu > 0).slice(0, 12),
  };
}
