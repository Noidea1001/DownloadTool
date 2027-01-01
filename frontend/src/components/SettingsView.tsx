import React, { useEffect, useState } from 'react';
import { DEFAULT_THEME, THEME_PRESETS } from '../hooks/useThemeSettings';
import { api } from '../services/api';
import type { SystemStatus, UIThemeSettings } from '../types';

interface SettingsViewProps {
  theme: UIThemeSettings;
  onUpdateColor: (key: keyof UIThemeSettings, value: string) => void;
  onApplyPreset: (colors: UIThemeSettings) => void;
  onResetTheme: () => void;
  systemStatus: SystemStatus | null;
  defaultOutputDir: string;
  onChangeDefaultOutputDir: (dir: string) => void;
}

const ACCENT_SWATCHES = ['#3b82f6', '#6366f1', '#0ea5e9', '#10b981', '#f59e0b', '#ec4899'];

interface ColorControlRowProps {
  label: string;
  description: string;
  value: string;
  defaultValue: string;
  quickSwatches?: string[];
  onChange: (hex: string) => void;
}

const ColorControlRow: React.FC<ColorControlRowProps> = ({
  label,
  description,
  value,
  defaultValue,
  quickSwatches,
  onChange,
}) => {
  const [draft, setDraft] = useState(value);

  useEffect(() => {
    setDraft(value);
  }, [value]);

  const handleTextCommit = (raw: string) => {
    setDraft(raw);
    const formatted = raw.startsWith('#') ? raw : `#${raw}`;
    if (/^#[0-9a-fA-F]{6}$/.test(formatted)) {
      onChange(formatted.toLowerCase());
    }
  };

  return (
    <div
      style={{ borderBottom: '1px solid var(--oc-border)' }}
      className="py-3.5 first:pt-0 last:border-b-0 last:pb-0 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
    >
      <div>
        <div className="text-[13px] font-medium">{label}</div>
        <div style={{ color: 'var(--oc-muted)' }} className="text-xs mt-0.5">
          {description}
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {quickSwatches && (
          <div className="hidden md:flex items-center gap-1.5 mr-1.5">
            {quickSwatches.map((sw) => (
              <button
                key={sw}
                type="button"
                onClick={() => onChange(sw)}
                style={{
                  backgroundColor: sw,
                  outline:
                    value.toLowerCase() === sw.toLowerCase()
                      ? '2px solid var(--oc-text)'
                      : 'none',
                  outlineOffset: '1px',
                }}
                className="w-4 h-4 rounded-full transition-transform hover:scale-110"
                title={sw}
              />
            ))}
          </div>
        )}

        <label
          className="relative w-8 h-7 rounded-md border cursor-pointer overflow-hidden shrink-0"
          style={{ borderColor: 'var(--oc-border-strong)', backgroundColor: value }}
          title={`Choose ${label}`}
        >
          <input
            type="color"
            value={value}
            onChange={(e) => onChange(e.target.value)}
            className="opacity-0 absolute inset-0 w-full h-full cursor-pointer"
          />
        </label>

        <input
          type="text"
          value={draft}
          maxLength={7}
          onChange={(e) => handleTextCommit(e.target.value)}
          onBlur={() => setDraft(value)}
          spellCheck={false}
          className="w-[88px] h-7 px-2.5 rounded-md text-xs font-mono uppercase oc-input"
        />

        <button
          type="button"
          disabled={value.toLowerCase() === defaultValue.toLowerCase()}
          onClick={() => onChange(defaultValue)}
          className="h-7 px-2.5 rounded-md text-[11px] font-medium oc-btn-secondary disabled:opacity-30"
        >
          Reset
        </button>
      </div>
    </div>
  );
};

export const SettingsView: React.FC<SettingsViewProps> = ({
  theme,
  onUpdateColor,
  onApplyPreset,
  onResetTheme,
  systemStatus,
  defaultOutputDir,
  onChangeDefaultOutputDir,
}) => {
  const handleBrowseFolder = async () => {
    if (window.omnicutDesktop?.isElectron) {
      const selected = await window.omnicutDesktop.selectDirectory(defaultOutputDir || undefined);
      if (selected) {
        onChangeDefaultOutputDir(selected);
      }
    }
  };

  return (
    <div className="h-full overflow-y-auto px-8 py-7">
      <div className="max-w-3xl mx-auto space-y-7">
        {/* Header */}
        <div
          className="flex items-end justify-between pb-4"
          style={{ borderBottom: '1px solid var(--oc-border)' }}
        >
          <div>
            <h1 className="text-lg font-semibold tracking-tight">Preferences</h1>
            <p style={{ color: 'var(--oc-muted)' }} className="text-xs mt-1">
              Personalize interface surfaces, accent highlights, and default workspace paths.
            </p>
          </div>

          <button
            type="button"
            onClick={onResetTheme}
            className="h-8 px-3 rounded-md text-xs font-medium oc-btn-secondary"
          >
            Restore Defaults
          </button>
        </div>

        {/* 1. Surface & Accent Color Controls */}
        <section className="space-y-2.5">
          <h2 className="text-xs font-semibold" style={{ color: 'var(--oc-muted)' }}>
            Surface & Accent Colors
          </h2>

          <div className="oc-panel rounded-lg px-5 py-4">
            <ColorControlRow
              label="Background Color"
              description="Main workspace canvas, timeline tracks, and editor base tone"
              value={theme.bgColor}
              defaultValue={DEFAULT_THEME.bgColor}
              onChange={(hex) => onUpdateColor('bgColor', hex)}
            />
            <ColorControlRow
              label="Navbar Color"
              description="Top header bar and native Windows titlebar overlay"
              value={theme.navbarColor}
              defaultValue={DEFAULT_THEME.navbarColor}
              onChange={(hex) => onUpdateColor('navbarColor', hex)}
            />
            <ColorControlRow
              label="Sidebar Color"
              description="Left navigation rail and workspace switcher background"
              value={theme.sidebarColor}
              defaultValue={DEFAULT_THEME.sidebarColor}
              onChange={(hex) => onUpdateColor('sidebarColor', hex)}
            />
            <ColorControlRow
              label="Accent Color"
              description="Primary action buttons, active switches, and selection focus"
              value={theme.accentColor}
              defaultValue={DEFAULT_THEME.accentColor}
              quickSwatches={ACCENT_SWATCHES}
              onChange={(hex) => onUpdateColor('accentColor', hex)}
            />
          </div>
        </section>

        {/* 2. Curated Studio Themes */}
        <section className="space-y-2.5">
          <h2 className="text-xs font-semibold" style={{ color: 'var(--oc-muted)' }}>
            Theme Presets
          </h2>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {THEME_PRESETS.map((preset) => {
              const isCurrent =
                theme.bgColor === preset.colors.bgColor &&
                theme.navbarColor === preset.colors.navbarColor &&
                theme.sidebarColor === preset.colors.sidebarColor &&
                theme.accentColor === preset.colors.accentColor;

              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => onApplyPreset(preset.colors)}
                  style={{
                    borderColor: isCurrent ? 'var(--oc-accent)' : 'var(--oc-border)',
                    backgroundColor: 'var(--oc-surface)',
                  }}
                  className="p-3 rounded-lg border text-left transition-all hover:opacity-95"
                >
                  <div
                    style={{
                      borderColor: 'var(--oc-border-strong)',
                      backgroundColor: preset.colors.bgColor,
                    }}
                    className="h-14 w-full rounded-md border overflow-hidden flex flex-col mb-2.5"
                  >
                    <div
                      style={{
                        backgroundColor: preset.colors.navbarColor,
                        borderBottom: '1px solid rgba(128,128,128,0.16)',
                      }}
                      className="h-3.5 w-full px-2 flex items-center gap-1"
                    >
                      <span
                        style={{ backgroundColor: preset.colors.accentColor }}
                        className="w-1.5 h-1.5 rounded-[1px]"
                      />
                    </div>
                    <div className="flex-1 flex">
                      <div
                        style={{
                          backgroundColor: preset.colors.sidebarColor,
                          borderRight: '1px solid rgba(128,128,128,0.16)',
                        }}
                        className="w-8 h-full p-1"
                      >
                        <div
                          style={{ backgroundColor: preset.colors.accentColor }}
                          className="h-1 w-full rounded-full opacity-80"
                        />
                      </div>
                      <div className="flex-1 p-1.5 flex items-end justify-end">
                        <span
                          className="text-[9px] font-mono opacity-55"
                          style={{
                            color: preset.id === 'daylight-paper' ? '#0f172a' : '#e2e8f0',
                          }}
                        >
                          {preset.colors.bgColor}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold">{preset.name}</span>
                    {isCurrent && (
                      <span
                        style={{ color: 'var(--oc-accent)' }}
                        className="text-[10px] font-medium"
                      >
                        Active
                      </span>
                    )}
                  </div>
                  <p
                    style={{ color: 'var(--oc-muted)' }}
                    className="text-[11px] mt-0.5 line-clamp-1"
                  >
                    {preset.description}
                  </p>
                </button>
              );
            })}
          </div>
        </section>

        {/* 3. Storage & Local Runtime */}
        <section className="space-y-2.5">
          <h2 className="text-xs font-semibold" style={{ color: 'var(--oc-muted)' }}>
            Storage & Local Media Runtime
          </h2>

          <div className="oc-panel rounded-lg p-5 space-y-4">
            <div>
              <label className="block text-xs font-medium mb-1.5">Default Download Folder</label>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={defaultOutputDir}
                  onChange={(e) => onChangeDefaultOutputDir(e.target.value)}
                  className="flex-1 h-8 px-3 rounded-md text-xs font-mono oc-input"
                />
                {window.omnicutDesktop?.isElectron && (
                  <button
                    type="button"
                    onClick={handleBrowseFolder}
                    className="h-8 px-3 rounded-md text-xs font-medium oc-btn-secondary"
                  >
                    Browse
                  </button>
                )}
                {defaultOutputDir && (
                  <button
                    type="button"
                    onClick={() => api.revealPath(defaultOutputDir)}
                    className="h-8 px-3 rounded-md text-xs font-medium oc-btn-secondary"
                  >
                    Open
                  </button>
                )}
              </div>
            </div>

            {systemStatus && (
              <div
                style={{ borderTop: '1px solid var(--oc-border)' }}
                className="pt-4 grid grid-cols-1 sm:grid-cols-2 gap-y-2.5 gap-x-8 text-xs"
              >
                <div className="flex items-center justify-between">
                  <span style={{ color: 'var(--oc-muted)' }}>Hardware Video Encoder</span>
                  <span className="font-mono">
                    {systemStatus.nvenc_available ? 'NVIDIA NVENC (GPU)' : 'libx264 (CPU)'}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span style={{ color: 'var(--oc-muted)' }}>Stream Engine</span>
                  <span className="font-mono">yt-dlp {systemStatus.ytdlp_version}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span style={{ color: 'var(--oc-muted)' }}>Speech Transcription</span>
                  <span className="font-mono">
                    {systemStatus.whisper_available ? 'faster-whisper Ready' : 'Not Installed'}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span style={{ color: 'var(--oc-muted)' }}>Stem Separation</span>
                  <span className="font-mono">
                    {systemStatus.demucs_available ? 'Demucs Ready' : 'Not Installed'}
                  </span>
                </div>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
