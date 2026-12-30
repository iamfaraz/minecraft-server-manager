/**
 * Scheduled tasks (timed restarts with an in-game countdown, console commands, announcements, backups, starts and
 * stops) and auto-stop (stop a server once nobody has been on it for a while). Times are in the container's timezone.
 */
import crypto from 'node:crypto';
import { HttpError } from '../util.js';

export type TaskAction = 'restart' | 'stop' | 'start' | 'backup' | 'command' | 'announce';
export type TaskWhen = { kind: 'daily'; time: string; days?: number[] } | { kind: 'interval'; minutes: number };

export interface ScheduledTask {
  id: string;
  name: string;
  enabled: boolean;
  action: TaskAction;
  when: TaskWhen;
  /** Console commands for 'command', one per line. */
  command?: string;
  /** Chat message for 'announce'. */
  message?: string;
  /** Minutes of in-game warning before a restart or stop (0 for none). */
  warnMinutes?: number;
  /** For restart and stop: only run when nobody is online. */
  onlyWhenEmpty?: boolean;
  lastRunAt?: string;
  lastResult?: 'ok' | 'skipped' | 'failed';
  lastMessage?: string;
}

export interface AutoStop {
  enabled: boolean;
  /** Minutes with nobody online before stopping. */
  minutes: number;
  /** Java only: answer the server list while stopped and start the server when someone tries to join. */
  wakeOnJoin?: boolean;
}

export const ACTION_LABEL: Record<TaskAction, string> = {
  restart: 'Restart',
  stop: 'Stop',
  start: 'Start',
  backup: 'Backup',
  command: 'Run commands',
  announce: 'Announce',
};

const MAX_TASKS = 50;
const MAX_WARN = 30;

function parseTime(t: string): [number, number] | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(t.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h < 24 && min < 60 ? [h, min] : null;
}

/** Check and tidy tasks sent by the web app, keeping the run history of tasks that already exist. */
export function cleanTasks(input: unknown, existing: ScheduledTask[] = []): ScheduledTask[] {
  if (!Array.isArray(input)) throw new HttpError(400, 'tasks must be a list');
  if (input.length > MAX_TASKS) throw new HttpError(400, `At most ${MAX_TASKS} scheduled tasks`);
  return input.map((raw, i) => {
    const t = (raw ?? {}) as Partial<ScheduledTask>;
    const where = `Task ${i + 1}`;
    if (!t.action || !(t.action in ACTION_LABEL)) throw new HttpError(400, `${where}: unknown action`);
    const w = t.when as TaskWhen | undefined;
    let when: TaskWhen;
    if (w?.kind === 'daily') {
      const p = parseTime(w.time ?? '');
      if (!p) throw new HttpError(400, `${where}: time must be HH:MM`);
      const days = Array.isArray(w.days) ? [...new Set(w.days.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort() : [];
      when = { kind: 'daily', time: `${String(p[0]).padStart(2, '0')}:${String(p[1]).padStart(2, '0')}`, ...(days.length && days.length < 7 ? { days } : {}) };
    } else if (w?.kind === 'interval') {
      const minutes = Math.round(Number(w.minutes));
      if (!(minutes >= 5 && minutes <= 7 * 24 * 60)) throw new HttpError(400, `${where}: repeat every 5 minutes to 7 days`);
      when = { kind: 'interval', minutes };
    } else throw new HttpError(400, `${where}: choose daily or repeating`);
    const task: ScheduledTask = {
      id: typeof t.id === 'string' && /^[a-z0-9]{4,16}$/.test(t.id) ? t.id : crypto.randomBytes(4).toString('hex'),
      name: String(t.name ?? '').trim().slice(0, 60) || ACTION_LABEL[t.action],
      enabled: t.enabled !== false,
      action: t.action,
      when,
    };
    if (t.action === 'command') {
      const cmd = String(t.command ?? '').split('\n').map((l) => l.trim().replace(/^\//, '')).filter(Boolean);
      if (!cmd.length) throw new HttpError(400, `${where}: enter at least one command`);
      if (cmd.length > 20) throw new HttpError(400, `${where}: at most 20 commands`);
      task.command = cmd.join('\n').slice(0, 4000);
    }
    if (t.action === 'announce') {
      const msg = String(t.message ?? '').replace(/\s+/g, ' ').trim();
      if (!msg) throw new HttpError(400, `${where}: enter a message`);
      task.message = msg.slice(0, 200);
    }
    if (t.action === 'restart' || t.action === 'stop') {
      task.warnMinutes = Math.min(MAX_WARN, Math.max(0, Math.round(Number(t.warnMinutes ?? 5)) || 0));
      if (t.onlyWhenEmpty) task.onlyWhenEmpty = true;
    }
    const old = existing.find((e) => e.id === task.id);
    if (old) Object.assign(task, { lastRunAt: old.lastRunAt, lastResult: old.lastResult, lastMessage: old.lastMessage });
    return task;
  });
}

export function cleanAutoStop(input: unknown): AutoStop | undefined {
  if (input === null || input === undefined) return undefined;
  const a = input as Partial<AutoStop>;
  const minutes = Math.round(Number(a.minutes ?? 15));
  if (!(minutes >= 1 && minutes <= 24 * 60)) throw new HttpError(400, 'Auto-stop waits 1 minute to 24 hours');
  return { enabled: !!a.enabled, minutes, ...(a.wakeOnJoin ? { wakeOnJoin: true } : {}) };
}

/** Whether a task should run now. Daily tasks run once in their minute; repeating ones count from the last run (or from `since`). */
export function isDue(task: ScheduledTask, now: Date, since: number): boolean {
  if (!task.enabled) return false;
  const last = task.lastRunAt ? Date.parse(task.lastRunAt) : undefined;
  if (task.when.kind === 'interval') return now.getTime() - Math.max(last ?? since, since) >= task.when.minutes * 60_000;
  const p = parseTime(task.when.time);
  if (!p || now.getHours() !== p[0] || now.getMinutes() !== p[1]) return false;
  if (task.when.days?.length && !task.when.days.includes(now.getDay())) return false;
  return last === undefined || now.getTime() - last >= 90_000;
}

/** When a task runs next (ms since epoch), for the web app. */
export function nextRun(task: ScheduledTask, now: Date, since: number): number | null {
  if (!task.enabled) return null;
  if (task.when.kind === 'interval') {
    const last = task.lastRunAt ? Date.parse(task.lastRunAt) : since;
    return Math.max(Math.max(last, since) + task.when.minutes * 60_000, now.getTime());
  }
  const p = parseTime(task.when.time);
  if (!p) return null;
  for (let d = 0; d < 8; d++) {
    const c = new Date(now);
    c.setDate(c.getDate() + d);
    c.setHours(p[0], p[1], 0, 0);
    if (c.getTime() <= now.getTime() - 60_000) continue;
    if (d === 0 && c.getHours() === now.getHours() && c.getMinutes() === now.getMinutes() && task.lastRunAt && now.getTime() - Date.parse(task.lastRunAt) < 90_000) continue;
    if (task.when.days?.length && !task.when.days.includes(c.getDay())) continue;
    return c.getTime();
  }
  return null;
}

/** Seconds before the action at which players are warned, longest first: the full warning, then 10/5/1 minutes and 10 s. */
export function countdownMarks(warnMinutes: number): number[] {
  if (warnMinutes <= 0) return [];
  const total = warnMinutes * 60;
  return [...new Set([total, 600, 300, 60, 10])].filter((s) => s <= total).sort((a, b) => b - a);
}

export function countdownText(action: 'restart' | 'stop', seconds: number): string {
  const verb = action === 'restart' ? 'restarting' : 'stopping';
  const when = seconds >= 60 ? `${seconds / 60} minute${seconds === 60 ? '' : 's'}` : `${seconds} seconds`;
  return `Server ${verb} in ${when}`;
}

/** Tracks how long each server has been empty, for auto-stop. */
export class EmptyTracker {
  private since = new Map<string, number>();

  /** Feed the current state; returns true when the server has been empty long enough to stop. */
  update(id: string, running: boolean, players: number, minutes: number, now: number): boolean {
    if (!running || players > 0) {
      this.since.delete(id);
      return false;
    }
    const s = this.since.get(id) ?? now;
    this.since.set(id, s);
    return now - s >= minutes * 60_000;
  }

  emptyFor(id: string, now: number): number | null {
    const s = this.since.get(id);
    return s === undefined ? null : now - s;
  }

  reset(id: string): void {
    this.since.delete(id);
  }
}
