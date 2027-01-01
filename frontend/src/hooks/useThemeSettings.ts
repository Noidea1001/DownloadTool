import { useCallback, useEffect, useState } from 'react';
import type { UIThemeSettings } from '../types';

const STORAGE_KEY = 'omnicut.ui.theme.v2';

export interface ThemePreset {
  id: string;
  name: string;
  description: string;
  colors: UIThemeSettings;
}

export const DEFAULT_THEME: UIThemeSettings = {
  bgColor: '#0f1115',
  navbarColor: '#14171d',
  sidebarColor: '#12151a',
  accentColor: '#3b82f6',
};

export const THEME_PRESETS: ThemePreset[] = [
  {
    id: 'studio-obsidian',
    name: 'Studio Obsidian',
    description: 'Balanced dark workstation palette with cobalt accent',
    colors: {
      bgColor: '#0f1115',
      navbarColor: '#14171d',
      sidebarColor: '#12151a',
      accentColor: '#3b82f6',
    },
  },
  {
    id: 'linear-zinc',
    name: 'Linear Zinc',
    description: 'Pure neutral monochrome grays with crisp indigo accent',
    colors: {
      bgColor: '#111113',
      navbarColor: '#18181b',
      sidebarColor: '#141417',
      accentColor: '#6366f1',
    },
  },
  {
    id: 'davinci-graphite',
    name: 'Resolve Graphite',
    description: 'Mid-tone charcoal preferred for long editing sessions',
    colors: {
      bgColor: '#17191e',
      navbarColor: '#1e2128',
      sidebarColor: '#1a1d23',
      accentColor: '#0ea5e9',
    },
  },
  {
    id: 'oled-reference',
    name: 'OLED Pitch',
    description: 'Deep reference black for high-contrast color review',
    colors: {
      bgColor: '#08090b',
      navbarColor: '#0e1014',
      sidebarColor: '#0b0d10',
      accentColor: '#22c55e',
    },
  },
  {
    id: 'nordic-slate',
    name: 'Nordic Slate',
    description: 'Subtle cool architectural slate hierarchy',
    colors: {
      bgColor: '#0d121c',
      navbarColor: '#121826',
      sidebarColor: '#101521',
      accentColor: '#38bdf8',
    },
  },
  {
    id: 'daylight-paper',
    name: 'Daylight Minimal',
    description: 'Clean light editorial workstation for bright studios',
    colors: {
      bgColor: '#f6f7f9',
      navbarColor: '#ffffff',
      sidebarColor: '#eff1f5',
      accentColor: '#2563eb',
    },
  },
];

function normalizeHex(hex: string | undefined, fallback: string): string {
  if (!hex) return fallback;
  const cleaned = hex.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(cleaned)) {
    return cleaned.toLowerCase();
  }
  if (/^#[0-9a-fA-F]{3}$/.test(cleaned)) {
    const r = cleaned[1];
    const g = cleaned[2];
    const b = cleaned[3];
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return fallback;
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const valid = normalizeHex(hex, '#0f1115');
  return {
    r: parseInt(valid.slice(1, 3), 16),
    g: parseInt(valid.slice(3, 5), 16),
    b: parseInt(valid.slice(5, 7), 16),
  };
}

function shiftColor(hex: string, amount: number): string {
  const { r, g, b } = hexToRgb(hex);
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  const nr = clamp(r + amount);
  const ng = clamp(g + amount);
  const nb = clamp(b + amount);
  return `#${nr.toString(16).padStart(2, '0')}${ng.toString(16).padStart(2, '0')}${nb
    .toString(16)
    .padStart(2, '0')}`;
}

function relativeLuminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  const toLinear = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function zoneTokens(hex: string) {
  const lum = relativeLuminance(hex);
  const isLight = lum > 0.42;
  return {
    isLight,
    text: isLight ? '#0f172a' : '#f1f5f9',
    muted: isLight ? '#475569' : '#94a3b8',
    subtle: isLight ? '#64748b' : '#64748b',
    border: isLight ? 'rgba(15, 23, 42, 0.09)' : 'rgba(255, 255, 255, 0.075)',
    borderStrong: isLight ? 'rgba(15, 23, 42, 0.16)' : 'rgba(255, 255, 255, 0.14)',
    surface: isLight ? '#ffffff' : shiftColor(hex, 7),
    elevated: isLight ? shiftColor(hex, -7) : shiftColor(hex, 13),
    input: isLight ? '#ffffff' : shiftColor(hex, -4),
    hover: isLight ? 'rgba(15, 23, 42, 0.04)' : 'rgba(255, 255, 255, 0.04)',
    active: isLight ? 'rgba(15, 23, 42, 0.07)' : 'rgba(255, 255, 255, 0.075)',
    gridLine: isLight ? 'rgba(15, 23, 42, 0.04)' : 'rgba(255, 255, 255, 0.03)',
  };
}

function loadInitialTheme(): UIThemeSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY) || localStorage.getItem('omnicut.ui.theme.v1');
    if (!raw) return DEFAULT_THEME;
    const parsed = JSON.parse(raw) as Partial<UIThemeSettings>;
    return {
      bgColor: normalizeHex(parsed.bgColor, DEFAULT_THEME.bgColor),
      navbarColor: normalizeHex(parsed.navbarColor, DEFAULT_THEME.navbarColor),
      sidebarColor: normalizeHex(parsed.sidebarColor, DEFAULT_THEME.sidebarColor),
      accentColor: normalizeHex(parsed.accentColor, DEFAULT_THEME.accentColor),
    };
  } catch {
    return DEFAULT_THEME;
  }
}

export function useThemeSettings() {
  const [theme, setTheme] = useState<UIThemeSettings>(loadInitialTheme);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(theme));
    } catch {
      // ignore
    }

    const bg = zoneTokens(theme.bgColor);
    const nav = zoneTokens(theme.navbarColor);
    const side = zoneTokens(theme.sidebarColor);
    const accRgb = hexToRgb(theme.accentColor);
    const accHover = shiftColor(theme.accentColor, -14);

    const root = document.documentElement;
    root.style.setProperty('color-scheme', bg.isLight ? 'light' : 'dark');

    // Accent Tokens
    root.style.setProperty('--oc-accent', theme.accentColor);
    root.style.setProperty('--oc-accent-hover', accHover);
    root.style.setProperty(
      '--oc-accent-soft',
      `rgba(${accRgb.r}, ${accRgb.g}, ${accRgb.b}, 0.14)`
    );
    root.style.setProperty(
      '--oc-accent-ring',
      `rgba(${accRgb.r}, ${accRgb.g}, ${accRgb.b}, 0.32)`
    );

    // Main Canvas Tokens
    root.style.setProperty('--oc-bg', theme.bgColor);
    root.style.setProperty('--oc-surface', bg.surface);
    root.style.setProperty('--oc-elevated', bg.elevated);
    root.style.setProperty('--oc-input', bg.input);
    root.style.setProperty('--oc-text', bg.text);
    root.style.setProperty('--oc-muted', bg.muted);
    root.style.setProperty('--oc-subtle', bg.subtle);
    root.style.setProperty('--oc-border', bg.border);
    root.style.setProperty('--oc-border-strong', bg.borderStrong);
    root.style.setProperty('--oc-hover', bg.hover);
    root.style.setProperty('--oc-active', bg.active);
    root.style.setProperty('--oc-grid', bg.gridLine);

    // Navbar Tokens
    root.style.setProperty('--oc-navbar', theme.navbarColor);
    root.style.setProperty('--oc-navbar-text', nav.text);
    root.style.setProperty('--oc-navbar-muted', nav.muted);
    root.style.setProperty('--oc-navbar-border', nav.border);
    root.style.setProperty('--oc-navbar-hover', nav.hover);

    // Sidebar Tokens
    root.style.setProperty('--oc-sidebar', theme.sidebarColor);
    root.style.setProperty('--oc-sidebar-text', side.text);
    root.style.setProperty('--oc-sidebar-muted', side.muted);
    root.style.setProperty('--oc-sidebar-subtle', side.subtle);
    root.style.setProperty('--oc-sidebar-border', side.border);
    root.style.setProperty('--oc-sidebar-hover', side.hover);
    root.style.setProperty('--oc-sidebar-active', side.active);

    if (window.omnicutDesktop?.isElectron && window.omnicutDesktop.setTitleBarOverlay) {
      window.omnicutDesktop.setTitleBarOverlay({
        color: theme.navbarColor,
        symbolColor: nav.isLight ? '#334155' : '#94a3b8',
        bgColor: theme.bgColor,
      });
    }
  }, [theme]);

  const updateColor = useCallback((key: keyof UIThemeSettings, value: string) => {
    setTheme((prev) => ({
      ...prev,
      [key]: normalizeHex(value, prev[key]),
    }));
  }, []);

  const applyPreset = useCallback((colors: UIThemeSettings) => {
    setTheme({
      bgColor: normalizeHex(colors.bgColor, DEFAULT_THEME.bgColor),
      navbarColor: normalizeHex(colors.navbarColor, DEFAULT_THEME.navbarColor),
      sidebarColor: normalizeHex(colors.sidebarColor, DEFAULT_THEME.sidebarColor),
      accentColor: normalizeHex(colors.accentColor, DEFAULT_THEME.accentColor),
    });
  }, []);

  const resetTheme = useCallback(() => {
    setTheme(DEFAULT_THEME);
  }, []);

  return {
    theme,
    updateColor,
    applyPreset,
    resetTheme,
  };
}
