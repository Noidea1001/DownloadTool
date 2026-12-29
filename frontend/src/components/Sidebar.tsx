import React from 'react';
import type { SystemStatus, UIThemeSettings, WorkspaceTab } from '../types';

interface SidebarProps {
  activeTab: WorkspaceTab;
  onTabChange: (tab: WorkspaceTab) => void;
  activeDownloadsCount: number;
  mediaBinCount: number;
  systemStatus: SystemStatus | null;
  theme: UIThemeSettings;
}

export const Sidebar: React.FC<SidebarProps> = ({
  activeTab,
  onTabChange,
  activeDownloadsCount,
  mediaBinCount,
  systemStatus,
  theme,
}) => {
  const navItems: Array<{
    id: WorkspaceTab;
    label: string;
    badge?: number;
    group: 'workspace' | 'system';
  }> = [
    {
      id: 'downloader',
      label: 'Downloader',
      badge: activeDownloadsCount > 0 ? activeDownloadsCount : undefined,
      group: 'workspace',
    },
    {
      id: 'editor',
      label: 'Media Studio',
      badge: mediaBinCount > 0 ? mediaBinCount : undefined,
      group: 'workspace',
    },
    {
      id: 'settings',
      label: 'Settings',
      group: 'system',
    },
  ];

  const renderItem = (item: (typeof navItems)[number]) => {
    const isActive = activeTab === item.id;
    return (
      <button
        key={item.id}
        type="button"
        onClick={() => onTabChange(item.id)}
        style={{
          backgroundColor: isActive ? 'var(--oc-sidebar-active)' : 'transparent',
          color: isActive ? 'var(--oc-sidebar-text)' : 'var(--oc-sidebar-muted)',
        }}
        className="relative w-full h-9 px-3 rounded-md flex items-center justify-between text-xs font-medium transition-colors hover:opacity-95 text-left"
      >
        {isActive && (
          <span className="absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-r bg-sky-400" />
        )}
        <span>{item.label}</span>
        {item.badge !== undefined && (
          <span
            style={{
              border: '1px solid var(--oc-sidebar-border)',
              color: 'var(--oc-sidebar-text)',
            }}
            className="px-1.5 py-0.2 rounded text-[10px] font-mono tabular-nums"
          >
            {item.badge}
          </span>
        )}
      </button>
    );
  };

  return (
    <aside
      style={{
        backgroundColor: 'var(--oc-sidebar)',
        color: 'var(--oc-sidebar-text)',
        borderRight: '1px solid var(--oc-sidebar-border)',
      }}
      className="w-52 shrink-0 flex flex-col justify-between select-none"
    >
      {/* Navigation Rail */}
      <div className="p-3 space-y-5">
        <div>
          <div
            style={{ color: 'var(--oc-sidebar-subtle)' }}
            className="px-3 mb-1.5 text-[10px] font-mono uppercase tracking-[0.12em]"
          >
            Workspace
          </div>
          <div className="space-y-0.5">
            {navItems.filter((i) => i.group === 'workspace').map(renderItem)}
          </div>
        </div>

        <div>
          <div
            style={{ color: 'var(--oc-sidebar-subtle)' }}
            className="px-3 mb-1.5 text-[10px] font-mono uppercase tracking-[0.12em]"
          >
            Configuration
          </div>
          <div className="space-y-0.5">
            {navItems.filter((i) => i.group === 'system').map(renderItem)}
          </div>
        </div>
      </div>

      {/* Bottom Workstation Footer: Active Theme Swatches & Version Spec */}
      <div
        style={{ borderTop: '1px solid var(--oc-sidebar-border)' }}
        className="p-3 space-y-2.5"
      >
        <button
          type="button"
          onClick={() => onTabChange('settings')}
          style={{ border: '1px solid var(--oc-sidebar-border)' }}
          className="w-full px-2.5 py-2 rounded-md flex items-center justify-between text-left hover:opacity-90 transition-opacity"
          title="Customize Background, Navbar, and Sidebar colors"
        >
          <span
            style={{ color: 'var(--oc-sidebar-muted)' }}
            className="text-[11px] font-medium"
          >
            Theme Colors
          </span>
          <span className="flex items-center gap-1">
            <span
              style={{
                backgroundColor: theme.bgColor,
                border: '1px solid var(--oc-sidebar-border)',
              }}
              className="w-3 h-3 rounded-sm"
              title={`Background: ${theme.bgColor}`}
            />
            <span
              style={{
                backgroundColor: theme.navbarColor,
                border: '1px solid var(--oc-sidebar-border)',
              }}
              className="w-3 h-3 rounded-sm"
              title={`Navbar: ${theme.navbarColor}`}
            />
            <span
              style={{
                backgroundColor: theme.sidebarColor,
                border: '1px solid var(--oc-sidebar-border)',
              }}
              className="w-3 h-3 rounded-sm"
              title={`Sidebar: ${theme.sidebarColor}`}
            />
          </span>
        </button>

        <div
          style={{ color: 'var(--oc-sidebar-subtle)' }}
          className="px-1 flex items-center justify-between text-[10px] font-mono"
        >
          <span>LOCAL MODE</span>
          <span>{systemStatus ? `yt-dlp ${systemStatus.ytdlp_version}` : 'v0.1.0'}</span>
        </div>
      </div>
    </aside>
  );
};
