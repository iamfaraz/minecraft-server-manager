/**
 * Known signs of trouble in console output, by edition, so an assistant can jump to the lines that matter
 * instead of reading the whole console. Each issue says what it usually means.
 */
import type { Edition } from './types.js';

export interface LogIssue {
  id: string;
  meaning: string;
  re: RegExp;
}

const COMMON: LogIssue[] = [
  { id: 'out-of-memory', meaning: 'The server ran out of memory (Java: heap too small or a leak).', re: /OutOfMemoryError|out of memory/i },
  { id: 'crash', meaning: 'The server crashed or a crash report was written.', re: /crash report|has crashed|Segmentation fault|SIGSEGV|core dumped|Server process exited \(code [1-9]/i },
];

const JAVA: LogIssue[] = [
  { id: 'cant-keep-up', meaning: 'A tick took far longer than 50 ms; the server fell behind (lag spike).', re: /Can't keep up!/ },
  { id: 'watchdog', meaning: 'A single tick hung for many seconds (Paper/Spigot watchdog thread dump).', re: /Watchdog Thread|The server has stopped responding|Server thread dump/i },
  { id: 'exception', meaning: 'A Java exception: often a broken or incompatible mod/plugin.', re: /\b\w+(\.\w+)+(Exception|Error)\b(?!: Unknown or incomplete)|^\s+at [\w$.]+\(/ },
  { id: 'chunk-io', meaning: 'Slow or failing chunk loading/saving (disk too slow, or corrupt region files).', re: /chunk.*(took|slow|failed|corrupt)|RegionFile|Failed to (save|load) chunk/i },
  { id: 'moved-too-quickly', meaning: 'Players moving faster than the server expects: usually rubber-banding caused by lag.', re: /moved too quickly|moved wrongly/i },
  { id: 'gc-pause', meaning: 'Long garbage-collection pauses (heap too small or wrong GC settings).', re: /\bGC\b.*pause|Pause Full|Full GC/i },
];

const BEDROCK: LogIssue[] = [
  { id: 'auto-compaction', meaning: 'LevelDB is compacting the world on disk. On slow disks the server can stall while it runs; lag right after these lines points at disk I/O.', re: /Running AutoCompaction/i },
  { id: 'script-watchdog', meaning: 'A behaviour pack script ran too long or hung the server (Script API watchdog).', re: /watchdog|hang detected|slow script|script.*(timed out|took too long)/i },
  { id: 'script-error', meaning: 'A behaviour pack script threw an error. A script that fails every tick costs time on every tick.', re: /\[Scripting\].*(ERROR|error|Error|exception|Exception)/ },
  { id: 'content-error', meaning: 'An add-on has invalid JSON or Molang. Broken add-ons can misbehave and slow loading.', re: /\[(Json|Molang|Blocks|Item|Entity|Recipes|Texture|Animation)\].*(ERROR|error)/ },
  { id: 'network', meaning: 'Network or NetherNet trouble: players may see lag that is really connection loss.', re: /NetherNet.*(fail|error|timeout)|connection (lost|timed out)|Failed to bind|RakNet.*(fail|error)/i },
];

export function issuesFor(edition: Edition): LogIssue[] {
  return [...COMMON, ...(edition === 'java' ? JAVA : BEDROCK)];
}

/** WARN or ERROR log lines in any of the formats the servers print. */
export const WARNING_LINE = /\b(WARN|WARNING|ERROR|SEVERE|FATAL)\]|\/(WARN|ERROR|FATAL)\]/;

/** Which known issues a line shows. */
export function matchIssues(issues: LogIssue[], line: string): string[] {
  return issues.filter((i) => i.re.test(line)).map((i) => i.id);
}

/** How often each known issue appears in the lines, with its meaning and the last time it showed. */
export function issueSummary(edition: Edition, lines: string[]) {
  const issues = issuesFor(edition);
  const counts = new Map<string, { count: number; last: string }>();
  for (const l of lines)
    for (const id of matchIssues(issues, l)) {
      const c = counts.get(id) ?? { count: 0, last: '' };
      c.count++;
      c.last = l.length > 300 ? l.slice(0, 300) + '…' : l;
      counts.set(id, c);
    }
  return issues.filter((i) => counts.has(i.id)).map((i) => ({ id: i.id, meaning: i.meaning, count: counts.get(i.id)!.count, lastLine: counts.get(i.id)!.last }));
}
