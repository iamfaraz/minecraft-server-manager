import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Copy, LayoutTemplate } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../lib/api';
import type { ServerSummary, TemplateMeta } from '../lib/types';
import { Card, Field, Modal, Spinner, Toggle } from './ui';
import { useToast } from './Toast';

/** Settings tab: copy this server, or save it as a template to create new servers from. */
export function CopyServerCard({ s }: { s: ServerSummary }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const toast = useToast();
  const [mode, setMode] = useState<'clone' | 'template' | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [withWorld, setWithWorld] = useState(false);

  const open = (m: 'clone' | 'template') => {
    setMode(m);
    setName(m === 'clone' ? `${s.name} copy` : s.name);
    setDescription('');
    setWithWorld(m === 'clone');
  };

  const clone = useMutation({
    mutationFn: () => api.post<ServerSummary>(`/api/servers/${s.id}/clone`, { name, withWorld }),
    onSuccess: (n) => {
      qc.invalidateQueries({ queryKey: ['servers'] });
      setMode(null);
      toast.success(`Created "${n.name}"`);
      nav(`/servers/${n.id}`);
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const template = useMutation({
    mutationFn: () => api.post<TemplateMeta>(`/api/servers/${s.id}/template`, { name, description, withWorld }),
    onSuccess: (t) => {
      qc.invalidateQueries({ queryKey: ['templates'] });
      setMode(null);
      toast.success(`Saved template "${t.name}". Use it from New server.`);
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const busy = clone.isPending || template.isPending;

  return (
    <Card title="Copy this server">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-muted">Copies settings, plugins, mods and add-ons, optionally with the world. The copy gets its own ports and starts stopped.</p>
        <div className="flex gap-2">
          <button className="btn-secondary btn-sm" onClick={() => open('clone')}><Copy className="size-3.5" /> Clone</button>
          <button className="btn-secondary btn-sm" onClick={() => open('template')}><LayoutTemplate className="size-3.5" /> Save as template</button>
        </div>
      </div>
      <Modal
        open={mode !== null}
        onClose={() => !busy && setMode(null)}
        title={mode === 'clone' ? `Clone "${s.name}"` : `Save "${s.name}" as a template`}
        footer={
          <>
            <button className="btn-ghost" onClick={() => setMode(null)} disabled={busy}>Cancel</button>
            <button className="btn-primary" disabled={!name.trim() || busy} onClick={() => (mode === 'clone' ? clone.mutate() : template.mutate())}>
              {busy && <Spinner />} {mode === 'clone' ? 'Clone' : 'Save template'}
            </button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Name">
            <input className="input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
          </Field>
          {mode === 'template' && (
            <Field label="Description" hint="Optional">
              <input className="input" value={description} maxLength={200} onChange={(e) => setDescription(e.target.value)} />
            </Field>
          )}
          <Toggle checked={withWorld} onChange={setWithWorld} label="Include the world" description={s.state !== 'stopped' && withWorld ? 'The server is running, so the copy may miss the last few seconds of changes. Stop it first for an exact copy.' : 'Leave off to start with a fresh world.'} />
        </div>
      </Modal>
    </Card>
  );
}
