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

interface ColorControlRowProps {
  label: string;
  description: string;
  value: string;
  defaultValue: string;
  onChange: (hex: string) => void;
}

const ColorControlRow: React.FC<ColorControlRowProps> = ({
  label,
  description,
  value,
  defaultValue,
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
      className="py-4 first:pt-0 last:border-b-0 last:pb-0 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
    >
      <div>
        <div className="text-xs font-semibold">{label}</div>
        <div style={{ color: 'var(--oc-muted)' }} className="text-xs mt-0.5">
          {description}
        </div>
      </div>

      <div className="flex items-center gap-2.5 shrink-0">
        <label className="relative w-9 h-8 rounded border cursor-pointer overflow-hidden shrink-0"
          style={{ borderColor: 'var(--oc-border-strong)', backgroundColor: value }}
          title={`Pick ${label}`}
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
          className="w-24 h-8 px-2.5 rounded text-xs font-mono uppercase oc-input"
        />

        <button
          type="button"
          disabled={value.toLowerCase() === defaultValue.toLowerCase()}
          onClick={() => onChange(defaultValue)}
          className="h-8 px-2.5 rounded text-[11px] font-medium oc-btn-secondary disabled:opacity-35"
        >
          Default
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
    <div className="h-full overflow-y-auto p-6">
      <div className="max-w-4xl mx-auto space-y-6">
        {/* Page Header */}
        <div className="flex items-end justify-between pb-4" style={{ borderBottom: '1px solid var(--oc-border)' }}>
          <div>
            <h1 className="text-base font-semibold tracking-tight">Appearance & Studio Settings</h1>
            <p style={{ color: 'var(--oc-muted)' }} className="text-xs mt-1">
              Customize workspace surface colors and inspect local media engine paths. Changes apply immediately.
            </p>
          </div>

          <button
            type="button"
            onClick={onResetTheme}
            className="h-8 px-3 rounded text-xs font-medium oc-btn-secondary"
          >
            Reset All Colors
          </button>
        </div>

        {/* Custom Surface Color Controls */}
        <section className="oc-panel rounded-lg p-5">
          <div className="mb-4">
            <h2 className="text-xs font-mono uppercase tracking-[0.1em]" style={{ color: 'var(--oc-muted)' }}>
              Custom Interface Colors
            </h2>
          </div>

          <div>
            <ColorControlRow
              label="Background Color"
              description="Primary workspace canvas and editor surface tone"
              value={theme.bgColor}
              defaultValue={DEFAULT_THEME.bgColor}
              onChange={(hex) => onUpdateColor('bgColor', hex)}
            />
            <ColorControlRow
              label="Navbar Color"
              description="Top application header and Windows titlebar caption overlay"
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
          </div>
        </section>

        {/* Curated Workstation Color Presets */}
        <section className="oc-panel rounded-lg p-5">
          <div className="mb-4">
            <h2 className="text-xs font-mono uppercase tracking-[0.1em]" style={{ color: 'var(--oc-muted)' }}>
              Workstation Presets
            </h2>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {THEME_PRESETS.map((preset) => {
              const isCurrent =
                theme.bgColor === preset.colors.bgColor &&
                theme.navbarColor === preset.colors.navbarColor &&
                theme.sidebarColor === preset.colors.sidebarColor;

              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => onApplyPreset(preset.colors)}
                  style={{
                    borderColor: isCurrent ? '#38bdf8' : 'var(--oc-border)',
                    backgroundColor: 'var(--oc-elevated)',
                  }}
                  className="p-3 rounded-md border text-left transition-colors hover:opacity-95"
                >
                  {/* Mini Architectural Zone Preview */}
                  <div
                    style={{
                      borderColor: 'var(--oc-border-strong)',
                      backgroundColor: preset.colors.bgColor,
                    }}
                    className="h-14 w-full rounded border overflow-hidden flex flex-col mb-2.5"
                  >
                    <div
                      style={{
                        backgroundColor: preset.colors.navbarColor,
                        borderBottom: '1px solid rgba(128,128,128,0.2)',
                      }}
                      className="h-3.5 w-full"
                    />
                    <div className="flex-1 flex">
                      <div
                        style={{
                          backgroundColor: preset.colors.sidebarColor,
                          borderRight: '1px solid rgba(128,128,128,0.2)',
                        }}
                        className="w-8 h-full"
                      />
                      <div className="flex-1 p-1.5 flex items-end justify-end">
                        <span className="text-[9px] font-mono opacity-60" style={{
                          color: preset.id === 'daylight-paper' ? '#111827' : '#e2e8f0'
                        }}>
                          {preset.colors.bgColor.toUpperCase()}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold">{preset.name}</span>
                    {isCurrent && (
                      <span className="text-[10px] font-mono text-sky-400 uppercase">Active</span>
                    )}
                  </div>
                  <p style={{ color: 'var(--oc-muted)' }} className="text-[11px] mt-0.5 line-clamp-1">
                    {preset.description}
                  </p>
                </button>
              );
            })}
          </div>
        </section>

        {/* Storage & Local Engine Configuration */}
        <section className="oc-panel rounded-lg p-5 space-y-4">
          <h2 className="text-xs font-mono uppercase tracking-[0.1em]" style={{ color: 'var(--oc-muted)' }}>
            Storage & Local Media Engine
          </h2>

          <div>
            <label className="block text-xs font-medium mb-1.5">Default Download Location</label>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={defaultOutputDir}
                onChange={(e) => onChangeDefaultOutputDir(e.target.value)}
                className="flex-1 h-8 px-3 rounded text-xs font-mono oc-input"
              />
              {window.omnicutDesktop?.isElectron && (
                <button
                  type="button"
                  onClick={handleBrowseFolder}
                  className="h-8 px-3 rounded text-xs font-medium oc-btn-secondary"
                >
                  Browse
                </button>
              )}
              {defaultOutputDir && (
                <button
                  type="button"
                  onClick={() => api.revealPath(defaultOutputDir)}
                  className="h-8 px-3 rounded text-xs font-medium oc-btn-secondary"
                >
                  Open Folder
                </button>
              )}
            </div>
          </div>

          {systemStatus && (
            <div
              style={{ borderTop: '1px solid var(--oc-border)' }}
              className="pt-4 grid grid-cols-1 sm:grid-cols-2 gap-y-2.5 gap-x-6 text-xs"
            >
              <div className="flex items-center justify-between">
                <span style={{ color: 'var(--oc-muted)' }}>Video Encoder</span>
                <span className="font-mono">
                  {systemStatus.nvenc_available ? 'h264_nvenc (Hardware GPU)' : 'libx264 (CPU)'}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span style={{ color: 'var(--oc-muted)' }}>Downloader Core</span>
                <span className="font-mono">yt-dlp {systemStatus.ytdlp_version}</span>
              </div>
              <div className="flex items-center justify-between">
                <span style={{ color: 'var(--oc-muted)' }}>FFmpeg Binary</span>
                <span className="font-mono">
                  {systemStatus.ffmpeg_available ? 'Verified Local' : 'Not Detected'}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span style={{ color: 'var(--oc-muted)' }}>Workspace Path</span>
                <span
                  className="font-mono truncate max-w-[220px]"
                  title={systemStatus.workspace_dir}
                >
                  {systemStatus.workspace_dir}
                </span>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
