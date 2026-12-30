import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bot } from 'lucide-react';
import { useState } from 'react';
import { api } from '../lib/api';
import { Card, Spinner } from './ui';
import { useToast } from './Toast';

type BotStatus = { configured: boolean; state: 'off' | 'connecting' | 'ready' | 'error'; error: string | null; bot: string | null };

/** The Discord bot used by the chat bridge (owner only). Each server picks its channel on its Share tab. */
export function DiscordBotCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['discord-bot'], queryFn: () => api.get<BotStatus>('/api/discord'), refetchInterval: 10_000 });
  const [token, setToken] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (t: string) => api.put<BotStatus>('/api/discord', { token: t }),
    onSuccess: (s) => {
      qc.setQueryData(['discord-bot'], s);
      setToken(null);
      toast.success(s.configured ? 'Bot token saved' : 'Bot removed');
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const s = q.data;
  return (
    <Card title={<span className="flex items-center gap-2"><Bot className="size-4 text-indigo-300" /> Discord chat bridge bot</span>}>
      <div className="space-y-3 text-sm">
        <p className="text-muted">
          A bot relays chat between servers and Discord channels (choose the channel on a server&apos;s Share tab). Create one at discord.com/developers → New Application → Bot: copy its token, turn on <b>Message Content Intent</b>, then invite it to your Discord server with the Send Messages and Read Message History permissions.
        </p>
        {s && (
          <p>
            {!s.configured ? <span className="text-muted">No bot set.</span> : s.state === 'ready' ? <span className="text-emerald-300">Connected as {s.bot}</span> : s.state === 'error' ? <span className="text-rose-300">{s.error}</span> : s.state === 'off' ? <span className="text-muted">Saved: connects when a server turns on its chat bridge.</span> : <span className="text-amber-300">Connecting…</span>}
          </p>
        )}
        {token === null ? (
          <div className="flex gap-2">
            <button className="btn-secondary btn-sm" onClick={() => setToken('')}>{s?.configured ? 'Replace token' : 'Set bot token'}</button>
            {s?.configured && <button className="btn-ghost btn-sm text-rose-300" disabled={save.isPending} onClick={() => save.mutate('')}>Remove bot</button>}
          </div>
        ) : (
          <div className="flex gap-2">
            <input className="input font-mono" type="password" autoComplete="off" placeholder="Bot token" value={token} onChange={(e) => setToken(e.target.value)} />
            <button className="btn-primary btn-sm shrink-0" disabled={!token.trim() || save.isPending} onClick={() => save.mutate(token)}>{save.isPending && <Spinner />} Save</button>
            <button className="btn-ghost btn-sm" onClick={() => setToken(null)}>Cancel</button>
          </div>
        )}
      </div>
    </Card>
  );
}
