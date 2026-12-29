import { useMutation, useQuery } from '@tanstack/react-query';
import { ChevronRight, File, Folder } from 'lucide-react';
import { useMemo, useState } from 'react';
import { api } from '../lib/api';
import { fmtBytes, fmtDate } from '../lib/format';
import type { ArchiveEntry, BackupMeta, ServerSummary } from '../lib/types';
import { Modal, Spinner } from './ui';
import { useToast } from './Toast';

/** Browse a backup and put chosen files or folders back into the server folder. */
export function BackupFiles({ s, backup, onClose }: { s: ServerSummary; backup: BackupMeta; onClose: () => void }) {
  const toast = useToast();
  const q = useQuery({ queryKey: ['backup-files', s.id, backup.id], queryFn: () => api.get<{ entries: ArchiveEntry[]; truncated: boolean }>(`/api/servers/${s.id}/backups/${backup.id}/files`) });
  const [cwd, setCwd] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [filter, setFilter] = useState('');

  const children = useMemo(() => {
    const entries = q.data?.entries ?? [];
    const map = new Map<string, { name: string; path: string; dir: boolean; size: number }>();
    const prefix = cwd ? `${cwd}/` : '';
    for (const e of entries) {
      if (!e.path.startsWith(prefix) || e.path === cwd) continue;
      const rest = e.path.slice(prefix.length);
      const name = rest.split('/')[0];
      const p = prefix + name;
      const isDir = rest.includes('/') || e.dir;
      const cur = map.get(p);
      map.set(p, { name, path: p, dir: isDir || !!cur?.dir, size: (cur?.size ?? 0) + (e.dir ? 0 : e.size) });
    }
    const f = filter.trim().toLowerCase();
    return [...map.values()].filter((c) => !f || c.name.toLowerCase().includes(f)).sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1));
  }, [q.data, cwd, filter]);

  const restore = useMutation({
    mutationFn: () => api.post<{ restored: string[] }>(`/api/servers/${s.id}/backups/${backup.id}/restore-files`, { paths: picked }),
    onSuccess: (r) => {
      toast.success(`Restored ${r.restored.length} item${r.restored.length === 1 ? '' : 's'}`);
      onClose();
    },
    onError: (e) => toast.error((e as Error).message),
  });

  const crumbs = cwd ? cwd.split('/') : [];
  const toggle = (p: string) => setPicked((x) => (x.includes(p) ? x.filter((y) => y !== p) : [...x.filter((y) => !y.startsWith(`${p}/`)), p]));
  const covered = (p: string) => picked.some((x) => p === x || p.startsWith(`${x}/`));

  return (
    <Modal
      open
      wide
      onClose={onClose}
      title={`Files in "${backup.label}"`}
      footer={
        <>
          <span className="mr-auto text-xs text-muted">{picked.length ? `${picked.length} selected` : 'Tick files or folders to restore'}</span>
          <button className="btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={!picked.length || restore.isPending} onClick={() => restore.mutate()}>{restore.isPending && <Spinner />} Restore selected</button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-xs text-muted">From {fmtDate(backup.createdAt)}. Restoring replaces the same files in the server folder; folders are replaced as a whole. World files can only be restored while the server is stopped.</p>
        <div className="flex flex-wrap items-center gap-1 text-sm">
          <button className="rounded px-1.5 py-0.5 hover:bg-white/10" onClick={() => setCwd('')}>Backup</button>
          {crumbs.map((c, i) => (
            <span key={i} className="flex items-center gap-1">
              <ChevronRight className="size-3.5 text-muted" />
              <button className="rounded px-1.5 py-0.5 hover:bg-white/10" onClick={() => setCwd(crumbs.slice(0, i + 1).join('/'))}>{c}</button>
            </span>
          ))}
          <input className="input ml-auto h-8 w-44 text-sm" placeholder="Filter this folder" value={filter} onChange={(e) => setFilter(e.target.value)} />
        </div>
        <div className="max-h-[50vh] overflow-y-auto rounded-xl border border-line">
          {q.isLoading ? (
            <div className="flex justify-center py-10"><Spinner /></div>
          ) : q.error ? (
            <p className="p-4 text-sm text-rose-300">{(q.error as Error).message}</p>
          ) : !children.length ? (
            <p className="p-4 text-sm text-muted">Nothing here.</p>
          ) : (
            <ul className="divide-y divide-line/60 text-sm">
              {children.map((c) => (
                <li key={c.path} className="flex items-center gap-3 px-3 py-1.5">
                  <input type="checkbox" checked={covered(c.path)} disabled={covered(c.path) && !picked.includes(c.path)} onChange={() => toggle(c.path)} />
                  {c.dir ? (
                    <button className="flex min-w-0 flex-1 items-center gap-2 text-left hover:text-accent" onClick={() => { setCwd(c.path); setFilter(''); }}>
                      <Folder className="size-4 shrink-0 text-amber-300/80" /> <span className="truncate">{c.name}</span>
                    </button>
                  ) : (
                    <span className="flex min-w-0 flex-1 items-center gap-2">
                      <File className="size-4 shrink-0 text-muted" /> <span className="truncate">{c.name}</span>
                    </span>
                  )}
                  <span className="shrink-0 font-mono text-xs text-muted">{fmtBytes(c.size)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
        {q.data?.truncated && <p className="text-xs text-amber-300">This backup has very many files; only the first 20,000 are listed.</p>}
      </div>
    </Modal>
  );
}
