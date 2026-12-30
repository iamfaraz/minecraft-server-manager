import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, ExternalLink, Globe, MessagesSquare, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../lib/api';
import { copy } from '../../lib/format';
import { useMe } from '../../lib/me';
import type { ServerSummary } from '../../lib/types';
import { Card, Field, Spinner, Toggle } from '../../components/ui';
import { useToast } from '../../components/Toast';

type PublicPage = { enabled: boolean; token: string; showPlayers: boolean; address?: string; message?: string };
type ChatState = { chatBridge: { enabled: boolean; channelId: string; joins: boolean }; bot: { configured: boolean; state: string; error: string | null; bot: string | null } };

function PublicPageCard({ s }: { s: ServerSummary & { publicPage?: PublicPage } }) {
  const qc = useQueryClient();
  const toast = useToast();
  const cur = s.publicPage;
  const [form, setForm] = useState({ showPlayers: cur?.showPlayers ?? true, address: cur?.address ?? '', message: cur?.message ?? '' });
  useEffect(() => setForm({ showPlayers: cur?.showPlayers ?? true, address: cur?.address ?? '', message: cur?.message ?? '' }), [cur?.token, cur?.showPlayers, cur?.address, cur?.message]);
  const save = useMutation({
    mutationFn: (body: Partial<PublicPage> & { newLink?: boolean }) => api.put<PublicPage>(`/api/servers/${s.id}/public`, body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['servers'] });
      toast.success('Saved');
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const link = cur ? `${location.origin}/s/${cur.token}` : '';
  const dirty = !!cur && (form.showPlayers !== cur.showPlayers || form.address !== (cur.address ?? '') || form.message !== (cur.message ?? ''));

  return (
    <Card title={<span className="flex items-center gap-2"><Globe className="size-4 text-accent" /> Public status page</span>}>
      <div className="space-y-4 text-sm">
        <p className="text-muted">A page friends can open without logging in: whether the server is up, who is online, and step-by-step joining for Java, Bedrock and consoles. Only people with the link can open it.</p>
        <Toggle checked={!!cur?.enabled} onChange={(v) => save.mutate({ enabled: v })} label="Share a status page" disabled={save.isPending} />
        {cur?.enabled && (
          <>
            <div className="flex items-center gap-2 rounded-xl border border-line bg-black/30 px-3 py-2">
              <span className="min-w-0 flex-1 truncate font-mono text-xs">{link}</span>
              <button className="btn-ghost btn-sm" title="Copy link" onClick={() => copy(link).then(() => toast.success('Link copied'))}><Copy className="size-4" /></button>
              <a className="btn-ghost btn-sm" href={link} target="_blank" rel="noreferrer" title="Open"><ExternalLink className="size-4" /></a>
              <button className="btn-ghost btn-sm" title="Make a new link (the old one stops working)" onClick={() => confirm('Make a new link? The old link stops working.') && save.mutate({ newLink: true })}><RefreshCw className="size-4" /></button>
            </div>
            <Toggle checked={form.showPlayers} onChange={(v) => setForm({ ...form, showPlayers: v })} label="Show player names" description="Off shows only how many are online." />
            <Field label="Address to show" hint={s.address?.remote?.length ? `Leave empty to show ${s.address.remote[0]} (remote play).` : 'For example your domain or public IP with port. Leave empty if you use remote play.'}>
              <input className="input font-mono" value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} placeholder="play.example.com" />
            </Field>
            <Field label="Message" hint="Optional: rules, events, a Discord invite.">
              <input className="input" maxLength={300} value={form.message} onChange={(e) => setForm({ ...form, message: e.target.value })} />
            </Field>
            {dirty && <button className="btn-primary btn-sm" disabled={save.isPending} onClick={() => save.mutate(form)}>{save.isPending && <Spinner />} Save</button>}
          </>
        )}
      </div>
    </Card>
  );
}

function ChatBridgeCard({ s }: { s: ServerSummary }) {
  const qc = useQueryClient();
  const toast = useToast();
  const me = useMe();
  const key = ['chat-bridge', s.id];
  const q = useQuery({ queryKey: key, queryFn: () => api.get<ChatState>(`/api/servers/${s.id}/chat-bridge`), refetchInterval: 15_000 });
  const [channelId, setChannelId] = useState('');
  useEffect(() => {
    if (q.data) setChannelId(q.data.chatBridge.channelId);
  }, [q.data?.chatBridge.channelId]);
  const save = useMutation({
    mutationFn: (body: Partial<ChatState['chatBridge']>) => api.put<ChatState>(`/api/servers/${s.id}/chat-bridge`, body),
    onSuccess: (r) => {
      qc.setQueryData(key, r);
      toast.success('Saved');
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const test = useMutation({ mutationFn: () => api.post(`/api/servers/${s.id}/chat-bridge/test`, { channelId }), onSuccess: () => toast.success('Test message sent to Discord'), onError: (e) => toast.error((e as Error).message) });

  const d = q.data;
  return (
    <Card title={<span className="flex items-center gap-2"><MessagesSquare className="size-4 text-indigo-300" /> Discord chat bridge</span>}>
      {!d ? (
        <div className="flex justify-center py-6"><Spinner /></div>
      ) : !d.bot.configured ? (
        <p className="text-sm text-muted">
          Relays chat between the game and a Discord channel. It needs a Discord bot, set up once by the owner{me.owner ? <> on the <Link className="text-accent hover:underline" to="/notifications">Notifications</Link> page</> : ''}.
        </p>
      ) : (
        <div className="space-y-4 text-sm">
          <p className="text-muted">
            Messages in the channel appear in game. {s.edition === 'java' ? 'Chat from the game is posted to the channel.' : 'Bedrock does not print chat to its console, so from the game only joins, leaves, starts and stops are posted.'}
            {' '}Bot: {d.bot.bot ?? 'connecting'}{d.bot.state === 'error' && d.bot.error ? <span className="text-rose-300"> · {d.bot.error}</span> : d.bot.state === 'ready' ? <span className="text-emerald-300"> · connected</span> : null}
          </p>
          <Field label="Discord channel id" hint="In Discord: User Settings → Advanced → Developer Mode on, then right-click the channel → Copy Channel ID. The bot must be in that server and allowed to post there.">
            <div className="flex gap-2">
              <input className="input font-mono" value={channelId} onChange={(e) => setChannelId(e.target.value.trim())} placeholder="123456789012345678" />
              <button className="btn-secondary btn-sm shrink-0" disabled={!channelId || test.isPending} onClick={() => test.mutate()}>{test.isPending && <Spinner />} Test</button>
            </div>
          </Field>
          {channelId !== d.chatBridge.channelId && <button className="btn-primary btn-sm" disabled={save.isPending} onClick={() => save.mutate({ channelId })}>Save channel</button>}
          <Toggle checked={d.chatBridge.enabled} disabled={save.isPending || !d.chatBridge.channelId} onChange={(v) => save.mutate({ enabled: v })} label="Relay chat" />
          <Toggle checked={d.chatBridge.joins} disabled={save.isPending} onChange={(v) => save.mutate({ joins: v })} label="Post joins and leaves" />
        </div>
      )}
    </Card>
  );
}

export function Share({ s }: { s: ServerSummary }) {
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <PublicPageCard s={s} />
      <ChatBridgeCard s={s} />
    </div>
  );
}
