import { Layers, LocateFixed, MapPin, Minus, Plus } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

export type MapPlayer = { name: string; x: number; y: number; z: number; yaw: number };
export type DimInfo = { bounds: { minX: number; maxX: number; minZ: number; maxZ: number }; minZoom: number; tiles: string[] };
export type Biomes = Record<string, { name: string; color: string }>;
export type MapMarker = { dim: number; kind: string; label: string; x: number; z: number; exact: boolean };

export const MARKER_COLORS: Record<string, string> = {
  village: '#facc15',
  portal: '#a855f7',
  fortress: '#ef4444',
  bastion: '#f59e0b',
  ancient_city: '#22d3ee',
  trial_chambers: '#fb923c',
  stronghold: '#84cc16',
  monument: '#2dd4bf',
  end_city: '#e879f9',
  ruined_portal: '#c084fc',
};

const TILE = 512;
const MAX_SCALE = 8;
const COLORS = ['#34d399', '#60a5fa', '#f472b6', '#fbbf24', '#a78bfa', '#f87171', '#2dd4bf', '#fb923c'];

type Data = { w: number; px: Uint8ClampedArray };

/** Load a tile's data image (R = biome, G/B = surface y + 64) into pixels, once. */
function useDataTiles(base: string, version: string) {
  const cache = useRef(new Map<string, Promise<Data | null>>());
  useEffect(() => cache.current.clear(), [base, version]);
  return useCallback(
    (tx: number, tz: number): Promise<Data | null> => {
      const key = `${tx}_${tz}`;
      let p = cache.current.get(key);
      if (!p) {
        p = new Promise((resolve) => {
          const img = new Image();
          img.onload = () => {
            const c = document.createElement('canvas');
            c.width = img.width;
            c.height = img.height;
            const ctx = c.getContext('2d', { willReadFrequently: true })!;
            ctx.drawImage(img, 0, 0);
            resolve({ w: img.width, px: ctx.getImageData(0, 0, img.width, img.height).data });
          };
          img.onerror = () => resolve(null);
          img.src = `${base}/0/${key}.data.png?v=${encodeURIComponent(version)}`;
        });
        cache.current.set(key, p);
      }
      return p;
    },
    [base, version],
  );
}

/** Paints a zoom-0 tile's biomes as colours. */
function BiomeTile({ load, tx, tz, biomes, style }: { load: (tx: number, tz: number) => Promise<Data | null>; tx: number; tz: number; biomes: Biomes; style: React.CSSProperties }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let live = true;
    void load(tx, tz).then((d) => {
      const c = ref.current;
      if (!d || !c || !live) return;
      const ctx = c.getContext('2d')!;
      const out = ctx.createImageData(TILE, TILE);
      const rgb = new Map<number, [number, number, number]>();
      for (let i = 0; i < d.px.length; i += 4) {
        if (!d.px[i + 3]) continue;
        const id = d.px[i];
        let c3 = rgb.get(id);
        if (!c3) {
          const hex = biomes[id]?.color ?? '#808080';
          c3 = [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
          rgb.set(id, c3);
        }
        out.data[i] = c3[0];
        out.data[i + 1] = c3[1];
        out.data[i + 2] = c3[2];
        out.data[i + 3] = 150;
      }
      ctx.putImageData(out, 0, 0);
    });
    return () => {
      live = false;
    };
  }, [load, tx, tz, biomes]);
  return <canvas ref={ref} width={TILE} height={TILE} className="pointer-events-none absolute" style={{ ...style, imageRendering: 'pixelated' }} />;
}

/**
 * A pan-and-zoom view of rendered map tiles (north is up), with players drawn on top.
 * Tiles live at {base}/{zoom}/{tx}_{tz}.png; zoom 0 is one pixel per block, each level out halves that.
 */
export function TileMap({ base, version, dim, players, biomes, markers = [], focus }: { base: string; version: string; dim: DimInfo; players: MapPlayer[]; biomes: Biomes; markers?: MapMarker[]; focus?: { x: number; z: number } | null }) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 800, h: 560 });
  const fit = useCallback(() => {
    const b = dim.bounds;
    const s = Math.min(size.w / (b.maxX - b.minX), size.h / (b.maxZ - b.minZ));
    return { cx: (b.minX + b.maxX) / 2, cz: (b.minZ + b.maxZ) / 2, scale: Math.max(2 ** (dim.minZoom - 1), Math.min(1, s)) };
  }, [dim, size]);
  const [view, setView] = useState(() => ({ cx: 0, cz: 0, scale: 1 }));
  const [hover, setHover] = useState<{ x: number; z: number; y?: number; biome?: string } | null>(null);
  const [showBiomes, setShowBiomes] = useState(false);
  const [showPlaces, setShowPlaces] = useState(true);
  const load = useDataTiles(base, version);
  const drag = useRef<{ x: number; y: number; cx: number; cz: number; moved: boolean } | null>(null);
  const fitted = useRef('');

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // fit the whole dimension when it changes (not on every re-render)
  useEffect(() => {
    const key = `${base}|${dim.bounds.minX},${dim.bounds.minZ},${dim.bounds.maxX},${dim.bounds.maxZ}|${size.w > 0}`;
    if (fitted.current === key) return;
    fitted.current = key;
    setView(fit());
  }, [base, dim, fit, size.w]);

  useEffect(() => {
    if (focus) setView((v) => ({ ...v, cx: focus.x, cz: focus.z, scale: Math.max(v.scale, 1) }));
  }, [focus]);

  const minScale = 2 ** (dim.minZoom - 1);
  const zoomAt = (factor: number, mx = size.w / 2, my = size.h / 2) =>
    setView((v) => {
      const scale = Math.min(MAX_SCALE, Math.max(minScale, v.scale * factor));
      const wx = v.cx + (mx - size.w / 2) / v.scale;
      const wz = v.cz + (my - size.h / 2) / v.scale;
      return { scale, cx: wx - (mx - size.w / 2) / scale, cz: wz - (my - size.h / 2) / scale };
    });

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomAt(e.deltaY < 0 ? 1.25 : 0.8, e.clientX - r.left, e.clientY - r.top);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  });

  const level = Math.max(dim.minZoom, Math.min(0, Math.floor(Math.log2(view.scale))));
  const tileBlocks = TILE * 2 ** -level;
  const present = useMemo(() => {
    const set = new Set<string>();
    const f = 2 ** -level;
    for (const t of dim.tiles) {
      const [x, z] = t.split(',').map(Number);
      set.add(`${Math.floor(x / f)},${Math.floor(z / f)}`);
    }
    return set;
  }, [dim.tiles, level]);

  const toScreen = (x: number, z: number) => [(x - view.cx) * view.scale + size.w / 2, (z - view.cz) * view.scale + size.h / 2];
  const x0 = Math.floor((view.cx - size.w / 2 / view.scale) / tileBlocks);
  const x1 = Math.floor((view.cx + size.w / 2 / view.scale) / tileBlocks);
  const z0 = Math.floor((view.cz - size.h / 2 / view.scale) / tileBlocks);
  const z1 = Math.floor((view.cz + size.h / 2 / view.scale) / tileBlocks);
  const tiles: Array<[number, number]> = [];
  for (let tx = x0; tx <= x1; tx++) for (let tz = z0; tz <= z1; tz++) if (present.has(`${tx},${tz}`)) tiles.push([tx, tz]);
  const biomeTiles = showBiomes && level >= -1 ? tiles.flatMap(([tx, tz]) => (level === 0 ? [[tx, tz]] : [[tx * 2, tz * 2], [tx * 2 + 1, tz * 2], [tx * 2, tz * 2 + 1], [tx * 2 + 1, tz * 2 + 1]])).filter(([x, z]) => dim.tiles.includes(`${x},${z}`)) : [];

  const onMove = (e: React.PointerEvent) => {
    const r = box.current!.getBoundingClientRect();
    const mx = e.clientX - r.left;
    const my = e.clientY - r.top;
    const d = drag.current;
    if (d) {
      if (Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) > 3) d.moved = true;
      setView((v) => ({ ...v, cx: d.cx - (e.clientX - d.x) / v.scale, cz: d.cz - (e.clientY - d.y) / v.scale }));
      return;
    }
    const x = Math.floor(view.cx + (mx - size.w / 2) / view.scale);
    const z = Math.floor(view.cz + (my - size.h / 2) / view.scale);
    setHover({ x, z });
    const tx = Math.floor(x / TILE);
    const tz = Math.floor(z / TILE);
    if (!dim.tiles.includes(`${tx},${tz}`)) return;
    void load(tx, tz).then((data) => {
      if (!data) return;
      const o = ((z - tz * TILE) * data.w + (x - tx * TILE)) * 4;
      if (!data.px[o + 3]) return;
      setHover((h) => (h && h.x === x && h.z === z ? { x, z, y: ((data.px[o + 1] << 8) | data.px[o + 2]) - 64, biome: biomes[data.px[o]]?.name ?? `Biome ${data.px[o]}` } : h));
    });
  };

  return (
    <div
      ref={box}
      className="relative h-[65vh] min-h-80 w-full cursor-grab touch-none overflow-hidden rounded-xl border border-line bg-[#0b1118] select-none active:cursor-grabbing"
      onPointerDown={(e) => {
        (e.target as Element).setPointerCapture?.(e.pointerId);
        drag.current = { x: e.clientX, y: e.clientY, cx: view.cx, cz: view.cz, moved: false };
      }}
      onPointerMove={onMove}
      onPointerUp={() => (drag.current = null)}
      onPointerCancel={() => (drag.current = null)}
      onPointerLeave={() => setHover(null)}
      onDoubleClick={(e) => {
        const r = box.current!.getBoundingClientRect();
        zoomAt(2, e.clientX - r.left, e.clientY - r.top);
      }}
    >
      {tiles.map(([tx, tz]) => {
        const [left, top] = toScreen(tx * tileBlocks, tz * tileBlocks);
        const px = tileBlocks * view.scale;
        return (
          <img
            key={`${level}/${tx}_${tz}`}
            src={`${base}/${level}/${tx}_${tz}.png?v=${encodeURIComponent(version)}`}
            alt=""
            draggable={false}
            className="pointer-events-none absolute max-w-none"
            style={{ left, top, width: px + 0.5, height: px + 0.5, imageRendering: view.scale * 2 ** -level >= 1.5 ? 'pixelated' : 'auto' }}
          />
        );
      })}
      {biomeTiles.map(([tx, tz]) => {
        const [left, top] = toScreen(tx * TILE, tz * TILE);
        const px = TILE * view.scale;
        return <BiomeTile key={`b${tx}_${tz}`} load={load} tx={tx} tz={tz} biomes={biomes} style={{ left, top, width: px + 0.5, height: px + 0.5 }} />;
      })}
      <svg className="pointer-events-none absolute inset-0 h-full w-full">
        {showPlaces &&
          markers.map((m) => {
            const [x, y] = toScreen(m.x, m.z);
            if (x < -100 || y < -40 || x > size.w + 100 || y > size.h + 40) return null;
            const c = MARKER_COLORS[m.kind] ?? '#e5e7eb';
            return (
              <g key={`${m.kind}${m.x},${m.z}`} transform={`translate(${x} ${y})`} opacity={m.exact ? 1 : 0.9}>
                <title>{`${m.label}${m.exact ? '' : ' (likely, found from its blocks)'} · ${m.x}, ${m.z}`}</title>
                <rect x={-5} y={-5} width={10} height={10} transform="rotate(45)" fill={c} stroke="#0b1118" strokeWidth="1.5" strokeDasharray={m.exact ? undefined : '2 1.5'} />
                {view.scale >= 0.25 && (
                  <text y={20} textAnchor="middle" fontSize="11" fill="#f3f4f6" stroke="#0b1118" strokeWidth="3" paintOrder="stroke" fontStyle={m.exact ? undefined : 'italic'}>
                    {m.label}
                  </text>
                )}
              </g>
            );
          })}
        {players.map((p, i) => {
          const [x, y] = toScreen(p.x, p.z);
          const c = COLORS[i % COLORS.length];
          return (
            <g key={p.name} transform={`translate(${x} ${y})`}>
              <g transform={`rotate(${p.yaw + 180})`}>
                <path d="M0,-10 L6,6 L0,3 L-6,6 Z" fill={c} stroke="#0b1118" strokeWidth="1.5" />
              </g>
              <text y={-14} textAnchor="middle" fontSize="12" fill="#f3f4f6" stroke="#0b1118" strokeWidth="3" paintOrder="stroke">{p.name}</text>
            </g>
          );
        })}
      </svg>
      <div className="absolute top-3 right-3 flex flex-col gap-1" onPointerDown={(e) => e.stopPropagation()}>
        <button className="btn-ghost btn-sm bg-[#0b1118]/80" title="Zoom in" aria-label="Zoom in" onClick={() => zoomAt(2)}><Plus className="size-4" /></button>
        <button className="btn-ghost btn-sm bg-[#0b1118]/80" title="Zoom out" aria-label="Zoom out" onClick={() => zoomAt(0.5)}><Minus className="size-4" /></button>
        <button className="btn-ghost btn-sm bg-[#0b1118]/80" title="Show the whole map" aria-label="Show the whole map" onClick={() => setView(fit())}><LocateFixed className="size-4" /></button>
        <button className={`btn-ghost btn-sm bg-[#0b1118]/80 ${showPlaces ? 'text-accent' : ''}`} title="Show places (villages, portals, structures)" aria-label="Show places" aria-pressed={showPlaces} onClick={() => setShowPlaces((b) => !b)}><MapPin className="size-4" /></button>
        <button className={`btn-ghost btn-sm bg-[#0b1118]/80 ${showBiomes ? 'text-accent' : ''}`} title="Colour by biome" aria-label="Colour by biome" aria-pressed={showBiomes} onClick={() => setShowBiomes((b) => !b)}><Layers className="size-4" /></button>
      </div>
      <div className="pointer-events-none absolute bottom-3 left-3 rounded-lg bg-[#0b1118]/85 px-2.5 py-1.5 font-mono text-xs text-[#e5e7eb]">
        {hover ? (
          <>
            {hover.x}, {hover.z}
            {hover.y !== undefined && <> · Y {hover.y}</>}
            {hover.biome && <span className="font-sans"> · {hover.biome}</span>}
          </>
        ) : (
          <span className="font-sans">Drag to move · scroll or double-click to zoom</span>
        )}
        {showBiomes && level < -1 && <span className="font-sans"> · zoom in to see biome colours</span>}
      </div>
      <div className="pointer-events-none absolute top-3 left-3 rounded bg-[#0b1118]/70 px-1.5 text-[10px] font-semibold text-[#e5e7eb]">N ↑</div>
    </div>
  );
}
