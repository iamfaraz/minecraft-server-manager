import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

/** The colour themes. Each one is a set of CSS variables in index.css under [data-theme="…"]. */
export type ThemeId = 'dark' | 'light' | 'ocean' | 'amethyst' | 'nether' | 'sakura';
export type ThemeChoice = ThemeId | 'system';

export const THEMES: { id: ThemeChoice; label: string; description: string; swatch: [string, string, string] }[] = [
  { id: 'system', label: 'System', description: 'Light or dark, following your device', swatch: ['#f5f7fa', '#0a0d12', '#34d399'] },
  { id: 'dark', label: 'Dark', description: 'The original: near-black with green', swatch: ['#0a0d12', '#141a23', '#34d399'] },
  { id: 'light', label: 'Light', description: 'Bright surfaces for daytime', swatch: ['#f5f7fa', '#ffffff', '#059669'] },
  { id: 'ocean', label: 'Ocean', description: 'Deep blue with sky accents', swatch: ['#07111f', '#0f2034', '#38bdf8'] },
  { id: 'amethyst', label: 'Amethyst', description: 'Dark violet with purple accents', swatch: ['#0f0a1a', '#1d1430', '#c084fc'] },
  { id: 'nether', label: 'Nether', description: 'Dark red with lava orange', swatch: ['#140a08', '#24120d', '#fb923c'] },
  { id: 'sakura', label: 'Sakura', description: 'Soft light pink', swatch: ['#fdf6f8', '#ffffff', '#db2777'] },
];

const KEY = 'blockhost.theme';
const VALID = new Set<string>(THEMES.map((t) => t.id));
const LIGHT = new Set<ThemeId>(['light', 'sakura']);

export function storedTheme(): ThemeChoice {
  try {
    const v = localStorage.getItem(KEY);
    return v && VALID.has(v) ? (v as ThemeChoice) : 'system';
  } catch {
    return 'system';
  }
}

const prefersLight = () => typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: light)').matches;
export const resolveTheme = (choice: ThemeChoice): ThemeId => (choice === 'system' ? (prefersLight() ? 'light' : 'dark') : choice);

/** Put the theme on <html>: the CSS variables, the browser's own controls (color-scheme) and the phone's status bar colour. */
export function applyTheme(choice: ThemeChoice): ThemeId {
  const id = resolveTheme(choice);
  const root = document.documentElement;
  root.dataset.theme = id;
  root.classList.toggle('dark', !LIGHT.has(id));
  root.style.colorScheme = LIGHT.has(id) ? 'light' : 'dark';
  const bg = getComputedStyle(root).getPropertyValue('--color-bg').trim();
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', bg || '#0b0f14');
  return id;
}

interface ThemeState {
  choice: ThemeChoice;
  theme: ThemeId;
  light: boolean;
  setTheme: (t: ThemeChoice) => void;
}
const Ctx = createContext<ThemeState>({ choice: 'system', theme: 'dark', light: false, setTheme: () => {} });

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [choice, setChoice] = useState<ThemeChoice>(storedTheme);
  const [theme, setResolved] = useState<ThemeId>(() => applyTheme(choice));

  useEffect(() => {
    setResolved(applyTheme(choice));
    if (choice !== 'system' || typeof matchMedia !== 'function') return;
    const mq = matchMedia('(prefers-color-scheme: light)');
    const on = () => setResolved(applyTheme('system'));
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [choice]);

  // Another tab changed the theme.
  useEffect(() => {
    const on = (e: StorageEvent) => e.key === KEY && setChoice(storedTheme());
    addEventListener('storage', on);
    return () => removeEventListener('storage', on);
  }, []);

  const value = useMemo<ThemeState>(
    () => ({
      choice,
      theme,
      light: LIGHT.has(theme),
      setTheme: (t) => {
        try {
          localStorage.setItem(KEY, t);
        } catch {
          /* private mode: the choice lasts until the page is closed */
        }
        setChoice(t);
      },
    }),
    [choice, theme],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useTheme = () => useContext(Ctx);

/** Colours for charts and SVG drawings, which take colours as attributes rather than classes. */
export function useChartColors() {
  const { theme } = useTheme();
  return useMemo(() => {
    const css = getComputedStyle(document.documentElement);
    const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
    return {
      grid: v('--chart-grid', 'rgba(255,255,255,0.05)'),
      axis: v('--chart-axis', 'rgba(255,255,255,0.15)'),
      text: v('--color-muted', '#8b98a5'),
      ink: v('--color-ink', '#e6edf3'),
      bg: v('--color-bg', '#0a0d12'),
      tipBg: v('--color-panel', '#0f141b'),
      tipBorder: v('--chart-tip-border', 'rgba(255,255,255,0.1)'),
      accent: v('--color-accent', '#34d399'),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [theme]);
}
