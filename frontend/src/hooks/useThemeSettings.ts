import { useCallback, useEffect, useState } from 'react';
import type { UIThemeSettings } from '../types';

const STORAGE_KEY = 'omnicut.ui.theme.v1';

export interface ThemePreset {
  id: string;
  name: string;
  description: string;
  colors: UIThemeSettings;
}

export const DEFAULT_THEME: UIThemeSettings = {
  bgColor: '#0e1015',
  navbarColor: '#13161e',
  sidebarColor: '#11131a',
};

export const THEME_PRESETS: ThemePreset[] = [
  {
    id: 'resolve-obsidian',
    name: 'Resolve Obsidian',
    description: 'Neutral dark grading suite with subtle cool separation',
    colors: {
      bgColor: '#0e1015',
      navbarColor: '#13161e',
      sidebarColor: '#11131a',
    },
  },
  {
    id: 'carbon-studio',
    name: 'Carbon Neutral',
    description: 'Pure neutral monochrome studio grays without color cast',
    colors: {
      bgColor: '#121214',
      navbarColor: '#18181b',
      sidebarColor: '#151518',
    },
  },
  {
    id: 'graphite-pro',
    name: 'Graphite Workstation',
    description: 'Mid-tone charcoal preferred for brightly lit rooms',
    colors: {
      bgColor: '#181b22',
      navbarColor: '#1f232d',
      sidebarColor: '#1b1f27',
    },
  },
  {
    id: 'midnight-slate',
    name: 'Midnight Slate',
    description: 'Deep broadcast slate blue hierarchy',
    colors: {
      bgColor: '#0b101b',
      navbarColor: '#101726',
      sidebarColor: '#0e1422',
    },
  },
  {
    id: 'oled-black',
    name: 'Reference Pitch',
    description: 'True black background for HDR and high-contrast video review',
    colors: {
      bgColor: '#050608',
      navbarColor: '#0c0e12',
      sidebarColor: '#090b0e',
    },
  },
  {
    id: 'daylight-paper',
    name: 'Daylight Studio',
    description: 'Clean high-clarity light architectural theme',
    colors: {
      bgColor: '#f4f5f7',
      navbarColor: '#ffffff',
      sidebarColor: '#eceef2',
    },
  },
];

function normalizeHex(hex: string, fallback: string): string {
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
  const valid = normalizeHex(hex, '#0e1015');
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
    text: isLight ? '#111827' : '#f1f5f9',
    muted: isLight ? '#4b5563' : '#94a3b8',
    subtle: isLight ? '#6b7280' : '#64748b',
    border: isLight ? 'rgba(15, 23, 42, 0.11)' : 'rgba(255, 255, 255, 0.08)',
    borderStrong: isLight ? 'rgba(15, 23, 42, 0.20)' : 'rgba(255, 255, 255, 0.15)',
    surface: isLight ? shiftColor(hex, 10) : shiftColor(hex, 8),
    elevated: isLight ? shiftColor(hex, -8) : shiftColor(hex, 15),
    input: isLight ? '#ffffff' : shiftColor(hex, -5),
    hover: isLight ? 'rgba(15, 23, 42, 0.05)' : 'rgba(255, 255, 255, 0.05)',
    active: isLight ? 'rgba(15, 23, 42, 0.09)' : 'rgba(255, 255, 255, 0.09)',
  };
}

function loadInitialTheme(): UIThemeSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_THEME;
    const parsed = JSON.parse(raw) as Partial<UIThemeSettings>;
    return {
      bgColor: normalizeHex(parsed.bgColor || DEFAULT_THEME.bgColor, DEFAULT_THEME.bgColor),
      navbarColor: normalizeHex(
        parsed.navbarColor || DEFAULT_THEME.navbarColor,
        DEFAULT_THEME.navbarColor
      ),
      sidebarColor: normalizeHex(
        parsed.sidebarColor || DEFAULT_THEME.sidebarColor,
        DEFAULT_THEME.sidebarColor
      ),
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
      // ignore storage quota errors
    }

    const bg = zoneTokens(theme.bgColor);
    const nav = zoneTokens(theme.navbarColor);
    const side = zoneTokens(theme.sidebarColor);

    const root = document.documentElement;
    root.style.setProperty('color-scheme', bg.isLight ? 'light' : 'dark');

    // Main Workspace Canvas Variables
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

    // Navbar Variables
    root.style.setProperty('--oc-navbar', theme.navbarColor);
    root.style.setProperty('--oc-navbar-text', nav.text);
    root.style.setProperty('--oc-navbar-muted', nav.muted);
    root.style.setProperty('--oc-navbar-border', nav.border);
    root.style.setProperty('--oc-navbar-hover', nav.hover);

    // Sidebar Variables
    root.style.setProperty('--oc-sidebar', theme.sidebarColor);
    root.style.setProperty('--oc-sidebar-text', side.text);
    root.style.setProperty('--oc-sidebar-muted', side.muted);
    root.style.setProperty('--oc-sidebar-subtle', side.subtle);
    root.style.setProperty('--oc-sidebar-border', side.border);
    root.style.setProperty('--oc-sidebar-hover', side.hover);
    root.style.setProperty('--oc-sidebar-active', side.active);

    // Sync Electron Windows caption overlay with Navbar Color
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
