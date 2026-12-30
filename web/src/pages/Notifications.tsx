import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, BellOff, Pencil, Plus, Send, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { api } from '../lib/api';
import { timeAgo } from '../lib/format';
import type { Alert, AlertKindInfo, ChannelKind, NotifyChannel } from '../lib/types';
import { Card, ConfirmModal, EmptyState, Field, Modal, Segmented, Spinner, Toggle } from '../components/ui';
import { useToast } from '../components/Toast';
import { useServers } from '../hooks/useServers';
import { DiscordBotCard } from '../components/DiscordBotCard';
import { PushCard } from '../components/PushCard';

const KIND_LABEL: Record<ChannelKind, string> = { discord: 'Discord', webhook: 'Webhook', ntfy: 'ntfy (phone push)', webpush: 'Browser push' };
const URL_HINT: Record<ChannelKind, string> = {
  webpush: '',
  discord: 'In Discord: channel settings → Integrations → Webhooks → New webhook → Copy webhook URL.',
  webhook: 'Blockhost POSTs JSON: { event, level, title, message, server, fields, at }.',
  ntfy: 'Pick a hard-to-guess topic, e.g. https://ntfy.sh/blockhost-7f3k2q, and subscribe to it in the ntfy app.',
};
const LEVEL_CLS: Record<Alert['level'], string> = { info: 'bg-sky-400', warning: 'bg-amber-400', error: 'bg-rose-500' };

type Draft = { id?: string; name: string; kind: ChannelKind; url: string; events: string[]; servers: string[] };

function ChannelEditor({ draft, kinds, onClose }: { draft: Draft; kinds: AlertKindInfo[]; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { data: servers = [] } = useServers();
  const [d, setD] = useState<Draft>(draft);
  const groups = useMemo(() => [...new Set(kinds.map((k) => k.group))], [kinds]);
  const save = useMutation({
    mutationFn: () => {
      const body = d.kind === 'webpush' ? { name: d.name, events: d.events, servers: d.servers.length ? d.servers : null } : { name: d.name, kind: d.kind, url: d.url, events: d.events, servers: d.servers.length ? d.servers : null };
      return d.id ? api.put<NotifyChannel>(`/api/notifications/channels/${d.id}`, body) : api.post<NotifyChannel>('/api/notifications/channels', body);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['notifications'] });
      toast.success(d.id ? 'Channel saved' : 'Channel added. Send a test to check it.');
      onClose();
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  return (
    <Modal
      open
      wide
      onClose={onClose}
      title={d.id ? `Edit ${draft.name}` : 'Add a notification channel'}
      footer={
        <>
          <button className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button className="btn-primary" disabled={!d.url || !d.events.length || save.isPending} onClick={() => save.mutate()}>
            {save.isPending && <Spinner />} Save
          </button>
        </>
      }
    >
      <div className="space-y-4">
        {d.kind !== 'webpush' && <Segmented value={d.kind} onChange={(kind) => setD({ ...d, kind })} options={(Object.keys(KIND_LABEL) as ChannelKind[]).filter((k) => k !== 'webpush').map((k) => ({ value: k, label: KIND_LABEL[k] }))} />}
        <div className="grid gap-4 sm:grid-cols-[1fr_2fr]">
          <Field label="Name">
            <input className="input" placeholder={KIND_LABEL[d.kind]} value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} />
          </Field>
          {d.kind !== 'webpush' && (
            <Field label="URL" hint={URL_HINT[d.kind]}>
              <input className="input font-mono text-xs" placeholder={d.kind === 'discord' ? 'https://discord.com/api/webhooks/…' : d.kind === 'ntfy' ? 'https://ntfy.sh/your-topic' : 'https://…'} value={d.url} onChange={(e) => setD({ ...d, url: e.target.value })} />
            </Field>
          )}
        </div>
        <div>
          <p className="mb-2 text-sm font-medium">What to send</p>
          <div className="grid gap-3 sm:grid-cols-2">
            {groups.map((g) => (
              <div key={g} className="rounded-xl border border-line bg-white/[0.02] p-3">
                <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted">{g}</p>
                {kinds
                  .filter((k) => k.group === g)
                  .map((k) => (
                    <label key={k.kind} className="flex cursor-pointer items-start gap-2 py-1 text-sm" title={k.description}>
                      <input type="checkbox" className="mt-0.5" checked={d.events.includes(k.kind)} onChange={() => setD({ ...d, events: toggle(d.events, k.kind) })} />
                      <span>
                        {k.label}
                        <span className="block text-xs text-muted">{k.description}</span>
                      </span>
                    </label>
                  ))}
              </div>
            ))}
          </div>
        </div>
        <div>
          <p className="mb-2 text-sm font-medium">Servers</p>
          <div className="flex flex-wrap gap-2">
            <button className={d.servers.length ? 'chip border-line text-muted' : 'chip border-accent/40 bg-accent/10 text-ink'} onClick={() => setD({ ...d, servers: [] })}>
              All servers
            </button>
            {servers.map((s) => (
              <button key={s.id} className={d.servers.includes(s.id) ? 'chip border-accent/40 bg-accent/10 text-ink' : 'chip border-line text-muted'} onClick={() => setD({ ...d, servers: toggle(d.servers, s.id) })}>
                {s.name}
              </button>
            ))}
          </div>
        </div>
      </div>
    </Modal>
  );
}

export function AlertList({ alerts, showServer = true }: { alerts: Alert[]; showServer?: boolean }) {
  if (!alerts.length) return <EmptyState icon={Bell} title="Nothing yet" description="Crashes, lag, backups and the other events show up here as they happen." />;
  return (
    <ul className="divide-y divide-line/60">
      {alerts.map((a) => (
        <li key={a.id} className="flex items-start gap-3 px-5 py-2.5 text-sm">
          <span className={`mt-1.5 inline-block size-2 shrink-0 rounded-full ${LEVEL_CLS[a.level]}`} />
          <div className="min-w-0 flex-1">
            <p>
              {showServer && a.serverName && <span className="text-muted">{a.serverName} · </span>}
              <span className="font-medium">{a.title}</span>
            </p>
            <p className="text-xs text-muted">{a.message}</p>
          </div>
          <span className="shrink-0 text-xs text-muted" title={new Date(a.at).toLocaleString()}>
            {timeAgo(a.at)}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function Notifications() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['notifications'], queryFn: () => api.get<{ channels: NotifyChannel[]; kinds: AlertKindInfo[] }>('/api/notifications') });
  const alerts = useQuery({ queryKey: ['alerts'], queryFn: () => api.get<{ alerts: Alert[] }>('/api/alerts?limit=100'), refetchInterval: 15_000 });
  const [editing, setEditing] = useState<Draft | null>(null);
  const [removing, setRemoving] = useState<NotifyChannel | null>(null);
  const kinds = q.data?.kinds ?? [];

  const update = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Partial<NotifyChannel> }) => api.put(`/api/notifications/channels/${id}`, body),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }),
    onError: (e) => toast.error((e as Error).message),
  });
  const test = useMutation({
    mutationFn: (id: string) => api.post<{ ok: boolean; error?: string }>(`/api/notifications/channels/${id}/test`),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['notifications'] });
      if (r.ok) toast.success('Test sent. Check that it arrived.');
      else toast.error(`Could not send: ${r.error}`);
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/api/notifications/channels/${id}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['notifications'] });
      setRemoving(null);
      toast.success('Channel removed');
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const blank = (): Draft => ({ name: '', kind: 'discord', url: '', events: kinds.filter((k) => k.default).map((k) => k.kind), servers: [] });
  const labelOf = (kind: string) => kinds.find((k) => k.kind === kind)?.label ?? kind;

  return (
    <div className="fade-up mx-auto max-w-5xl space-y-5">
      <div>
        <h1 className="text-xl font-semibold">Notifications</h1>
        <p className="text-sm text-muted">Get told about crashes, lag, backups and players on Discord, your phone or any webhook, without keeping Blockhost open.</p>
      </div>

      <Card
        title="Channels"
        padded={false}
        action={
          <button className="btn-primary btn-sm" disabled={!q.data} onClick={() => setEditing(blank())}>
            <Plus className="size-3.5" /> Add channel
          </button>
        }
      >
        {q.isLoading ? (
          <div className="flex justify-center py-10">
            <Spinner />
          </div>
        ) : !q.data?.channels.length ? (
          <EmptyState icon={BellOff} title="No channels yet" description="Add a Discord webhook, an ntfy topic for phone push, or any webhook URL." />
        ) : (
          <ul className="divide-y divide-line/60">
            {q.data.channels.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                <Toggle checked={c.enabled} onChange={(enabled) => update.mutate({ id: c.id, body: { enabled } })} />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">
                    {c.name} <span className="chip ml-1 border-line text-muted">{KIND_LABEL[c.kind]}</span>
                  </p>
                  <p className="truncate text-xs text-muted">
                    {c.events.map(labelOf).join(', ') || 'Nothing selected'}
                    {c.servers?.length ? ` · ${c.servers.length} server${c.servers.length === 1 ? '' : 's'}` : ' · all servers'}
                  </p>
                  {c.lastError ? (
                    <p className="text-xs text-rose-300">
                      Last delivery failed {timeAgo(c.lastError.at)}: {c.lastError.message}
                    </p>
                  ) : c.lastSentAt ? (
                    <p className="text-xs text-emerald-300/80">Last sent {timeAgo(c.lastSentAt)}</p>
                  ) : null}
                </div>
                <div className="flex gap-1">
                  <button className="btn-ghost btn-sm" disabled={test.isPending} onClick={() => test.mutate(c.id)}>
                    {test.isPending && test.variables === c.id ? <Spinner /> : <Send className="size-3.5" />} Test
                  </button>
                  <button className="btn-ghost btn-sm" onClick={() => setEditing({ id: c.id, name: c.name, kind: c.kind, url: c.url, events: c.events, servers: c.servers ?? [] })}>
                    <Pencil className="size-3.5" /> Edit
                  </button>
                  <button className="btn-ghost btn-sm text-rose-300" onClick={() => setRemoving(c)}>
                    <Trash2 className="size-3.5" />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="Recent events" padded={false}>
        {alerts.isLoading ? (
          <div className="flex justify-center py-10">
            <Spinner />
          </div>
        ) : (
          <AlertList alerts={alerts.data?.alerts ?? []} />
        )}
      </Card>

      <PushCard />
      <DiscordBotCard />

      {editing && <ChannelEditor draft={editing} kinds={kinds} onClose={() => setEditing(null)} />}
      <ConfirmModal open={!!removing} onClose={() => setRemoving(null)} onConfirm={() => removing && remove.mutate(removing.id)} title={`Remove "${removing?.name}"?`} body="Blockhost stops sending to it. The webhook itself is not deleted." confirmLabel="Remove" danger busy={remove.isPending} />
    </div>
  );
}
