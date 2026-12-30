import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { LayoutTemplate, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../../lib/api';
import { fmtBytes } from '../../lib/format';
import { useCan } from '../../lib/me';
import { TYPE_LABEL, type ServerSummary, type TemplateMeta } from '../../lib/types';
import { ConfirmModal, Field, Modal, Spinner } from '../../components/ui';
import { useToast } from '../../components/Toast';

/** New server, first step: start from a saved template. Hidden when there are none. */
export function TemplatePicker() {
  const qc = useQueryClient();
  const nav = useNavigate();
  const toast = useToast();
  const can = useCan();
  const q = useQuery({ queryKey: ['templates'], queryFn: () => api.get<{ templates: TemplateMeta[] }>('/api/templates') });
  const [pick, setPick] = useState<TemplateMeta | null>(null);
  const [name, setName] = useState('');
  const [del, setDel] = useState<TemplateMeta | null>(null);
  const create = useMutation({
    mutationFn: () => api.post<ServerSummary>(`/api/templates/${pick!.id}/create`, { name }),
    onSuccess: (s) => {
      qc.invalidateQueries({ queryKey: ['servers'] });
      toast.success(`Created "${s.name}"`);
      nav(`/servers/${s.id}`);
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const remove = useMutation({
    mutationFn: (t: TemplateMeta) => api.del(`/api/templates/${t.id}`),
    onSuccess: () => {
      setDel(null);
      qc.invalidateQueries({ queryKey: ['templates'] });
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const list = q.data?.templates ?? [];
  if (!list.length) return null;
  return (
    <div>
      <div className="mb-3 flex items-center gap-2 text-sm font-semibold">
        <LayoutTemplate className="size-4 text-sky-300" /> From a template
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {list.map((t) => (
          <div key={t.id} className="card card-hover relative flex flex-col items-start gap-1.5 p-4 text-left">
            <button type="button" className="absolute inset-0" aria-label={`Use ${t.name}`} onClick={() => { setPick(t); setName(t.name); }} />
            <span className="text-sm font-semibold">{t.name}</span>
            <span className="text-xs text-muted">
              {TYPE_LABEL[t.type]} {t.version} · {t.withWorld ? 'with world' : 'fresh world'} · {fmtBytes(t.bytes)}
            </span>
            {t.description && <span className="text-xs text-muted">{t.description}</span>}
            {can('servers:delete') && (
              <button type="button" className="btn-ghost btn-sm relative mt-1 text-rose-300" onClick={() => setDel(t)}>
                <Trash2 className="size-3.5" /> Delete
              </button>
            )}
          </div>
        ))}
      </div>
      <Modal
        open={!!pick}
        onClose={() => !create.isPending && setPick(null)}
        title={`New server from "${pick?.name}"`}
        footer={
          <>
            <button className="btn-ghost" onClick={() => setPick(null)} disabled={create.isPending}>Cancel</button>
            <button className="btn-primary" disabled={!name.trim() || create.isPending} onClick={() => create.mutate()}>{create.isPending && <Spinner />} Create</button>
          </>
        }
      >
        <Field label="Server name" hint="Ports are picked automatically. Change anything else on the new server's Settings tab.">
          <input className="input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        </Field>
      </Modal>
      <ConfirmModal
        open={!!del}
        onClose={() => setDel(null)}
        onConfirm={() => del && remove.mutate(del)}
        title={`Delete the template "${del?.name}"?`}
        body="Servers already created from it are not affected."
        confirmLabel="Delete"
        danger
        busy={remove.isPending}
      />
    </div>
  );
}
