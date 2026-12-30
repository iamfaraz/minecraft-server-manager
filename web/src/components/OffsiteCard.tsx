import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CloudUpload } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import type { OffsiteSettings, OffsiteStatus } from '../lib/types';
import { Card, Field, Spinner, Toggle } from './ui';
import { useToast } from './Toast';

const EXAMPLE = `[b2]
type = b2
account = 0012345abcdef
key = K001xxxxxxxxxxxxxxxxxxxx`;

/** Owner settings for copying backups to off-site storage with rclone. */
export function OffsiteCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['offsite'], queryFn: () => api.get<OffsiteStatus>('/api/offsite') });
  const [form, setForm] = useState<OffsiteSettings | null>(null);
  const [conf, setConf] = useState<string | null>(null);
  useEffect(() => {
    if (q.data && !form) setForm(q.data.settings);
  }, [q.data, form]);

  const done = (msg: string) => (s: OffsiteStatus) => {
    qc.setQueryData(['offsite'], s);
    setForm(s.settings);
    toast.success(msg);
  };
  const save = useMutation({ mutationFn: (body: OffsiteSettings) => api.put<OffsiteStatus>('/api/offsite', body), onSuccess: done('Saved'), onError: (e) => toast.error((e as Error).message) });
  const saveConf = useMutation({
    mutationFn: (text: string) => api.put<OffsiteStatus>('/api/offsite/config', { text }),
    onSuccess: (s) => {
      setConf(null);
      done('rclone config saved')(s);
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const test = useMutation({ mutationFn: () => api.post<{ ok: boolean; listing: number }>('/api/offsite/test'), onSuccess: () => toast.success('Connection works: a test file was written and removed'), onError: (e) => toast.error((e as Error).message) });

  const s = q.data;
  return (
    <Card title={<span className="flex items-center gap-2"><CloudUpload className="size-4 text-violet-300" /> Off-site backups</span>}>
      {!s || !form ? (
        <div className="flex justify-center py-6"><Spinner /></div>
      ) : !s.available ? (
        <p className="text-sm text-amber-300">rclone is not installed in this image. Update to the latest Blockhost image to use off-site backups.</p>
      ) : (
        <div className="space-y-5 text-sm">
          <p className="text-muted">
            Copy backups to cloud storage with rclone ({s.version}): Backblaze B2, S3, Google Drive, Dropbox, SFTP and more. Backups are uploaded to <span className="font-mono">remote/server-id/</span> after they are taken. A copy away from this machine protects your worlds if its disk fails.
          </p>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="label">1. rclone config</span>
              <span className="text-xs text-muted">{s.configured ? `Saved · remotes: ${s.remotes.join(' ') || 'none found'}` : 'Not set'}</span>
            </div>
            {conf === null ? (
              <button className="btn-secondary btn-sm" onClick={() => setConf('')}>{s.configured ? 'Replace config' : 'Paste config'}</button>
            ) : (
              <div className="space-y-2">
                <textarea className="input min-h-32 font-mono text-xs" placeholder={EXAMPLE} value={conf} onChange={(e) => setConf(e.target.value)} spellCheck={false} />
                <p className="text-xs text-muted">Run <span className="font-mono">rclone config</span> on any computer, then paste the contents of <span className="font-mono">rclone config file</span>. It holds your storage keys: it is kept on this server only and never shown again.</p>
                <div className="flex gap-2">
                  <button className="btn-primary btn-sm" disabled={saveConf.isPending || !conf.trim()} onClick={() => saveConf.mutate(conf)}>{saveConf.isPending && <Spinner />} Save config</button>
                  {s.configured && <button className="btn-ghost btn-sm text-rose-300" onClick={() => saveConf.mutate('')}>Remove config</button>}
                  <button className="btn-ghost btn-sm" onClick={() => setConf(null)}>Cancel</button>
                </div>
              </div>
            )}
          </div>

          <div className="space-y-3">
            <span className="label">2. Where and when</span>
            <Field label="Destination" hint={s.remotes.length ? `For example ${s.remotes[0]}blockhost-backups (a bucket or folder in that remote).` : 'remote:path, for example b2:my-bucket/blockhost'}>
              <input className="input font-mono" value={form.remote} onChange={(e) => setForm({ ...form, remote: e.target.value })} placeholder="b2:my-bucket/blockhost" />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Toggle checked={form.uploadAuto} onChange={(v) => setForm({ ...form, uploadAuto: v })} label="Upload scheduled backups" />
              <Toggle checked={form.uploadManual} onChange={(v) => setForm({ ...form, uploadManual: v })} label="Upload backups taken by hand" />
            </div>
            <Field label="Keep off-site per server" hint="The oldest copies beyond this are deleted from the remote. 0 keeps all.">
              <input className="input w-28" type="number" min={0} max={1000} value={form.keepRemote} onChange={(e) => setForm({ ...form, keepRemote: Number(e.target.value) })} />
            </Field>
            <Toggle checked={form.enabled} onChange={(v) => setForm({ ...form, enabled: v })} label="Copy backups off-site" description={s.uploading ? `${s.uploading} upload${s.uploading === 1 ? '' : 's'} in progress` : undefined} />
            <div className="flex flex-wrap gap-2">
              <button className="btn-primary btn-sm" disabled={save.isPending} onClick={() => save.mutate(form)}>{save.isPending && <Spinner />} Save</button>
              <button className="btn-secondary btn-sm" disabled={test.isPending || !s.configured || !s.settings.remote} onClick={() => test.mutate()} title={!s.settings.remote ? 'Save a destination first' : undefined}>{test.isPending && <Spinner />} Test connection</button>
            </div>
          </div>
        </div>
      )}
    </Card>
  );
}
