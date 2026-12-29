/** Runs scheduled tasks and auto-stop for every server; see schedule.ts for the rules and waker.ts for start-on-join. */
import { audit } from '../audit.js';
import { applyRetention, createBackup } from '../backups.js';
import { manager } from './manager.js';
import type { ServerInstance } from './instance.js';
import { ACTION_LABEL, EmptyTracker, countdownMarks, countdownText, isDue, nextRun, type ScheduledTask } from './schedule.js';
import { isWaking, startWaker, stopWaker } from './waker.js';
import { JAVA_TYPES } from './types.js';

const TICK_MS = 20_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Scheduler {
  private timer: NodeJS.Timeout | null = null;
  private readonly bootAt = Date.now();
  private readonly busy = new Set<string>();
  readonly empty = new EmptyTracker();

  start(): void {
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    // Servers that were asleep when Blockhost stopped go back to waiting for players.
    setTimeout(() => {
      for (const inst of manager.all()) if (inst.rec.sleeping && !inst.isActive) void this.sleep(inst);
    }, 3000).unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    for (const inst of manager.all()) stopWaker(inst.id);
  }

  /** The server's tasks with when each runs next, for the web app. */
  view(inst: ServerInstance) {
    const now = new Date();
    return {
      tasks: (inst.rec.schedules ?? []).map((t) => ({ ...t, nextRunAt: nextRun(t, now, this.bootAt), running: this.busy.has(`${inst.id}:${t.id}`) })),
      autoStop: inst.rec.autoStop ?? { enabled: false, minutes: 15 },
      sleeping: !!inst.rec.sleeping && !inst.isActive,
      waking: isWaking(inst.id),
      emptyForMs: this.empty.emptyFor(inst.id, Date.now()),
      canWakeOnJoin: canWake(inst),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    };
  }

  async tick(now = new Date()): Promise<void> {
    for (const inst of manager.all()) {
      for (const task of inst.rec.schedules ?? []) {
        if (isDue(task, now, this.bootAt) && !this.busy.has(`${inst.id}:${task.id}`)) void this.run(inst, task, 'schedule');
      }
      this.checkAutoStop(inst, now.getTime());
    }
  }

  private checkAutoStop(inst: ServerInstance, now: number): void {
    const a = inst.rec.autoStop;
    if (!a?.enabled) {
      this.empty.reset(inst.id);
      return;
    }
    if (!this.empty.update(inst.id, inst.state === 'running', inst.players.size, a.minutes, now)) return;
    this.empty.reset(inst.id);
    if ([...this.busy].some((k) => k.startsWith(`${inst.id}:`))) return; // a task is restarting it
    inst.pushLog(`[Blockhost] Nobody has been online for ${a.minutes} minute${a.minutes === 1 ? '' : 's'}: stopping (auto-stop).`);
    audit.record({ actor: 'Auto-stop', via: 'system', action: 'Stopped the server (nobody online)', method: 'POST', route: 'auto-stop', path: 'auto-stop', status: 200, serverId: inst.id });
    void (async () => {
      try {
        await inst.stop();
        inst.rec.lastRunning = false;
        if (a.wakeOnJoin && canWake(inst)) {
          inst.rec.sleeping = true;
          await inst.save();
          await this.sleep(inst);
        } else await inst.save();
      } catch (e) {
        inst.pushLog(`[Blockhost] Auto-stop failed: ${(e as Error).message}`);
      }
    })();
  }

  /** Wait on the server's port for a player, then start it. */
  private async sleep(inst: ServerInstance): Promise<void> {
    if (!canWake(inst) || !inst.rec.autoStop?.wakeOnJoin) {
      inst.rec.sleeping = false;
      await inst.save();
      return;
    }
    const ok = await startWaker(inst.id, {
      port: inst.rec.port,
      name: inst.rec.name,
      onWake: (player) => {
        inst.pushLog(`[Blockhost] ${player ?? 'A player'} tried to join: starting the server.`);
        audit.record({ actor: player ?? 'A player', via: 'system', action: 'Woke the server by joining', method: 'POST', route: 'auto-stop', path: 'auto-stop', status: 200, serverId: inst.id });
        manager.startServer(inst.id).catch((e) => inst.pushLog(`[Blockhost] Start on join failed: ${(e as Error).message}`));
      },
    });
    if (ok) inst.pushLog(`[Blockhost] Sleeping: the server starts when someone joins on port ${inst.rec.port}.`);
    else inst.pushLog(`[Blockhost] Could not listen on port ${inst.rec.port} for start-on-join (in use).`);
  }

  /** Run a task now (from its schedule or the "Run now" button). */
  async run(inst: ServerInstance, task: ScheduledTask, why: 'schedule' | 'manual'): Promise<{ result: 'ok' | 'skipped' | 'failed'; message: string }> {
    const key = `${inst.id}:${task.id}`;
    if (this.busy.has(key)) return { result: 'skipped', message: 'Already running' };
    this.busy.add(key);
    task.lastRunAt = new Date().toISOString(); // claim the slot first so the next tick does not start it again
    await inst.save().catch(() => {});
    let out: { result: 'ok' | 'skipped' | 'failed'; message: string };
    try {
      out = await this.perform(inst, task);
    } catch (e) {
      out = { result: 'failed', message: (e as Error).message };
    } finally {
      this.busy.delete(key);
    }
    // The task may have been edited or removed while it ran: record on the current copy if it still exists.
    const live = inst.rec.schedules?.find((t) => t.id === task.id) ?? task;
    live.lastResult = out.result;
    live.lastMessage = out.message.slice(0, 200);
    await inst.save().catch(() => {});
    const label = `${task.name}${task.name === ACTION_LABEL[task.action] ? '' : ` (${ACTION_LABEL[task.action]})`}`;
    inst.pushLog(`[Blockhost] Scheduled task "${task.name}": ${out.result === 'ok' ? 'done' : out.result}${out.message ? ` (${out.message})` : ''}`);
    // A manual run is already in the audit log as the request that started it.
    if (why === 'schedule') audit.record({ actor: 'Scheduler', via: 'system', action: `Scheduled task: ${label}`, method: 'POST', route: 'schedule', path: 'schedule', status: out.result === 'failed' ? 500 : 200, serverId: inst.id, detail: out.message || undefined });
    if (out.result === 'ok') inst.alert({ kind: 'schedule.ran', level: 'info', title: `Scheduled task done: ${task.name}`, message: out.message || `${ACTION_LABEL[task.action]} finished.` });
    else if (out.result === 'failed') inst.alert({ kind: 'schedule.failed', level: 'error', title: `Scheduled task failed: ${task.name}`, message: out.message });
    return out;
  }

  private async perform(inst: ServerInstance, task: ScheduledTask): Promise<{ result: 'ok' | 'skipped' | 'failed'; message: string }> {
    const running = inst.state === 'running';
    switch (task.action) {
      case 'start':
        if (inst.isActive) return { result: 'skipped', message: 'Already running' };
        await manager.startServer(inst.id);
        return { result: 'ok', message: 'Started' };
      case 'restart':
      case 'stop': {
        if (!running) return { result: 'skipped', message: 'Not running' };
        if (task.onlyWhenEmpty && inst.players.size) return { result: 'skipped', message: `${inst.players.size} player${inst.players.size === 1 ? '' : 's'} online` };
        await this.countdown(inst, task.action, task.warnMinutes ?? 0);
        if (inst.state !== 'running') return { result: 'skipped', message: 'Stopped during the countdown' };
        await inst.stop();
        if (task.action === 'stop') {
          inst.rec.lastRunning = false;
          return { result: 'ok', message: 'Stopped' };
        }
        await manager.startServer(inst.id);
        return { result: 'ok', message: 'Restarted' };
      }
      case 'backup': {
        await createBackup(inst, { scope: inst.rec.backup?.scope || 'world', auto: true, label: task.name });
        await applyRetention(inst.id, { keep: inst.rec.backup?.keep || 7, keepDaily: inst.rec.backup?.keepDaily, keepWeekly: inst.rec.backup?.keepWeekly });
        return { result: 'ok', message: 'Backup taken' };
      }
      case 'command': {
        if (!running) return { result: 'skipped', message: 'Not running' };
        const lines = (task.command ?? '').split('\n').filter(Boolean);
        for (const l of lines) {
          inst.send(l);
          await sleep(250);
        }
        return { result: 'ok', message: `${lines.length} command${lines.length === 1 ? '' : 's'} sent` };
      }
      case 'announce':
        if (!running) return { result: 'skipped', message: 'Not running' };
        inst.send(`say ${task.message ?? ''}`);
        return { result: 'ok', message: 'Announced' };
    }
  }

  /** Warn players in chat before a restart or stop; ends early if the server stops on its own. */
  private async countdown(inst: ServerInstance, action: 'restart' | 'stop', warnMinutes: number): Promise<void> {
    const marks = countdownMarks(warnMinutes);
    if (!marks.length) return;
    const start = Date.now();
    const total = marks[0] * 1000;
    for (const m of marks) {
      const wait = start + (total - m * 1000) - Date.now();
      if (wait > 0) await sleep(wait);
      if (inst.state !== 'running') return;
      try {
        inst.send(`say ${countdownText(action, m)}`);
      } catch {
        return;
      }
    }
    const rest = start + total - Date.now();
    if (rest > 0) await sleep(rest);
  }
}

function canWake(inst: ServerInstance): boolean {
  return inst.rec.edition === 'java' && JAVA_TYPES.includes(inst.rec.type as never);
}

export const scheduler = new Scheduler();
