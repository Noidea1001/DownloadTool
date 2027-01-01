import React from 'react';
import type { SystemStatus, WorkspaceTab } from '../types';

interface TopBarProps {
  activeTab: WorkspaceTab;
  onTabChange: (tab: WorkspaceTab) => void;
  onOpenCommandPalette: () => void;
  systemStatus: SystemStatus | null;
  wsConnected: boolean;
}

const SECTION_TITLES: Record<WorkspaceTab, string> = {
  downloader: 'Media Acquisition',
  editor: 'Editor Place',
  dj: 'DJ Place',
  capture: 'Capture Place',
  toolbox: 'Media Toolkit',
  settings: 'Preferences',
};

const STUDIO_PLACES: Array<{ id: WorkspaceTab; label: string }> = [
  { id: 'editor', label: 'Editor Place' },
  { id: 'dj', label: 'DJ Place' },
  { id: 'capture', label: 'Capture Place' },
  { id: 'downloader', label: 'Downloader' },
  { id: 'toolbox', label: 'Toolkit' },
];

export const TopBar: React.FC<TopBarProps> = ({
  activeTab,
  onTabChange,
  onOpenCommandPalette,
  systemStatus,
  wsConnected,
}) => {
  const isWindowsElectron =
    typeof window !== 'undefined' &&
    Boolean(window.omnicutDesktop?.isElectron) &&
    window.omnicutDesktop?.platform === 'win32';

  const encoderLabel = !systemStatus
    ? ''
    : !systemStatus.ffmpeg_available
      ? 'FFmpeg Missing'
      : systemStatus.nvenc_available
        ? 'NVENC GPU'
        : 'x264 CPU';

  return (
    <header
      style={{
        backgroundColor: 'var(--oc-navbar)',
        color: 'var(--oc-navbar-text)',
        borderBottom: '1px solid var(--oc-navbar-border)',
      }}
      className={`h-10 flex items-center justify-between px-4 select-none app-drag-region shrink-0 z-30 ${
        isWindowsElectron ? 'pr-36' : ''
      }`}
    >
      {/* Left: Minimal Brand Mark & Active Place Breadcrumb */}
      <div className="flex items-center gap-2.5 min-w-0">
        <span
          style={{ backgroundColor: 'var(--oc-accent)' }}
          className="w-2 h-2 rounded-[2px] shrink-0"
        />
        <span className="text-[13px] font-semibold tracking-tight">OmniCut</span>
        <span style={{ color: 'var(--oc-navbar-muted)' }} className="text-xs opacity-35">
          /
        </span>
        <span style={{ color: 'var(--oc-navbar-muted)' }} className="text-xs font-medium truncate">
          {SECTION_TITLES[activeTab]}
        </span>
      </div>

      {/* Center: DaVinci / Rekordbox-Style Quick Studio Place Switcher */}
      <div className="hidden lg:flex items-center app-no-drag">
        <div className="oc-segmented">
          {STUDIO_PLACES.map((place) => (
            <button
              key={place.id}
              type="button"
              data-active={activeTab === place.id}
              onClick={() => onTabChange(place.id)}
              className="oc-segmented-item h-6 px-2.5 text-[11px]"
            >
              {place.label}
            </button>
          ))}
        </div>
      </div>

      {/* Right: Command Palette Trigger + Serene Engine Status Pill */}
      <div className="flex items-center gap-2 app-no-drag">
        <button
          type="button"
          onClick={onOpenCommandPalette}
          style={{
            borderColor: 'var(--oc-navbar-border)',
            color: 'var(--oc-navbar-muted)',
          }}
          className="h-6 px-2 rounded-md border text-[10.5px] font-mono hover:opacity-90 transition-opacity"
          title="Open Studio Command Palette (Ctrl+K)"
        >
          Ctrl K
        </button>

        <div
          style={{
            borderColor: 'var(--oc-navbar-border)',
            color: 'var(--oc-navbar-muted)',
          }}
          className="flex items-center gap-2 px-2.5 py-0.5 rounded-full border text-[11px]"
        >
          <span
            className={`w-1.5 h-1.5 rounded-full ${
              wsConnected ? 'bg-emerald-500' : 'bg-amber-500'
            }`}
          />
          <span className="font-medium">{wsConnected ? 'Engine Online' : 'Connecting'}</span>
          {encoderLabel && (
            <>
              <span className="opacity-35">·</span>
              <span className="font-mono text-[10px]">{encoderLabel}</span>
            </>
          )}
        </div>
      </div>
    </header>
  );
};
