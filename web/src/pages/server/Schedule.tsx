import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, Moon, Pencil, Play, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { fmtDuration, timeAgo } from '../../lib/format';
import { useCan } from '../../lib/me';
import type { AutoStopSettings, ScheduledTask, ScheduleView, ServerSummary, TaskAction } from '../../lib/types';
import { Card, ConfirmModal, EmptyState, Field, MiniSwitch, Modal, Segmented, Spinner, Toggle } from '../../components/ui';
import { useToast } from '../../components/Toast';

const ACTIONS: { id: TaskAction; label: string; hint: string }[] = [
  { id: 'restart', label: 'Restart', hint: 'Warns players in chat, then restarts. A daily restart keeps long-running servers fresh.' },
  { id: 'stop', label: 'Stop', hint: 'Warns players in chat, then stops the server.' },
  { id: 'start', label: 'Start', hint: 'Starts the server if it is stopped.' },
  { id: 'backup', label: 'Backup', hint: 'Takes a backup with the scope and retention set under Settings → Backups.' },
  { id: 'command', label: 'Commands', hint: 'Runs console commands, one per line, while the server is running.' },
  { id: 'announce', label: 'Announce', hint: 'Sends a chat message to everyone online.' },
];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const RESULT_CLS = { ok: 'text-emerald-300', skipped: 'text-muted', failed: 'text-rose-300' } as const;

function describe(t: ScheduledTask): string {
  if (t.when.kind === 'interval') {
    const m = t.when.minutes;
    return m % 1440 === 0 ? `Every ${m / 1440} day${m === 1440 ? '' : 's'}` : m % 60 === 0 ? `Every ${m / 60} hour${m === 60 ? '' : 's'}` : `Every ${m} minutes`;
  }
  const days = t.when.days?.length ? t.when.days.map((d) => DAYS[d]).join(', ') : 'Every day';
  return `${days} at ${t.when.time}`;
}

function detail(t: ScheduledTask): string | null {
  if (t.action === 'command') return t.command?.split('\n').join(' · ') ?? null;
  if (t.action === 'announce') return t.message ?? null;
  if ((t.action === 'restart' || t.action === 'stop') && (t.warnMinutes || t.onlyWhenEmpty))
    return [t.warnMinutes ? `${t.warnMinutes} min warning` : null, t.onlyWhenEmpty ? 'only when empty' : null].filter(Boolean).join(' · ');
  return null;
}

function TaskEditor({ task, onSave, onClose, busy }: { task: ScheduledTask; onSave: (t: ScheduledTask) => void; onClose: () => void; busy: boolean }) {
  const [t, setT] = useState<ScheduledTask>(task);
  const intervalUnit = t.when.kind === 'interval' && t.when.minutes % 60 === 0 ? 'hours' : 'minutes';
  const [unit, setUnit] = useState<'minutes' | 'hours'>(intervalUnit);
  const action = ACTIONS.find((a) => a.id === t.action)!;
  const valid = (t.action !== 'command' || !!t.command?.trim()) && (t.action !== 'announce' || !!t.message?.trim());

  return (
    <Modal
      open
      wide
      onClose={onClose}
      title={task.id ? 'Edit scheduled task' : 'New scheduled task'}
      footer={
        <>
          <button className="btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={busy || !valid} onClick={() => onSave(t)}>{busy && <Spinner />} Save</button>
        </>
      }
    >
      <div className="space-y-5">
        <div>
          <span className="label">What</span>
          <div className="mt-2 grid grid-cols-3 gap-2 sm:grid-cols-6">
            {ACTIONS.map((a) => (
              <button key={a.id} type="button" onClick={() => setT({ ...t, action: a.id, warnMinutes: t.warnMinutes ?? 5 })} className={`rounded-lg border px-2 py-2 text-sm ${t.action === a.id ? 'border-accent/60 bg-accent/10' : 'border-line hover:border-white/20'}`}>
                {a.label}
              </button>
            ))}
          </div>
          <p className="mt-2 text-xs text-muted">{action.hint}</p>
        </div>

        {t.action === 'command' && (
          <Field label="Commands" hint="One per line, without the slash. Example: save-all">
            <textarea className="input min-h-24 font-mono text-sm" value={t.command ?? ''} onChange={(e) => setT({ ...t, command: e.target.value })} />
          </Field>
        )}
        {t.action === 'announce' && (
          <Field label="Message">
            <input className="input" maxLength={200} value={t.message ?? ''} onChange={(e) => setT({ ...t, message: e.target.value })} placeholder="Remember to vote for the next build project!" />
          </Field>
        )}
        {(t.action === 'restart' || t.action === 'stop') && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Warn players first" hint="Chat warnings at the start, then at 10, 5 and 1 minute and 10 seconds.">
              <select className="input" value={t.warnMinutes ?? 5} onChange={(e) => setT({ ...t, warnMinutes: Number(e.target.value) })}>
                {[0, 1, 2, 5, 10, 15, 30].map((m) => (
                  <option key={m} value={m}>{m ? `${m} minute${m === 1 ? '' : 's'} before` : 'No warning'}</option>
                ))}
              </select>
            </Field>
            <div className="pt-6">
              <Toggle checked={!!t.onlyWhenEmpty} onChange={(v) => setT({ ...t, onlyWhenEmpty: v })} label="Only when nobody is online" description="Skip this run if players are on." />
            </div>
          </div>
        )}

        <div>
          <span className="label">When</span>
          <Segmented
            className="mt-2"
            value={t.when.kind}
            onChange={(k) => setT({ ...t, when: k === 'daily' ? { kind: 'daily', time: '04:00' } : { kind: 'interval', minutes: 60 } })}
            options={[{ value: 'daily', label: 'At a time of day' }, { value: 'interval', label: 'Repeating' }]}
          />
          {t.when.kind === 'daily' ? (
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <input type="time" className="input w-32" value={t.when.time} onChange={(e) => setT({ ...t, when: { ...(t.when as { kind: 'daily'; time: string; days?: number[] }), time: e.target.value } })} />
              <div className="flex flex-wrap gap-1">
                {DAYS.map((d, i) => {
                  const days = (t.when as { days?: number[] }).days ?? [];
                  const on = !days.length || days.includes(i);
                  return (
                    <button
                      key={d}
                      type="button"
                      className={`rounded-md border px-2 py-1 text-xs ${on ? 'border-accent/60 bg-accent/10' : 'border-line text-muted'}`}
                      onClick={() => {
                        const cur = days.length ? days : [0, 1, 2, 3, 4, 5, 6];
                        const next = cur.includes(i) ? cur.filter((x) => x !== i) : [...cur, i];
                        if (next.length) setT({ ...t, when: { kind: 'daily', time: (t.when as { time: string }).time, days: next.length === 7 ? undefined : next.sort() } });
                      }}
                    >
                      {d}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="mt-3 flex items-center gap-2 text-sm">
              Every
              <input
                type="number"
                className="input w-24"
                min={unit === 'hours' ? 1 : 5}
                value={unit === 'hours' ? t.when.minutes / 60 : t.when.minutes}
                onChange={(e) => setT({ ...t, when: { kind: 'interval', minutes: Math.max(1, Number(e.target.value) || 0) * (unit === 'hours' ? 60 : 1) } })}
              />
              <select className="input w-28" value={unit} onChange={(e) => setUnit(e.target.value as 'minutes' | 'hours')}>
                <option value="minutes">minutes</option>
                <option value="hours">hours</option>
              </select>
            </div>
          )}
        </div>

        <Field label="Name" hint="Optional. Shown in the log and in notifications.">
          <input className="input" maxLength={60} value={t.name} onChange={(e) => setT({ ...t, name: e.target.value })} placeholder={action.label} />
        </Field>
      </div>
    </Modal>
  );
}

function AutoStopCard({ s, view, onSave, busy }: { s: ServerSummary; view: ScheduleView; onSave: (a: AutoStopSettings) => void; busy: boolean }) {
  const [a, setA] = useState(view.autoStop);
  useEffect(() => setA(view.autoStop), [view.autoStop.enabled, view.autoStop.minutes, view.autoStop.wakeOnJoin]);
  const dirty = a.enabled !== view.autoStop.enabled || a.minutes !== view.autoStop.minutes || !!a.wakeOnJoin !== !!view.autoStop.wakeOnJoin;
  return (
    <Card title={<span className="flex items-center gap-2"><Moon className="size-4 text-violet-300" /> Stop when empty</span>}>
      <div className="space-y-4 text-sm">
        <Toggle checked={a.enabled} onChange={(v) => setA({ ...a, enabled: v })} label="Stop the server when nobody is online" description="Saves memory and CPU when nobody is playing." />
        {a.enabled && (
          <>
            <div className="flex items-center gap-2">
              After
              <input type="number" className="input w-24" min={1} max={1440} value={a.minutes} onChange={(e) => setA({ ...a, minutes: Number(e.target.value) || 1 })} />
              minutes with nobody online
            </div>
            {view.canWakeOnJoin ? (
              <Toggle checked={!!a.wakeOnJoin} onChange={(v) => setA({ ...a, wakeOnJoin: v })} label="Start again when someone joins" description="While stopped, the server shows as sleeping in the multiplayer list. Joining starts it; players rejoin about a minute later." />
            ) : (
              <p className="text-xs text-muted">
                {s.edition === 'bedrock' ? 'Start on join is not available for Bedrock: players start it from Blockhost, or with a scheduled start.' : 'Start on join is not available for this server type.'}
              </p>
            )}
          </>
        )}
        {view.sleeping && <p className="rounded-lg border border-violet-400/30 bg-violet-400/10 px-3 py-2 text-violet-100">{view.waking ? 'Sleeping: the server starts when a player joins.' : 'Stopped by auto-stop.'}</p>}
        {!view.sleeping && a.enabled && view.emptyForMs !== null && view.emptyForMs > 60_000 && s.state === 'running' && (
          <p className="text-xs text-muted">Nobody online for {fmtDuration(view.emptyForMs)}.</p>
        )}
        {dirty && (
          <button className="btn-primary btn-sm" disabled={busy} onClick={() => onSave(a)}>{busy && <Spinner />} Save</button>
        )}
      </div>
    </Card>
  );
}

export function Schedule({ s }: { s: ServerSummary }) {
  const qc = useQueryClient();
  const toast = useToast();
  const can = useCan();
  const key = ['schedule', s.id];
  const { data } = useQuery({ queryKey: key, queryFn: () => api.get<ScheduleView>(`/api/servers/${s.id}/schedule`), refetchInterval: 15_000 });
  const [editing, setEditing] = useState<ScheduledTask | null>(null);
  const [removing, setRemoving] = useState<ScheduledTask | null>(null);

  const save = useMutation({
    mutationFn: (body: { tasks?: ScheduledTask[]; autoStop?: AutoStopSettings }) => api.put<ScheduleView>(`/api/servers/${s.id}/schedule`, body),
    onSuccess: (v) => {
      qc.setQueryData(key, v);
      setEditing(null);
      setRemoving(null);
      toast.success('Saved');
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const run = useMutation({
    mutationFn: (t: ScheduledTask) => api.post(`/api/servers/${s.id}/schedule/${t.id}/run`),
    onSuccess: () => {
      toast.success('Started: watch the console for progress');
      setTimeout(() => qc.invalidateQueries({ queryKey: key }), 1500);
    },
    onError: (e) => toast.error((e as Error).message),
  });

  if (!data)
    return (
      <div className="flex justify-center py-20">
        <Spinner />
      </div>
    );

  const strip = ({ nextRunAt: _n, running: _r, ...t }: ScheduledTask) => t;
  const tasks = data.tasks.map(strip);
  const put = (next: ScheduledTask[]) => save.mutate({ tasks: next });
  const upsert = (t: ScheduledTask) => put(t.id ? tasks.map((x) => (x.id === t.id ? strip(t) : x)) : [...tasks, t]);
  const blank: ScheduledTask = { name: '', enabled: true, action: 'restart', when: { kind: 'daily', time: '04:00' }, warnMinutes: 5 };

  return (
    <div className="space-y-5">
      <Card
        title={<span className="flex items-center gap-2"><CalendarClock className="size-4 text-accent" /> Scheduled tasks</span>}
        action={<button className="btn-primary btn-sm" onClick={() => setEditing(blank)}><Plus className="size-3.5" /> Add task</button>}
        padded={false}
      >
        {data.tasks.length ? (
          <ul>
            {data.tasks.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center gap-3 border-b border-line/60 px-5 py-3 last:border-0">
                <MiniSwitch on={t.enabled} busy={save.isPending} onChange={(v) => put(tasks.map((x) => (x.id === t.id ? { ...x, enabled: v } : x)))} title={t.enabled ? 'On' : 'Off'} />
                <div className="min-w-0 flex-1">
                  <p className="font-medium">
                    {t.name}
                    <span className="ml-2 text-xs font-normal text-muted">{describe(t)}</span>
                  </p>
                  {detail(t) && <p className="truncate font-mono text-xs text-muted">{detail(t)}</p>}
                  <p className="text-xs text-muted">
                    {t.running ? (
                      <span className="text-sky-300">Running now…</span>
                    ) : t.enabled && t.nextRunAt ? (
                      <>Next: {new Date(t.nextRunAt).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}</>
                    ) : (
                      'Off'
                    )}
                    {t.lastRunAt && (
                      <>
                        {' · '}Last: {timeAgo(t.lastRunAt)}{' '}
                        {t.lastResult && <span className={RESULT_CLS[t.lastResult]}>{t.lastResult}{t.lastMessage ? ` (${t.lastMessage})` : ''}</span>}
                      </>
                    )}
                  </p>
                </div>
                <div className="flex gap-1">
                  <button className="btn-ghost btn-sm" title="Run now" disabled={run.isPending || t.running} onClick={() => run.mutate(t)}><Play className="size-4" /></button>
                  <button className="btn-ghost btn-sm" title="Edit" onClick={() => setEditing(strip(t))}><Pencil className="size-4" /></button>
                  <button className="btn-ghost btn-sm text-rose-300" title="Remove" onClick={() => setRemoving(t)}><Trash2 className="size-4" /></button>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState icon={CalendarClock} title="No scheduled tasks" description="Restart every night with a warning in chat, run commands, post reminders or take extra backups." action={<button className="btn-primary" onClick={() => setEditing(blank)}><Plus className="size-4" /> Add task</button>} />
        )}
        <p className="border-t border-line px-5 py-2.5 text-xs text-muted">Times are in {data.timezone} (set TZ in docker-compose.yml to change it). Automatic backups are still set under Settings → Backups.</p>
      </Card>

      {can('servers:power') && <AutoStopCard s={s} view={data} busy={save.isPending} onSave={(a) => save.mutate({ autoStop: a })} />}

      {editing && <TaskEditor task={editing} busy={save.isPending} onSave={upsert} onClose={() => setEditing(null)} />}
      <ConfirmModal open={!!removing} onClose={() => setRemoving(null)} onConfirm={() => removing && put(tasks.filter((x) => x.id !== removing.id))} title={`Remove "${removing?.name}"?`} body="It will no longer run." confirmLabel="Remove" danger busy={save.isPending} />
    </div>
  );
}
