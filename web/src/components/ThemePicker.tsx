import { clsx } from 'clsx';
import { Check, Palette } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { THEMES, useTheme, type ThemeChoice } from '../lib/theme';
import { Card } from './ui';

function Swatch({ colors, className }: { colors: [string, string, string]; className?: string }) {
  return (
    <span className={clsx('relative inline-flex shrink-0 overflow-hidden rounded-md border border-line', className)} style={{ background: colors[0] }}>
      <span className="absolute inset-y-1 right-1 left-1/2 rounded-sm" style={{ background: colors[1] }} />
      <span className="absolute bottom-1 left-1 size-2 rounded-full" style={{ background: colors[2] }} />
    </span>
  );
}

/** A small button for the sidebar that opens the list of themes. */
export function ThemeButton() {
  const { choice, setTheme } = useTheme();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  return (
    <div className="relative" ref={box}>
      <button className="btn-ghost btn-sm" title="Theme" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Palette className="size-4" />
      </button>
      {open && (
        <div role="menu" className="absolute bottom-full right-0 z-50 mb-2 w-56 rounded-xl border border-line bg-panel p-1 shadow-xl">
          <p className="px-2.5 pt-1.5 pb-1 text-[11px] font-medium uppercase tracking-wider text-muted">Theme</p>
          {THEMES.map((t) => (
            <button
              key={t.id}
              role="menuitemradio"
              aria-checked={choice === t.id}
              className={clsx('flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-sm transition hover:bg-white/[0.06]', choice === t.id && 'bg-white/[0.04]')}
              onClick={() => {
                setTheme(t.id);
                setOpen(false);
              }}
            >
              <Swatch colors={t.swatch} className="h-5 w-7" />
              <span className="flex-1">{t.label}</span>
              {choice === t.id && <Check className="size-3.5 text-accent" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Account page: every theme as a card. */
export function AppearanceCard() {
  const { choice, setTheme } = useTheme();
  return (
    <Card title={<span className="flex items-center gap-2"><Palette className="size-4 text-accent" /> Appearance</span>}>
      <p className="mb-3 text-sm text-muted">Pick a theme. It&apos;s remembered in this browser; other devices keep their own.</p>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {THEMES.map((t) => (
          <button
            key={t.id}
            onClick={() => setTheme(t.id as ThemeChoice)}
            aria-pressed={choice === t.id}
            className={clsx('flex items-center gap-3 rounded-xl border p-3 text-left transition', choice === t.id ? 'border-accent/60 bg-accent/10' : 'border-line hover:border-white/20')}
          >
            <Swatch colors={t.swatch} className="h-10 w-14" />
            <span className="min-w-0">
              <span className="block text-sm font-medium">{t.label}</span>
              <span className="block text-xs text-muted">{t.description}</span>
            </span>
          </button>
        ))}
      </div>
    </Card>
  );
}
