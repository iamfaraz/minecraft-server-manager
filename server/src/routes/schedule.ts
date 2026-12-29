import type { FastifyInstance } from 'fastify';
import { requireAuth } from '../auth.js';
import { manager } from '../servers/manager.js';
import { cleanAutoStop, cleanTasks } from '../servers/schedule.js';
import { scheduler } from '../servers/scheduler.js';
import { stopWaker } from '../servers/waker.js';
import { callerHas } from '../api/guard.js';
import { HttpError, notFound } from '../util.js';
import type { FastifyRequest } from 'fastify';
import type { ScheduledTask, TaskAction } from '../servers/schedule.js';

/** A task does what its action does, so making or running one needs that permission too. */
const ACTION_SCOPE: Record<TaskAction, string> = { start: 'servers:power', stop: 'servers:power', restart: 'servers:power', backup: 'backups:create', command: 'console:write', announce: 'console:write' };

function mayUse(req: FastifyRequest, t: ScheduledTask): void {
  const scope = ACTION_SCOPE[t.action];
  if (!callerHas(req, scope)) throw new HttpError(403, `"${t.name}" needs the ${scope} permission`);
}
const sameJob = (a: ScheduledTask, b?: ScheduledTask) => !!b && a.action === b.action && a.command === b.command && a.message === b.message;

export async function scheduleRoutes(app: FastifyInstance) {
  app.addHook('preHandler', requireAuth);

  app.get<{ Params: { id: string } }>('/api/servers/:id/schedule', async (req) => scheduler.view(manager.get(req.params.id)));

  app.put<{ Params: { id: string }; Body: { tasks?: unknown; autoStop?: unknown } }>('/api/servers/:id/schedule', async (req) => {
    const inst = manager.get(req.params.id);
    const body = req.body ?? {};
    if (body.tasks !== undefined) {
      const tasks = cleanTasks(body.tasks, inst.rec.schedules);
      // Only new or changed jobs are checked, so editing the times of someone else's command task stays possible.
      for (const t of tasks) if (!sameJob(t, inst.rec.schedules?.find((o) => o.id === t.id))) mayUse(req, t);
      inst.rec.schedules = tasks;
    }
    if (body.autoStop !== undefined) {
      inst.rec.autoStop = cleanAutoStop(body.autoStop);
      if (!inst.rec.autoStop?.enabled || !inst.rec.autoStop.wakeOnJoin) {
        stopWaker(inst.id);
        inst.rec.sleeping = false;
      }
    }
    await inst.save();
    return scheduler.view(inst);
  });

  app.post<{ Params: { id: string; tid: string } }>('/api/servers/:id/schedule/:tid/run', async (req) => {
    const inst = manager.get(req.params.id);
    const task = inst.rec.schedules?.find((t) => t.id === req.params.tid);
    if (!task) throw notFound('No such scheduled task');
    mayUse(req, task);
    // A restart with a countdown takes minutes: answer at once and let the log and alerts report the outcome.
    void scheduler.run(inst, task, 'manual');
    return { ok: true };
  });
}
