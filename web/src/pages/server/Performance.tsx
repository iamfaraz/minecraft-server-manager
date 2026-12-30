import { useMutation, useQuery } from '@tanstack/react-query';
import { Activity, AlertTriangle, Boxes, Cpu, Gauge, Search, Timer } from 'lucide-react';
import { useState } from 'react';
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api } from '../../lib/api';
import { fmtDuration, timeAgo } from '../../lib/format';
import type { ServerSummary } from '../../lib/types';
import { Card, EmptyState, Segmented, Spinner, Stat } from '../../components/ui';
import { BridgeNotice } from '../../components/BridgeNotice';
import { WorldTools } from '../../components/WorldTools';
import { useToast } from '../../components/Toast';
import { useChartColors } from '../../lib/theme';

type Range = '1h' | '6h' | '24h' | '7d';

interface PerfSample {
  t: number;
  tps: number | null;
  tpsMin?: number | null;
  msAvg: number | null;
  msP95: number | null;
  msMax: number | null;
  cpu: number | null;
  memMb: number | null;
  players: number;
  entities?: number | null;
  stalls: number;
}
interface Hotspot {
  player: string;
  dimension: string;
  location: number[];
  nearby: number;
  top: { type: string; count: number }[];
}
interface Incident {
  id: string;
  start: number;
  end: number | null;
  worstTps: number | null;
  worstMs: number | null;
  worstStallMs: number | null;
  peakPlayers: number;
  reason: string;
  snapshot?: {
    at: string;
    tps: number | null;
    msP95: number | null;
    cpu: number | null;
    players: number;
    mainThreadCpu?: number | null;
    threads?: { name: string; cpu: number }[];
    topEntities?: { type: string; count: number }[];
    entities?: number | null;
    hotspots?: Hotspot[];
  };
}
interface PerfResponse {
  range: Range;
  source: 'bridge' | 'command' | 'warnings';
  note: string | null;
  thresholds: { lagTps: number; okTps: number; bigStallMs: number; budgetMs: number };
  current: PerfSample | null;
  samples: PerfSample[];
  incidents: Incident[];
}
interface EntityCount {
  at: string;
  radius: number;
  total: number | null;
  top: { type: string; count: number }[];
  hotspots: Hotspot[];
}
interface ThreadSample {
  at: string;
  cores: number;
  totalCpuPercent: number;
  mainThread: { name: string; cpu: number } | null;
  mainThreadSaturated: boolean;
  busiest: { tid: number; name: string; cpu: number }[];
}

const clean = (t: string) => t.replace(/^minecraft:/, '').replace(/_v2$/, '').replace(/_/g, ' ');

function timeFmt(range: Range) {
  return (t: number) => (range === '7d' ? new Date(t).toLocaleDateString([], { weekday: 'short', hour: '2-digit' }) : new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
}

function LineCard({ title, data, range, lines, yDomain, refY, refLabel, unit }: { title: string; data: PerfSample[]; range: Range; lines: { key: keyof PerfSample; name: string; color: string }[]; yDomain?: [number, number | 'auto']; refY?: number; refLabel?: string; unit: string }) {
  const has = data.some((d) => lines.some((l) => typeof d[l.key] === 'number'));
  const c = useChartColors();
  const AXIS = { stroke: c.axis, tick: { fill: c.text, fontSize: 11 } };
  const TIP = { contentStyle: { background: c.tipBg, border: `1px solid ${c.tipBorder}`, borderRadius: 12, fontSize: 12, color: c.ink } };
  return (
    <Card title={title}>
      {!has ? (
        <div className="flex h-44 items-center justify-center text-sm text-muted">No data for this range yet.</div>
      ) : (
        <div className="h-44">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: -16 }}>
              <CartesianGrid stroke={c.grid} vertical={false} />
              <XAxis dataKey="t" type="number" domain={['dataMin', 'dataMax']} scale="time" tickFormatter={timeFmt(range)} minTickGap={50} {...AXIS} />
              <YAxis domain={yDomain ?? [0, 'auto']} tickFormatter={(v) => `${v}${unit}`} width={60} {...AXIS} />
              <Tooltip {...TIP} labelFormatter={(t) => new Date(Number(t)).toLocaleString()} formatter={(v: number, n: string) => [`${v}${unit}`, n]} />
              {refY !== undefined && <ReferenceLine y={refY} stroke="rgba(251,191,36,0.5)" strokeDasharray="4 4" label={{ value: refLabel, fill: '#fbbf24', fontSize: 10, position: 'insideTopRight' }} />}
              {lines.map((l) => (
                <Line key={String(l.key)} type="monotone" dataKey={l.key as string} name={l.name} stroke={l.color} strokeWidth={2} dot={false} connectNulls isAnimationActive={false} />
              ))}
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
    </Card>
  );
}

function HotspotTable({ spots }: { spots: Hotspot[] }) {
  if (!spots.length) return <p className="text-xs text-muted">No players online.</p>;
  return (
    <table className="w-full text-sm">
      <thead className="text-left text-xs text-muted">
        <tr>
          <th className="py-1 pr-3 font-normal">Near</th>
          <th className="py-1 pr-3 font-normal">Entities</th>
          <th className="py-1 pr-3 font-normal">Mostly</th>
          <th className="py-1 font-normal">Where</th>
        </tr>
      </thead>
      <tbody>
        {spots.map((h) => (
          <tr key={h.player} className="border-t border-line/60">
            <td className="py-1.5 pr-3">{h.player}</td>
            <td className={`py-1.5 pr-3 font-mono ${h.nearby >= 200 ? 'text-rose-300' : h.nearby >= 100 ? 'text-amber-300' : ''}`}>{h.nearby}</td>
            <td className="py-1.5 pr-3 text-xs text-muted">{h.top.slice(0, 3).map((t) => `${t.count} ${clean(t.type)}`).join(', ')}</td>
            <td className="py-1.5 font-mono text-xs text-muted">{h.location.length ? `${h.location.join(' ')} · ${h.dimension.replace(/^minecraft:/, '')}` : '—'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function IncidentRow({ i }: { i: Incident }) {
  const [open, setOpen] = useState(false);
  const snap = i.snapshot;
  const dur = (i.end ?? Date.now()) - i.start;
  return (
    <li className="px-5 py-3 text-sm">
      <button className="flex w-full flex-wrap items-center gap-3 text-left" onClick={() => setOpen(!open)}>
        <span className={`inline-block size-2 rounded-full ${i.end === null ? 'animate-pulse bg-rose-500' : 'bg-amber-400'}`} />
        <span className="font-medium">{i.end === null ? 'Lagging now' : `Lag for ${fmtDuration(Math.max(dur, 15_000))}`}</span>
        <span className="text-muted">
          {i.worstTps !== null ? `worst ${i.worstTps} TPS` : ''}
          {i.worstStallMs ? ` · ${(i.worstStallMs / 1000).toFixed(1)} s stall` : ''} · {i.peakPlayers} player{i.peakPlayers === 1 ? '' : 's'}
        </span>
        <span className="ml-auto text-xs text-muted" title={new Date(i.start).toLocaleString()}>
          {timeAgo(new Date(i.start).toISOString())}
        </span>
      </button>
      {open && snap && (
        <div className="mt-3 grid gap-4 rounded-xl border border-line bg-white/[0.02] p-4 md:grid-cols-2">
          <div>
            <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-muted">When it started</p>
            <p className="text-xs">
              {snap.tps !== null && `${snap.tps} TPS · `}
              {snap.msP95 !== null && `slowest ticks ${snap.msP95} ms · `}
              {snap.cpu !== null && `CPU ${snap.cpu}% · `}
              {snap.players} players
            </p>
            {snap.threads?.length ? (
              <>
                <p className="mb-1 mt-3 text-xs font-semibold uppercase tracking-wider text-muted">Busiest threads</p>
                <ul className="space-y-0.5 font-mono text-xs">
                  {snap.threads.map((t, k) => (
                    <li key={k} className="flex justify-between gap-3">
                      <span>{t.name}</span>
                      <span className={t.cpu >= 90 ? 'text-rose-300' : 'text-muted'}>{t.cpu}%</span>
                    </li>
                  ))}
                </ul>
                {snap.mainThreadCpu != null && <p className="mt-1 text-xs text-muted">{snap.mainThreadCpu >= 90 ? 'The game thread was maxed out: too much to simulate (entities, redstone, chunks, scripts).' : 'The game thread had room: look at chunk loading, disk or memory instead.'}</p>}
              </>
            ) : null}
          </div>
          <div>
            {snap.topEntities?.length ? (
              <>
                <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-muted">Entities ({snap.entities ?? '?'} loaded)</p>
                <p className="text-xs text-muted">{snap.topEntities.map((t) => `${t.count} ${clean(t.type)}`).join(', ')}</p>
              </>
            ) : null}
            {snap.hotspots?.length ? (
              <div className="mt-3">
                <HotspotTable spots={snap.hotspots} />
              </div>
            ) : null}
          </div>
        </div>
      )}
    </li>
  );
}

export function Performance({ s }: { s: ServerSummary }) {
  const toast = useToast();
  const [range, setRange] = useState<Range>('1h');
  const q = useQuery({ queryKey: ['perf', s.id, range], queryFn: () => api.get<PerfResponse>(`/api/servers/${s.id}/perf?range=${range}`), refetchInterval: 15_000 });
  const entities = useMutation({ mutationFn: () => api.get<EntityCount>(`/api/servers/${s.id}/perf/entities?radius=64`), onError: (e) => toast.error((e as Error).message) });
  const threads = useMutation({ mutationFn: () => api.get<ThreadSample>(`/api/servers/${s.id}/perf/threads?seconds=3`), onError: (e) => toast.error((e as Error).message) });
  const d = q.data;
  const cur = d?.current;
  const running = s.state === 'running';
  const lagging = d?.incidents.some((i) => i.end === null);
  const samples = d?.samples ?? [];

  return (
    <div className="fade-up space-y-5">
      <BridgeNotice s={s} why="The Performance tab needs it to measure this server." />
      {d?.note && d.source !== 'bridge' && <p className="rounded-xl border border-line bg-white/[0.03] px-4 py-2.5 text-sm text-muted">{d.note}</p>}
      {lagging && (
        <div className="flex items-center gap-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-100">
          <AlertTriangle className="size-4 shrink-0" /> The server is lagging right now. The incident below shows what it was doing when it started.
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Tick rate" value={running && cur?.tps != null ? `${cur.tps} TPS` : '—'} sub={d?.source === 'warnings' ? 'not measurable here' : 'of 20'} icon={Gauge} tone={cur?.tps != null && cur.tps < (d?.thresholds.lagTps ?? 18) ? 'rose' : 'accent'} />
        <Stat label="Slowest ticks" value={running && cur?.msP95 != null ? `${Math.round(cur.msP95)} ms` : '—'} sub="95th percentile · budget 50 ms" icon={Timer} tone={cur?.msP95 != null && cur.msP95 > 60 ? 'amber' : 'violet'} />
        <Stat label="CPU" value={running && cur?.cpu != null ? `${cur.cpu}%` : '—'} sub="of one core" icon={Cpu} tone="amber" />
        <Stat label="Entities" value={running && cur?.entities != null ? cur.entities : '—'} sub={s.edition === 'bedrock' ? 'loaded, counted every minute' : 'Bedrock only'} icon={Boxes} tone="violet" />
      </div>

      <div className="flex items-center justify-between">
        <Segmented value={range} onChange={setRange} options={(['1h', '6h', '24h', '7d'] as Range[]).map((r) => ({ value: r, label: r }))} />
        {q.isFetching && <Spinner />}
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <LineCard title="Tick rate" data={samples} range={range} unit="" yDomain={[0, 20]} refY={d?.thresholds.lagTps} refLabel="lag" lines={[{ key: 'tps', name: 'TPS', color: '#34d399' }, ...(range === '7d' ? [{ key: 'tpsMin' as keyof PerfSample, name: 'Lowest TPS', color: '#f87171' }] : [])]} />
        <LineCard title="Time per tick" data={samples} range={range} unit=" ms" refY={50} refLabel="budget" lines={[{ key: 'msP95', name: 'Slowest 5%', color: '#fbbf24' }, { key: 'msMax', name: 'Worst', color: '#f87171' }]} />
        <LineCard title="CPU" data={samples} range={range} unit="%" lines={[{ key: 'cpu', name: 'CPU', color: '#60a5fa' }]} />
        <LineCard title={s.edition === 'bedrock' ? 'Players and entities' : 'Players'} data={samples} range={range} unit="" lines={[{ key: 'players', name: 'Players', color: '#a78bfa' }, ...(s.edition === 'bedrock' ? [{ key: 'entities' as keyof PerfSample, name: 'Entities', color: '#f472b6' }] : [])]} />
      </div>

      <Card title="Lag incidents" padded={false}>
        {!d ? (
          <div className="flex justify-center py-10">
            <Spinner />
          </div>
        ) : !d.incidents.length ? (
          <EmptyState icon={Activity} title="No lag in this range" description={`An incident opens after 30 s below ${d.thresholds.lagTps} TPS or on a stall of ${d.thresholds.bigStallMs / 1000} s, and sends a lag notification if you set one up.`} />
        ) : (
          <ul className="divide-y divide-line/60">
            {d.incidents.map((i) => (
              <IncidentRow key={i.id} i={i} />
            ))}
          </ul>
        )}
      </Card>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card
          title="Where are the entities?"
          action={
            <button className="btn-secondary btn-sm" disabled={!running || s.edition !== 'bedrock' || entities.isPending} onClick={() => entities.mutate()}>
              {entities.isPending ? <Spinner /> : <Search className="size-3.5" />} Count now
            </button>
          }
        >
          {s.edition !== 'bedrock' ? (
            <p className="text-sm text-muted">Entity counts come from the Blockhost Bridge on Bedrock. On Java, the spark plugin or mod can profile entities.</p>
          ) : !entities.data ? (
            <p className="text-sm text-muted">Counts every loaded entity and how many are within 64 blocks of each player. Farms and item piles near one player are the most common cause of Bedrock lag.</p>
          ) : (
            <div className="space-y-3">
              <p className="text-xs text-muted">
                {entities.data.total ?? '?'} loaded: {entities.data.top.slice(0, 8).map((t) => `${t.count} ${clean(t.type)}`).join(', ')}
              </p>
              <HotspotTable spots={entities.data.hotspots} />
            </div>
          )}
        </Card>
        <Card
          title="What is the CPU doing?"
          action={
            <button className="btn-secondary btn-sm" disabled={!running || threads.isPending} onClick={() => threads.mutate()}>
              {threads.isPending ? <Spinner /> : <Cpu className="size-3.5" />} Sample threads
            </button>
          }
        >
          {!threads.data ? (
            <p className="text-sm text-muted">Watches the server's threads for 3 seconds. If the game thread is near 100% of a core, the server has too much to simulate and more cores will not help.</p>
          ) : (
            <div className="space-y-2">
              <p className={`text-sm ${threads.data.mainThreadSaturated ? 'text-rose-300' : 'text-emerald-300'}`}>
                {threads.data.mainThreadSaturated ? 'The game thread is maxed out: reduce entities, redstone, view or tick distance.' : `The game thread is at ${threads.data.mainThread?.cpu ?? '?'}% of a core: it has room.`}
              </p>
              <ul className="space-y-0.5 font-mono text-xs">
                {threads.data.busiest.map((t) => (
                  <li key={t.tid} className="flex justify-between gap-3">
                    <span>{t.name}</span>
                    <span className={t.cpu >= 90 ? 'text-rose-300' : 'text-muted'}>{t.cpu}%</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Card>
      </div>

      <WorldTools s={s} />
    </div>
  );
}
