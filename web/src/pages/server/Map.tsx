import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Map as MapIcon, Navigation } from 'lucide-react';
import { useMemo, useState } from 'react';
import { api } from '../../lib/api';
import { useCan } from '../../lib/me';
import type { ServerSummary } from '../../lib/types';
import { BridgeNotice } from '../../components/BridgeNotice';
import { Card, EmptyState, Segmented, Spinner } from '../../components/ui';
import { useToast } from '../../components/Toast';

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

function BedrockMap({ s }: { s: ServerSummary }) {
  const [dim, setDim] = useState('overworld');
  const q = useQuery({ queryKey: ['map-players', s.id], queryFn: () => api.get<{ running: boolean; players: Pos[] }>(`/api/servers/${s.id}/map/players`), refetchInterval: 5000, retry: false });
  const here = (q.data?.players ?? []).filter((p) => p.dimension === dim);
  return (
    <div className="space-y-4">
      <BridgeNotice s={s} why="to show where players are" />
      <Card title={<span className="flex items-center gap-2"><Navigation className="size-4 text-accent" /> Where players are</span>} action={<Segmented value={dim} onChange={setDim} options={DIMS} />}>
        {q.error ? (
          <p className="text-sm text-amber-300">{(q.error as Error).message}</p>
        ) : !q.data ? (
          <div className="flex justify-center py-10"><Spinner /></div>
        ) : !q.data.running ? (
          <EmptyState icon={MapIcon} title="The server is stopped" description="Start it to see where players are." />
        ) : (
          <div className="flex flex-col gap-5 lg:flex-row">
            <PositionsMap players={here} />
            <ul className="min-w-48 space-y-2 text-sm">
              {q.data.players.length ? (
                q.data.players.map((p) => (
                  <li key={p.name} className={p.dimension === dim ? '' : 'opacity-50'}>
                    <p className="font-medium">{p.name}</p>
                    <p className="font-mono text-xs text-muted">{p.x}, {p.y}, {p.z} · {p.dimension.replace('_', ' ')}</p>
                  </li>
                ))
              ) : (
                <li className="text-muted">Nobody online.</li>
              )}
            </ul>
          </div>
        )}
        <p className="mt-3 text-xs text-muted">Positions update every 5 seconds. Bedrock has no map renderer that runs on the server, so terrain is not drawn.</p>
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
