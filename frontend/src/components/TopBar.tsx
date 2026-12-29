import React from 'react';
import type { SystemStatus, WorkspaceTab } from '../types';

interface TopBarProps {
  activeTab: WorkspaceTab;
  onTabChange: (tab: WorkspaceTab) => void;
  systemStatus: SystemStatus | null;
  wsConnected: boolean;
}

const SECTION_LABELS: Record<WorkspaceTab, string> = {
  downloader: 'Universal Downloader',
  editor: 'Media Studio',
  settings: 'Preferences & Appearance',
};

export const TopBar: React.FC<TopBarProps> = ({
  activeTab,
  onTabChange,
  systemStatus,
  wsConnected,
}) => {
  const isWindowsElectron =
    typeof window !== 'undefined' &&
    Boolean(window.omnicutDesktop?.isElectron) &&
    window.omnicutDesktop?.platform === 'win32';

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
      {/* Left: Workstation Wordmark & Active Context Breadcrumb */}
      <div className="flex items-center gap-3 min-w-0">
        <span className="text-xs font-bold tracking-[0.14em] uppercase">OMNICUT</span>
        <span style={{ color: 'var(--oc-navbar-muted)' }} className="text-xs opacity-40">
          /
        </span>
        <span
          style={{ color: 'var(--oc-navbar-muted)' }}
          className="text-xs font-medium truncate"
        >
          {SECTION_LABELS[activeTab]}
        </span>
      </div>

      {/* Right: Clean Typographic Engine Telemetry */}
      <div className="flex items-center gap-4 app-no-drag text-[11px] font-mono">
        {systemStatus && (
          <div
            style={{ color: 'var(--oc-navbar-muted)' }}
            className="hidden sm:flex items-center gap-2"
            title={systemStatus.ffmpeg_version || 'Local FFmpeg encoder'}
          >
            <span>ENCODER</span>
            <span
              style={{
                color: 'var(--oc-navbar-text)',
                border: '1px solid var(--oc-navbar-border)',
              }}
              className="px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase"
            >
              {!systemStatus.ffmpeg_available
                ? 'MISSING'
                : systemStatus.nvenc_available
                  ? 'NVENC GPU'
                  : 'CPU X264'}
            </span>
          </div>
        )}

        <div className="flex items-center gap-2">
          <span
            className={`w-1.5 h-1.5 rounded-full ${
              wsConnected ? 'bg-emerald-500' : 'bg-amber-500'
            }`}
          />
          <span style={{ color: 'var(--oc-navbar-muted)' }} className="text-[11px]">
            {wsConnected ? 'ENGINE READY' : 'CONNECTING'}
          </span>
        </div>

        <button
          type="button"
          onClick={() => onTabChange(activeTab === 'settings' ? 'downloader' : 'settings')}
          style={{
            color: activeTab === 'settings' ? '#38bdf8' : 'var(--oc-navbar-muted)',
            border: '1px solid var(--oc-navbar-border)',
          }}
          className="px-2.5 py-0.5 rounded text-[11px] font-sans font-medium hover:opacity-90 transition-opacity"
        >
          {activeTab === 'settings' ? 'Close Settings' : 'Settings'}
        </button>
      </div>
    </header>
  );
};
