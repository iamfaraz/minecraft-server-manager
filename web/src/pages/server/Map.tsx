import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Map as MapIcon, RefreshCw } from 'lucide-react';
import { useMemo, useState } from 'react';
import { api } from '../../lib/api';
import { useCan } from '../../lib/me';
import type { ServerSummary } from '../../lib/types';
import { BridgeNotice } from '../../components/BridgeNotice';
import { Card, EmptyState, Segmented, Spinner } from '../../components/ui';
import { useToast } from '../../components/Toast';
import { MARKER_COLORS, TileMap, type Biomes, type DimInfo, type MapMarker } from '../../components/TileMap';

type MapStatus =
  | { kind: 'positions' }
  | { kind: 'unsupported'; reason: string }
  | { kind: 'bluemap'; installed: boolean; configured: boolean; port: number | null; running: boolean };
type Pos = { name: string; dimension: string; x: number; y: number; z: number; yaw: number };

const DIMS = [
  { value: 'overworld', label: 'Overworld' },
  { value: 'nether', label: 'Nether' },
  { value: 'the_end', label: 'The End' },
];
const COLORS = ['#34d399', '#60a5fa', '#f472b6', '#fbbf24', '#a78bfa', '#f87171', '#2dd4bf', '#fb923c'];

/** Players on a top-down grid (north is up), scaled to fit everyone with some margin. */
function PositionsMap({ players }: { players: Pos[] }) {
  const size = 560;
  const { cx, cz, span } = useMemo(() => {
    if (!players.length) return { cx: 0, cz: 0, span: 256 };
    const xs = players.map((p) => p.x);
    const zs = players.map((p) => p.z);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minZ = Math.min(...zs), maxZ = Math.max(...zs);
    const raw = Math.max(maxX - minX, maxZ - minZ, 64) * 1.4;
    const nice = 2 ** Math.ceil(Math.log2(raw));
    return { cx: (minX + maxX) / 2, cz: (minZ + maxZ) / 2, span: nice };
  }, [players]);
  const scale = size / span;
  const toPx = (x: number, z: number) => [(x - cx) * scale + size / 2, (z - cz) * scale + size / 2];
  const step = span / 8;
  const lines = [];
  for (let i = -4; i <= 4; i++) {
    const gx = Math.round((cx + i * step) / step) * step;
    const gz = Math.round((cz + i * step) / step) * step;
    const [px] = toPx(gx, 0);
    const [, pz] = toPx(0, gz);
    lines.push(
      <g key={i}>
        <line x1={px} y1={0} x2={px} y2={size} stroke="rgba(255,255,255,0.06)" />
        <line x1={0} y1={pz} x2={size} y2={pz} stroke="rgba(255,255,255,0.06)" />
        <text x={px + 3} y={size - 4} fontSize="9" fill="rgba(255,255,255,0.35)">{gx}</text>
        <text x={3} y={pz - 3} fontSize="9" fill="rgba(255,255,255,0.35)">{gz}</text>
      </g>,
    );
  }
  return (
    <svg viewBox={`0 0 ${size} ${size}`} className="w-full max-w-[560px] rounded-xl border border-line bg-[#0b1118]">
      {lines}
      <text x={size / 2} y={14} textAnchor="middle" fontSize="10" fill="rgba(255,255,255,0.5)">N</text>
      {players.map((p, i) => {
        const [x, y] = toPx(p.x, p.z);
        const c = COLORS[i % COLORS.length];
        return (
          <g key={p.name} transform={`translate(${x} ${y})`}>
            <g transform={`rotate(${p.yaw + 180})`}>
              <path d="M0,-9 L5,5 L0,2 L-5,5 Z" fill={c} />
            </g>
            <text y={-12} textAnchor="middle" fontSize="11" fill="#e5e7eb" stroke="#0b1118" strokeWidth="3" paintOrder="stroke">{p.name}</text>
          </g>
        );
      })}
    </svg>
  );
}

type RenderStatus = {
  supported: boolean;
  job: { state: 'idle' | 'snapshot' | 'rendering' | 'error'; done: number; total: number; error?: string };
  renderEveryHours: number;
  rendered: null | { at: string; durationMs: number; changedTiles: number; unknownBlocks: string[]; markers: MapMarker[]; dims: Record<string, DimInfo & { chunks: number }> };
  biomes: Biomes;
};
const DIM_NUM: Record<string, string> = { overworld: '0', nether: '1', the_end: '2' };
const SCHEDULES = [
  { value: '0', label: 'Only when I ask' },
  { value: '1', label: 'Every hour' },
  { value: '3', label: 'Every 3 hours' },
  { value: '6', label: 'Every 6 hours' },
  { value: '12', label: 'Every 12 hours' },
  { value: '24', label: 'Every day' },
];

function ago(iso: string): string {
  const s = Math.round((Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleString();
}

function RenderControls({ s, st }: { s: ServerSummary; st: RenderStatus }) {
  const qc = useQueryClient();
  const toast = useToast();
  const can = useCan();
  const busy = st.job.state === 'snapshot' || st.job.state === 'rendering';
  const render = useMutation({
    mutationFn: () => api.post<RenderStatus>(`/api/servers/${s.id}/map/render`),
    onSuccess: (r) => qc.setQueryData(['map-render', s.id], r),
    onError: (e) => toast.error((e as Error).message),
  });
  const schedule = useMutation({
    mutationFn: (h: number) => api.put<RenderStatus>(`/api/servers/${s.id}/map/render`, { renderEveryHours: h }),
    onSuccess: (r) => {
      qc.setQueryData(['map-render', s.id], r);
      toast.success('Saved');
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const pct = st.job.total ? Math.round((st.job.done / st.job.total) * 100) : null;
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm">
      {busy ? (
        <span className="flex items-center gap-2 text-muted">
          <Spinner /> {st.job.state === 'snapshot' ? 'Copying the world…' : `Drawing the map${pct !== null ? ` · ${pct}%` : '…'}`}
        </span>
      ) : st.rendered ? (
        <span className="text-muted">Drawn {ago(st.rendered.at)} · took {(st.rendered.durationMs / 1000).toFixed(1)} s</span>
      ) : null}
      {st.job.state === 'error' && <span className="text-amber-300">Last render failed: {st.job.error}</span>}
      {can('servers:settings') && (
        <>
          <button className="btn-primary btn-sm" disabled={busy || render.isPending} onClick={() => render.mutate()}>
            <RefreshCw className="size-4" /> {st.rendered ? 'Update map' : 'Draw the map'}
          </button>
          <label className="flex items-center gap-2 text-muted">
            <span className="sr-only">Redraw</span>
            <select className="input py-1 text-sm" value={String(st.renderEveryHours)} disabled={schedule.isPending} onChange={(e) => schedule.mutate(Number(e.target.value))}>
              {SCHEDULES.map((o) => (
                <option key={o.value} value={o.value}>{o.value === '0' ? 'Redraw only when I ask' : `Redraw ${o.label.toLowerCase()}`}</option>
              ))}
            </select>
          </label>
        </>
      )}
    </div>
  );
}

function BedrockMap({ s }: { s: ServerSummary }) {
  const [dim, setDim] = useState('overworld');
  const [focus, setFocus] = useState<{ x: number; z: number } | null>(null);
  const q = useQuery({ queryKey: ['map-players', s.id], queryFn: () => api.get<{ running: boolean; players: Pos[] }>(`/api/servers/${s.id}/map/players`), refetchInterval: 5000, retry: false });
  const r = useQuery({
    queryKey: ['map-render', s.id],
    queryFn: () => api.get<RenderStatus>(`/api/servers/${s.id}/map/render`),
    refetchInterval: (query) => (query.state.data && ['snapshot', 'rendering'].includes(query.state.data.job.state) ? 1500 : 30_000),
  });
  const here = (q.data?.players ?? []).filter((p) => p.dimension === dim);
  const st = r.data;
  const info = st?.rendered?.dims[DIM_NUM[dim]];
  const places = (st?.rendered?.markers ?? []).filter((m) => String(m.dim) === DIM_NUM[dim]);
  return (
    <div className="space-y-4">
      <BridgeNotice s={s} why="to show where players are" />
      <Card title={<span className="flex items-center gap-2"><MapIcon className="size-4 text-accent" /> Map</span>} action={<Segmented value={dim} onChange={setDim} options={DIMS} />}>
        {st && <div className="mb-3"><RenderControls s={s} st={st} /></div>}
        <div className="flex flex-col gap-5 lg:flex-row">
          <div className="min-w-0 flex-1">
            {!st ? (
              <div className="flex justify-center py-10"><Spinner /></div>
            ) : info && st.rendered ? (
              <TileMap base={`/api/servers/${s.id}/map/tiles/${DIM_NUM[dim]}`} version={st.rendered.at} dim={info} players={here} biomes={st.biomes} markers={places} focus={focus} />
            ) : st.rendered ? (
              <EmptyState icon={MapIcon} title={`Nothing in ${DIMS.find((d) => d.value === dim)?.label} yet`} description="Nobody has explored this dimension, or it changed after the last render." />
            ) : q.data?.running && here.length ? (
              <PositionsMap players={here} />
            ) : (
              <EmptyState icon={MapIcon} title="No map yet" description="Draw the map to see your world from above. Blockhost copies the world (without stopping the server) and draws it in the background; it takes a few seconds for a small world and a few minutes for a big one." />
            )}
          </div>
          <div className="min-w-48 space-y-2 text-sm">
            <p className="text-xs font-semibold tracking-wide text-muted uppercase">Online</p>
            {q.error ? (
              <p className="text-amber-300">{(q.error as Error).message}</p>
            ) : !q.data ? (
              <Spinner />
            ) : !q.data.running ? (
              <p className="text-muted">The server is stopped.</p>
            ) : q.data.players.length ? (
              <ul className="space-y-2">
                {q.data.players.map((p) => (
                  <li key={p.name} className={p.dimension === dim ? '' : 'opacity-50'}>
                    <button
                      className="text-left hover:text-accent disabled:hover:text-inherit"
                      disabled={!info}
                      title={info ? 'Show on the map' : undefined}
                      onClick={() => {
                        setDim(p.dimension);
                        setFocus({ x: p.x, z: p.z });
                      }}
                    >
                      <p className="font-medium">{p.name}</p>
                      <p className="font-mono text-xs text-muted">{p.x}, {p.y}, {p.z} · {p.dimension.replace('_', ' ')}</p>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-muted">Nobody online.</p>
            )}
            {info && places.length > 0 && (
              <>
                <p className="pt-3 text-xs font-semibold tracking-wide text-muted uppercase">Places</p>
                <ul className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
                  {places.map((m) => (
                    <li key={`${m.kind}${m.x},${m.z}`}>
                      <button className="flex items-start gap-2 text-left hover:text-accent" title="Show on the map" onClick={() => setFocus({ x: m.x, z: m.z })}>
                        <span className="mt-1.5 size-2 shrink-0 rotate-45" style={{ background: MARKER_COLORS[m.kind] ?? '#e5e7eb' }} />
                        <span>
                          <span className={m.exact ? '' : 'italic'}>{m.label}</span>
                          {!m.exact && <span className="text-xs text-muted"> (likely)</span>}
                          <span className="block font-mono text-xs text-muted">{m.x}, {m.z}</span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </div>
        <p className="mt-3 text-xs text-muted">
          Players move live (every 5 seconds); the terrain is as of the last render. Villages and portals come from the world's records; other places marked “likely” are found from blocks that only generate in them, in explored chunks. {st?.rendered?.unknownBlocks.length ? `${st.rendered.unknownBlocks.length} block types the map doesn't know (from add-ons or newer than Blockhost) are drawn grey.` : ''}
        </p>
      </Card>
    </div>
  );
}

function JavaMap({ s, st }: { s: ServerSummary; st: Extract<MapStatus, { kind: 'bluemap' }> }) {
  const qc = useQueryClient();
  const toast = useToast();
  const can = useCan();
  const install = useMutation({
    mutationFn: () => api.post<MapStatus>(`/api/servers/${s.id}/map/bluemap`),
    onSuccess: (r) => {
      qc.setQueryData(['map', s.id], r);
      toast.success(s.state === 'running' ? 'BlueMap installed: restart the server to load it' : 'BlueMap installed: it starts with the server');
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const url = `/api/servers/${s.id}/map/view/`;
  if (!st.installed || !st.port)
    return (
      <Card>
        <EmptyState
          icon={MapIcon}
          title="Add a live map"
          description="BlueMap renders your world as a 3D map you can explore in the browser, with players shown live. It is installed as a plugin or mod; the first render takes a while on big worlds and uses some CPU."
          action={can('content:write') ? <button className="btn-primary" disabled={install.isPending} onClick={() => install.mutate()}>{install.isPending ? <Spinner /> : <MapIcon className="size-4" />} Install BlueMap</button> : undefined}
        />
      </Card>
    );
  return (
    <Card padded={false} title={<span className="flex items-center gap-2"><MapIcon className="size-4 text-accent" /> BlueMap</span>} action={<a className="btn-ghost btn-sm" href={url} target="_blank" rel="noreferrer"><ExternalLink className="size-4" /> Open full screen</a>}>
      {!st.running ? (
        <EmptyState icon={MapIcon} title="The server is stopped" description="BlueMap runs inside the server. Start it to see the map." />
      ) : !st.configured ? (
        <EmptyState icon={MapIcon} title="BlueMap is setting up" description="It writes its settings on the first start. If the server was running when BlueMap was installed, restart it." />
      ) : (
        <iframe title="BlueMap" src={url} className="h-[70vh] w-full rounded-b-2xl border-0 bg-[#000]" />
      )}
    </Card>
  );
}

export function LiveMap({ s }: { s: ServerSummary }) {
  const q = useQuery({ queryKey: ['map', s.id], queryFn: () => api.get<MapStatus>(`/api/servers/${s.id}/map`), refetchInterval: 30_000 });
  if (!q.data)
    return (
      <div className="flex justify-center py-20">
        <Spinner />
      </div>
    );
  const st = q.data;
  if (st.kind === 'positions') return <BedrockMap s={s} />;
  if (st.kind === 'unsupported') return <Card><EmptyState icon={MapIcon} title="No live map for this server type" description={st.reason} /></Card>;
  return <JavaMap s={s} st={st} />;
}
