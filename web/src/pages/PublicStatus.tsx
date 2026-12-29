import { useQuery } from '@tanstack/react-query';
import { Copy, Gamepad2, Monitor, Smartphone, Users } from 'lucide-react';
import { useState } from 'react';
import { Logo } from '../components/layout/Shell';

interface PublicView {
  name: string;
  edition: 'java' | 'bedrock';
  version: string;
  state: 'online' | 'starting' | 'sleeping' | 'offline';
  online: number;
  max: number | null;
  motd: string | null;
  players: string[] | null;
  message: string | null;
  addresses: string[];
  port: number;
  bedrockPort: number | null;
  geyser: boolean;
  console: boolean;
}

const STATE: Record<PublicView['state'], { label: string; cls: string }> = {
  online: { label: 'Online', cls: 'bg-emerald-400' },
  starting: { label: 'Starting', cls: 'bg-amber-400' },
  sleeping: { label: 'Sleeping: join to wake it', cls: 'bg-violet-400' },
  offline: { label: 'Offline', cls: 'bg-rose-500' },
};

/** Split "host:port" so the Bedrock fields (server address and port) can be shown apart. */
function hostPort(addr: string, fallback: number): [string, number] {
  const m = /^(.*):(\d+)$/.exec(addr);
  return m ? [m[1], Number(m[2])] : [addr, fallback];
}

function CopyLine({ label, value }: { label: string; value: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl border border-line bg-black/30 px-3 py-2">
      <div className="min-w-0">
        <p className="text-[11px] uppercase tracking-wider text-muted">{label}</p>
        <p className="truncate font-mono text-sm">{value}</p>
      </div>
      <button
        className="btn-ghost btn-sm shrink-0"
        onClick={() => navigator.clipboard?.writeText(value).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); })}
        title="Copy"
      >
        {done ? 'Copied' : <Copy className="size-4" />}
      </button>
    </div>
  );
}

/** The page anyone with a server's share link can open: no login. */
export function PublicStatus({ token }: { token: string }) {
  const q = useQuery({
    queryKey: ['public', token],
    queryFn: async () => {
      const r = await fetch(`/api/public/${encodeURIComponent(token)}`);
      if (!r.ok) throw new Error(r.status === 404 ? 'This page does not exist or was turned off.' : 'Could not load the server status.');
      return (await r.json()) as PublicView;
    },
    refetchInterval: 20_000,
    retry: false,
  });
  const v = q.data;
  const addr = v?.addresses[0];
  const javaAddr = addr ? (hostPort(addr, v!.port)[1] === 25565 ? hostPort(addr, v!.port)[0] : addr) : null;
  const [bHost, bPort] = addr && v ? hostPort(addr, v.edition === 'bedrock' ? v.port : (v.bedrockPort ?? 19132)) : ['', 0];

  return (
    <div className="min-h-full bg-[radial-gradient(ellipse_at_top,rgba(52,211,153,0.08),transparent_60%)] px-4 py-10">
      <div className="mx-auto max-w-xl space-y-6">
        <Logo />
        {q.isLoading ? (
          <p className="text-muted">Loading…</p>
        ) : q.error || !v ? (
          <div className="card p-6 text-sm text-muted">{(q.error as Error)?.message}</div>
        ) : (
          <>
            <div className="card space-y-4 p-6">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h1 className="text-2xl font-semibold tracking-tight">{v.name}</h1>
                  <p className="text-sm text-muted">{v.edition === 'java' ? 'Java Edition' : 'Bedrock Edition'} {v.version}{v.geyser ? ' · Bedrock players welcome' : ''}</p>
                </div>
                <span className="flex items-center gap-2 rounded-full border border-line px-3 py-1 text-sm">
                  <span className={`size-2 rounded-full ${STATE[v.state].cls}`} /> {STATE[v.state].label}
                </span>
              </div>
              {v.message && <p className="rounded-xl border border-line bg-white/[0.03] px-4 py-3 text-sm">{v.message}</p>}
              <p className="flex items-center gap-2 text-sm">
                <Users className="size-4 text-accent" /> {v.online}{v.max ? ` / ${v.max}` : ''} online
              </p>
              {v.players && v.players.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {v.players.map((p) => (
                    <span key={p} className="rounded-lg border border-line bg-white/[0.03] px-2 py-1 text-xs">{p}</span>
                  ))}
                </div>
              )}
            </div>

            <div className="card space-y-4 p-6">
              <h2 className="font-semibold">How to join</h2>
              {!addr ? (
                <p className="text-sm text-muted">Ask the server owner for the address.</p>
              ) : (
                <div className="space-y-5 text-sm">
                  {v.edition === 'java' && (
                    <div className="space-y-2">
                      <p className="flex items-center gap-2 font-medium"><Monitor className="size-4 text-orange-300" /> Java Edition (PC)</p>
                      <p className="text-muted">Multiplayer → Add Server, then paste the address.</p>
                      <CopyLine label="Server address" value={javaAddr!} />
                    </div>
                  )}
                  {(v.edition === 'bedrock' || v.geyser) && (
                    <div className="space-y-2">
                      <p className="flex items-center gap-2 font-medium"><Smartphone className="size-4 text-sky-300" /> Bedrock (Windows, phone, tablet)</p>
                      <p className="text-muted">Play → Servers → Add Server, then fill in the address and port.</p>
                      <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
                        <CopyLine label="Server address" value={bHost} />
                        <CopyLine label="Port" value={String(bPort)} />
                      </div>
                    </div>
                  )}
                  {v.edition === 'bedrock' && (
                    <div className="space-y-2">
                      <p className="flex items-center gap-2 font-medium"><Gamepad2 className="size-4 text-violet-300" /> Xbox, PlayStation, Switch</p>
                      <p className="text-muted">
                        {v.console
                          ? 'Consoles cannot type an address. Ask the owner for the server’s Xbox gamertag, add it as a friend in Minecraft, then join from the Friends tab while the server is online.'
                          : 'Consoles cannot type a server address, so they can only join if the owner turns on console joining.'}
                      </p>
                    </div>
                  )}
                </div>
              )}
            </div>
            <p className="text-center text-xs text-muted">Updates every 20 seconds.</p>
          </>
        )}
      </div>
    </div>
  );
}
