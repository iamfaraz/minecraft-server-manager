import { useInfiniteQuery } from '@tanstack/react-query';
import { ScrollText } from 'lucide-react';
import { useState } from 'react';
import { api } from '../lib/api';
import { timeAgo } from '../lib/format';
import type { AuditEntry } from '../lib/types';
import { Card, EmptyState, Spinner } from '../components/ui';
import { useServers } from '../hooks/useServers';

const PAGE = 100;
const VIA_LABEL: Record<AuditEntry['via'], string> = { session: 'Web', token: 'API token', mcp: 'MCP', system: 'Blockhost' };

export function Audit() {
  const { data: servers = [] } = useServers();
  const [server, setServer] = useState('');
  const [actor, setActor] = useState('');
  const q = useInfiniteQuery({
    queryKey: ['audit', server, actor],
    initialPageParam: '',
    queryFn: ({ pageParam }) => {
      const p = new URLSearchParams({ limit: String(PAGE) });
      if (server) p.set('server', server);
      if (actor.trim()) p.set('actor', actor.trim());
      if (pageParam) p.set('before', pageParam);
      return api.get<{ entries: AuditEntry[] }>(`/api/audit?${p}`);
    },
    getNextPageParam: (last) => (last.entries.length < PAGE ? undefined : last.entries[last.entries.length - 1].at),
    refetchInterval: 15_000,
  });
  const entries = q.data?.pages.flatMap((p) => p.entries) ?? [];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Audit log</h1>
        <p className="mt-1 text-sm text-muted">Every change made through the web app, API tokens and MCP, and every sign-in. Passwords and file contents are never recorded.</p>
      </div>

      <div className="flex flex-wrap gap-3">
        <select className="input w-auto" value={server} onChange={(e) => setServer(e.target.value)}>
          <option value="">All servers</option>
          {servers.map((s) => (
            <option key={s.id} value={s.id}>{s.name}</option>
          ))}
        </select>
        <input className="input w-56" placeholder="Who (username or token name)" value={actor} onChange={(e) => setActor(e.target.value)} />
      </div>

      <Card padded={false}>
        {q.isLoading ? (
          <div className="flex justify-center py-12"><Spinner /></div>
        ) : entries.length ? (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs uppercase tracking-wider text-muted">
                  <th className="px-5 py-3 font-medium">When</th>
                  <th className="px-3 py-3 font-medium">Who</th>
                  <th className="px-3 py-3 font-medium">What</th>
                  <th className="px-3 py-3 font-medium">Server</th>
                  <th className="px-5 py-3 font-medium">Result</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((e, i) => {
                  const failed = (e.status ?? 200) >= 400;
                  return (
                    <tr key={`${e.at}-${i}`} className="border-b border-line/60 align-top last:border-0">
                      <td className="whitespace-nowrap px-5 py-2.5 text-muted" title={new Date(e.at).toLocaleString()}>{timeAgo(e.at)}</td>
                      <td className="px-3 py-2.5">
                        <span className="font-medium">{e.actor}</span>
                        <span className="ml-1.5 text-xs text-muted">{VIA_LABEL[e.via] ?? e.via}</span>
                      </td>
                      <td className="px-3 py-2.5">
                        {e.action}
                        {e.detail && <span className="mt-0.5 block break-all font-mono text-xs text-muted">{e.detail}</span>}
                      </td>
                      <td className="px-3 py-2.5 text-muted">{e.serverName ?? e.serverId ?? '—'}</td>
                      <td className={`px-5 py-2.5 font-mono text-xs ${failed ? 'text-rose-300' : 'text-emerald-300'}`} title={e.ip ? `From ${e.ip}` : undefined}>
                        {failed ? (e.status === 403 || e.status === 401 ? `refused ${e.status}` : `failed ${e.status}`) : 'ok'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState icon={ScrollText} title="Nothing recorded yet" description="Changes show up here as soon as someone makes one." />
        )}
      </Card>
      {q.hasNextPage && (
        <div className="flex justify-center">
          <button className="btn-secondary" disabled={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>
            {q.isFetchingNextPage && <Spinner />} Show older
          </button>
        </div>
      )}
    </div>
  );
}
