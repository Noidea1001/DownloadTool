import React, { useEffect, useMemo, useRef, useState } from 'react';
import { THEME_PRESETS } from '../hooks/useThemeSettings';
import type { UIThemeSettings, WorkspaceTab } from '../types';

interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  onSelectTab: (tab: WorkspaceTab) => void;
  onApplyThemePreset: (colors: UIThemeSettings) => void;
  onResetTheme: () => void;
}

interface PaletteAction {
  id: string;
  group: string;
  title: string;
  hint: string;
  onRun: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  isOpen,
  onClose,
  onSelectTab,
  onApplyThemePreset,
  onResetTheme,
}) => {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const actions = useMemo<PaletteAction[]>(() => {
    const navActions: PaletteAction[] = [
      {
        id: 'nav_editor',
        group: 'Studios',
        title: 'Go to Editor Place — Multi-Track Video NLE',
        hint: 'V1 / V2 PiP / Titles / Captions',
        onRun: () => onSelectTab('editor'),
      },
      {
        id: 'nav_dj',
        group: 'Studios',
        title: 'Go to DJ Place — Dual-Deck Live Audio & Stem Mixer',
        hint: '3-Band EQ / FX Pads / Automix / Visualizer',
        onRun: () => onSelectTab('dj'),
      },
      {
        id: 'nav_capture',
        group: 'Studios',
        title: 'Go to Capture Place — Screen, System Audio & Webcam Recorder',
        hint: '1080p MP4 Live Capture',
        onRun: () => onSelectTab('capture'),
      },
      {
        id: 'nav_downloader',
        group: 'Media & Tools',
        title: 'Go to Downloader — URL, Playlist & Zero-API Web Search',
        hint: 'MP4 / MP3 / FLAC / M4A / WAV',
        onRun: () => onSelectTab('downloader'),
      },
      {
        id: 'nav_toolbox',
        group: 'Media & Tools',
        title: 'Go to Media Toolkit — 10-in-1 Converter, Compressor, Merger & Watermark',
        hint: 'Convert / Compress / Merge / Watermark',
        onRun: () => onSelectTab('toolbox'),
      },
      {
        id: 'nav_settings',
        group: 'System',
        title: 'Open Preferences — Custom Background, Navbar, Sidebar & Accent Colors',
        hint: 'Appearance & Engine Status',
        onRun: () => onSelectTab('settings'),
      },
    ];

    const themeActions: PaletteAction[] = THEME_PRESETS.map((preset) => ({
      id: `theme_${preset.id}`,
      group: 'Themes',
      title: `Apply Theme: ${preset.name}`,
      hint: preset.colors.accentColor.toUpperCase(),
      onRun: () => onApplyThemePreset(preset.colors),
    }));

    themeActions.push({
      id: 'theme_reset',
      group: 'Themes',
      title: 'Reset Theme to Default Studio Obsidian',
      hint: 'Default',
      onRun: onResetTheme,
    });

    return [...navActions, ...themeActions];
  }, [onApplyThemePreset, onResetTheme, onSelectTab]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return actions;
    return actions.filter(
      (a) =>
        a.title.toLowerCase().includes(q) ||
        a.group.toLowerCase().includes(q) ||
        a.hint.toLowerCase().includes(q)
    );
  }, [actions, query]);

  useEffect(() => {
    if (isOpen) {
      setQuery('');
      setActiveIndex(0);
      window.setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [isOpen]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  if (!isOpen) return null;

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((i) => (filtered.length > 0 ? (i + 1) % filtered.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((i) =>
        filtered.length > 0 ? (i - 1 + filtered.length) % filtered.length : 0
      );
    } else if (e.key === 'Enter' && filtered[activeIndex]) {
      e.preventDefault();
      filtered[activeIndex].onRun();
      onClose();
    }
  };

  return (
    <div
      onClick={onClose}
      onKeyDown={handleKeyDown}
      className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-start justify-center pt-[13vh] p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl oc-panel rounded-xl shadow-2xl overflow-hidden"
      >
        {/* Search Input */}
        <div
          style={{ borderBottom: '1px solid var(--oc-border)' }}
          className="px-4 h-12 flex items-center gap-3"
        >
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to Editor Place, DJ Place, Capture Place, Toolkit, or switch theme..."
            className="flex-1 bg-transparent text-xs outline-none border-none"
            style={{ color: 'var(--oc-text)' }}
          />
          <span
            style={{ color: 'var(--oc-subtle)', borderColor: 'var(--oc-border)' }}
            className="px-1.5 py-0.5 rounded border text-[10px] font-mono"
          >
            ESC
          </span>
        </div>

        {/* Filtered Action Rows */}
        <div className="max-h-72 overflow-y-auto p-2 space-y-0.5">
          {filtered.length === 0 ? (
            <div style={{ color: 'var(--oc-muted)' }} className="py-6 text-center text-xs">
              No matching commands found
            </div>
          ) : (
            filtered.map((item, idx) => {
              const selected = idx === activeIndex;
              return (
                <button
                  key={item.id}
                  type="button"
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => {
                    item.onRun();
                    onClose();
                  }}
                  style={{
                    backgroundColor: selected ? 'var(--oc-accent-soft)' : 'transparent',
                    borderColor: selected ? 'var(--oc-accent)' : 'transparent',
                  }}
                  className="w-full px-3 py-2 rounded-md border flex items-center justify-between gap-3 text-left text-xs transition-colors"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      style={{ color: 'var(--oc-subtle)' }}
                      className="text-[10px] font-mono uppercase w-16 shrink-0"
                    >
                      {item.group}
                    </span>
                    <span className="font-medium truncate">{item.title}</span>
                  </div>
                  <span
                    style={{ color: 'var(--oc-muted)' }}
                    className="text-[10.5px] font-mono shrink-0"
                  >
                    {item.hint}
                  </span>
                </button>
              );
            })
          )}
        </div>

        {/* Studio Keyboard Shortcut Reference Footer */}
        <div
          style={{
            borderTop: '1px solid var(--oc-border)',
            backgroundColor: 'var(--oc-input)',
            color: 'var(--oc-muted)',
          }}
          className="px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-[10.5px] font-mono"
        >
          <span>Space: Play</span>
          <span>Ctrl+B: Split</span>
          <span>I / O: Range</span>
          <span>M: Marker</span>
          <span>Ctrl+Z/Y: Undo/Redo</span>
        </div>
      </div>
    </div>
  );
};
