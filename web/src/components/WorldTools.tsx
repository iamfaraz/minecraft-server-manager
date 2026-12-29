import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Map as MapIcon, Pause, Play, Square, Trash2, Wrench } from 'lucide-react';
import { useState } from 'react';
import { api } from '../lib/api';
import { useCan } from '../lib/me';
import type { PregenStatus, ServerSummary } from '../lib/types';
import { Card, Field, ProgressBar, Segmented, Spinner } from './ui';
import { useToast } from './Toast';

function Output({ lines }: { lines?: string[] }) {
  if (!lines?.length) return null;
  return <pre className="max-h-48 overflow-auto rounded-md bg-black/30 p-2 font-mono text-xs whitespace-pre-wrap text-muted">{lines.join('\n')}</pre>;
}

/** Performance tab: clear dropped items, Bedrock ticking areas and Java world pre-generation (Chunky). */
export function WorldTools({ s }: { s: ServerSummary }) {
  const can = useCan();
  if (!can('console:write')) return null;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <ClearItems s={s} />
      {s.edition === 'bedrock' ? <TickingAreas s={s} /> : <Pregen s={s} />}
    </div>
  );
}

function ClearItems({ s }: { s: ServerSummary }) {
  const toast = useToast();
  const running = s.state === 'running';
  const clear = useMutation({
    mutationFn: () => api.post<{ output: string[] }>(`/api/servers/${s.id}/world-tools/clear-items`),
    onError: (e) => toast.error((e as Error).message),
  });
  return (
    <Card
      title={<span className="flex items-center gap-2"><Wrench className="size-4 text-amber-300" /> Clear dropped items</span>}
      action={<button className="btn-secondary btn-sm" disabled={!running || clear.isPending} onClick={() => clear.mutate()}>{clear.isPending ? <Spinner /> : <Trash2 className="size-3.5" />} Clear now</button>}
    >
      <div className="space-y-2 text-sm">
        <p className="text-muted">Removes every item lying on the ground in loaded chunks. Useful when a farm overflows or after a big explosion. Items in chests are not touched.</p>
        <Output lines={clear.data?.output} />
      </div>
    </Card>
  );
}

function TickingAreas({ s }: { s: ServerSummary }) {
  const toast = useToast();
  const running = s.state === 'running';
  const [a, setA] = useState({ name: '', shape: 'box' as 'box' | 'circle', x: '0', y: '64', z: '0', x2: '15', z2: '15', radius: '2', preload: false });
  const list = useQuery({
    queryKey: ['ticking-areas', s.id],
    queryFn: () => api.get<{ output: string[] }>(`/api/servers/${s.id}/world-tools/ticking-areas`),
    enabled: running,
  });
  const [last, setLast] = useState<string[] | undefined>();
  const onDone = (r: { output: string[] }) => {
    setLast(r.output);
    list.refetch();
  };
  const add = useMutation({
    mutationFn: () => api.post<{ output: string[] }>(`/api/servers/${s.id}/world-tools/ticking-areas`, { ...a, x: Number(a.x), y: Number(a.y), z: Number(a.z), x2: Number(a.x2), z2: Number(a.z2), radius: Number(a.radius) }),
    onSuccess: onDone,
    onError: (e) => toast.error((e as Error).message),
  });
  const [removeName, setRemoveName] = useState('');
  const remove = useMutation({
    mutationFn: (name: string) => api.del<{ output: string[] }>(`/api/servers/${s.id}/world-tools/ticking-areas/${encodeURIComponent(name)}`),
    onSuccess: (r) => {
      setRemoveName('');
      onDone(r);
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const set = (k: keyof typeof a) => (e: React.ChangeEvent<HTMLInputElement>) => setA({ ...a, [k]: e.target.value });
  return (
    <Card title={<span className="flex items-center gap-2"><MapIcon className="size-4 text-sky-300" /> Ticking areas</span>}>
      <div className="space-y-3 text-sm">
        <p className="text-muted">Keep an area loaded and running with nobody nearby, for farms and redstone. Each one costs CPU all the time, so keep them small. Bedrock allows 10.</p>
        {!running ? (
          <p className="text-muted">Start the server to see and change its ticking areas.</p>
        ) : (
          <>
            {list.isLoading ? <Spinner /> : <Output lines={list.data?.output} />}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Field label="Name" className="col-span-2"><input className="input" value={a.name} maxLength={32} placeholder="iron_farm" onChange={set('name')} /></Field>
              <Field label="Shape" className="col-span-2"><Segmented value={a.shape} onChange={(shape) => setA({ ...a, shape })} options={[{ value: 'box', label: 'Box' }, { value: 'circle', label: 'Circle' }]} /></Field>
              <Field label="X"><input className="input" inputMode="numeric" value={a.x} onChange={set('x')} /></Field>
              {a.shape === 'circle' && <Field label="Y"><input className="input" inputMode="numeric" value={a.y} onChange={set('y')} /></Field>}
              <Field label="Z"><input className="input" inputMode="numeric" value={a.z} onChange={set('z')} /></Field>
              {a.shape === 'box' ? (
                <>
                  <Field label="X2"><input className="input" inputMode="numeric" value={a.x2} onChange={set('x2')} /></Field>
                  <Field label="Z2"><input className="input" inputMode="numeric" value={a.z2} onChange={set('z2')} /></Field>
                </>
              ) : (
                <Field label="Radius (chunks)"><input className="input" inputMode="numeric" value={a.radius} onChange={set('radius')} /></Field>
              )}
            </div>
            <label className="flex items-center gap-2 text-xs">
              <input type="checkbox" checked={a.preload} onChange={(e) => setA({ ...a, preload: e.target.checked })} /> Load the area before the world starts ticking (preload)
            </label>
            <div className="flex flex-wrap gap-2">
              <button className="btn-primary btn-sm" disabled={!a.name || add.isPending} onClick={() => add.mutate()}>{add.isPending && <Spinner />} Add area</button>
              <span className="flex-1" />
              <input className="input w-40" placeholder="Name to remove" value={removeName} onChange={(e) => setRemoveName(e.target.value)} />
              <button className="btn-ghost btn-sm text-rose-300" disabled={!removeName || remove.isPending} onClick={() => remove.mutate(removeName)}>Remove</button>
            </div>
            <Output lines={last} />
          </>
        )}
      </div>
    </Card>
  );
}

function Pregen({ s }: { s: ServerSummary }) {
  const qc = useQueryClient();
  const toast = useToast();
  const can = useCan();
  const running = s.state === 'running';
  const q = useQuery({
    queryKey: ['pregen', s.id],
    queryFn: () => api.get<PregenStatus>(`/api/servers/${s.id}/pregen`),
    refetchInterval: (query) => (query.state.data?.progress && !query.state.data.progress.done ? 5000 : 30_000),
  });
  const [f, setF] = useState({ dimension: 'overworld' as 'overworld' | 'nether' | 'end', x: '0', z: '0', radius: '2000', shape: 'square' as 'square' | 'circle' });
  const [out, setOut] = useState<string[] | undefined>();
  const refresh = () => qc.invalidateQueries({ queryKey: ['pregen', s.id] });
  const install = useMutation({
    mutationFn: () => api.post<PregenStatus>(`/api/servers/${s.id}/pregen/install`),
    onSuccess: (st) => {
      qc.setQueryData(['pregen', s.id], st);
      toast.success(running ? 'Chunky installed. Restart the server to load it.' : 'Chunky installed');
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const start = useMutation({
    mutationFn: () => api.post<{ output: string[] }>(`/api/servers/${s.id}/pregen/start`, { dimension: f.dimension, x: Number(f.x), z: Number(f.z), radius: Number(f.radius), shape: f.shape }),
    onSuccess: (r) => {
      setOut(r.output);
      refresh();
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const control = useMutation({
    mutationFn: (action: 'pause' | 'continue' | 'cancel') => api.post<{ output: string[] }>(`/api/servers/${s.id}/pregen/${action}`),
    onSuccess: (r) => {
      setOut(r.output);
      refresh();
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const st = q.data;
  const p = st?.progress;
  const chunks = Math.pow(Math.ceil((2 * Number(f.radius || 0)) / 16), 2) * (f.shape === 'circle' ? Math.PI / 4 : 1);
  return (
    <Card title={<span className="flex items-center gap-2"><MapIcon className="size-4 text-sky-300" /> Pre-generate the world</span>}>
      <div className="space-y-3 text-sm">
        <p className="text-muted">Generates terrain ahead of time with Chunky, so exploring doesn&apos;t cause lag spikes. It uses a lot of CPU while it runs: start it when few people are playing. Pause and continue whenever you like.</p>
        {!st ? (
          <Spinner />
        ) : !st.supported ? (
          <p className="text-muted">Needs a Paper, Purpur, Fabric, Quilt, Forge or NeoForge server.</p>
        ) : !st.installed ? (
          <button className="btn-primary btn-sm" disabled={!can('content:write') || install.isPending} onClick={() => install.mutate()}>{install.isPending && <Spinner />} Install Chunky</button>
        ) : (
          <>
            {p && (
              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span>{p.done ? 'Finished' : 'Running'}: {p.world}</span>
                  <span className="text-muted">{p.chunks.toLocaleString()} chunks · {p.percent.toFixed(1)}%{p.eta && !p.done ? ` · ${p.eta} left` : ''}{p.rate ? ` · ${p.rate} chunks/s` : ''}</span>
                </div>
                <ProgressBar pct={p.percent} />
              </div>
            )}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Field label="Dimension" className="col-span-2"><Segmented value={f.dimension} onChange={(dimension) => setF({ ...f, dimension })} options={[{ value: 'overworld', label: 'Overworld' }, { value: 'nether', label: 'Nether' }, { value: 'end', label: 'End' }]} /></Field>
              <Field label="Shape" className="col-span-2"><Segmented value={f.shape} onChange={(shape) => setF({ ...f, shape })} options={[{ value: 'square', label: 'Square' }, { value: 'circle', label: 'Circle' }]} /></Field>
              <Field label="Center X"><input className="input" inputMode="numeric" value={f.x} onChange={(e) => setF({ ...f, x: e.target.value })} /></Field>
              <Field label="Center Z"><input className="input" inputMode="numeric" value={f.z} onChange={(e) => setF({ ...f, z: e.target.value })} /></Field>
              <Field label="Radius (blocks)" className="col-span-2" hint={chunks ? `About ${Math.round(chunks).toLocaleString()} chunks` : undefined}><input className="input" inputMode="numeric" value={f.radius} onChange={(e) => setF({ ...f, radius: e.target.value })} /></Field>
            </div>
            {!running && <p className="text-xs text-muted">Start the server to run Chunky.</p>}
            <div className="flex flex-wrap gap-2">
              <button className="btn-primary btn-sm" disabled={!running || start.isPending} onClick={() => start.mutate()}>{start.isPending ? <Spinner /> : <Play className="size-3.5" />} Start</button>
              <button className="btn-secondary btn-sm" disabled={!running || control.isPending} onClick={() => control.mutate('pause')}><Pause className="size-3.5" /> Pause</button>
              <button className="btn-secondary btn-sm" disabled={!running || control.isPending} onClick={() => control.mutate('continue')}><Play className="size-3.5" /> Continue</button>
              <button className="btn-ghost btn-sm text-rose-300" disabled={!running || control.isPending} onClick={() => control.mutate('cancel')}><Square className="size-3.5" /> Cancel</button>
            </div>
            <Output lines={out} />
          </>
        )}
      </div>
    </Card>
  );
}
