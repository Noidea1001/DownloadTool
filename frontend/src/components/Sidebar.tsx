import React from 'react';
import type { SystemStatus, UIThemeSettings, WorkspaceTab } from '../types';

interface SidebarProps {
  activeTab: WorkspaceTab;
  onTabChange: (tab: WorkspaceTab) => void;
  activeDownloadsCount: number;
  activeToolkitCount: number;
  mediaBinCount: number;
  djLoadedCount: number;
  systemStatus: SystemStatus | null;
  theme: UIThemeSettings;
}

export const Sidebar: React.FC<SidebarProps> = ({
  activeTab,
  onTabChange,
  activeDownloadsCount,
  activeToolkitCount,
  mediaBinCount,
  djLoadedCount,
  systemStatus,
  theme,
}) => {
  const studioPlaces: Array<{
    id: WorkspaceTab;
    label: string;
    badge?: number | string;
  }> = [
    {
      id: 'editor',
      label: 'Editor Place',
      badge: mediaBinCount > 0 ? mediaBinCount : undefined,
    },
    {
      id: 'dj',
      label: 'DJ Place',
      badge: djLoadedCount > 0 ? `${djLoadedCount}/2` : 'A·B',
    },
    {
      id: 'capture',
      label: 'Capture Place',
      badge: 'REC',
    },
  ];

  const utilityItems: Array<{
    id: WorkspaceTab;
    label: string;
    badge?: number | string;
  }> = [
    {
      id: 'downloader',
      label: 'Downloader',
      badge: activeDownloadsCount > 0 ? activeDownloadsCount : undefined,
    },
    {
      id: 'toolbox',
      label: 'Media Toolkit',
      badge: activeToolkitCount > 0 ? activeToolkitCount : '10',
    },
  ];

  const renderNavButton = (id: WorkspaceTab, label: string, badge?: number | string) => {
    const isActive = activeTab === id;
    return (
      <button
        key={id}
        type="button"
        onClick={() => onTabChange(id)}
        style={{
          backgroundColor: isActive ? 'var(--oc-sidebar-active)' : 'transparent',
          color: isActive ? 'var(--oc-sidebar-text)' : 'var(--oc-sidebar-muted)',
        }}
        className="relative w-full h-8 px-3 rounded-md flex items-center justify-between text-[12.5px] font-medium transition-colors text-left hover:opacity-95"
      >
        {isActive && (
          <span
            style={{ backgroundColor: 'var(--oc-accent)' }}
            className="absolute left-0 top-1.5 bottom-1.5 w-[2.5px] rounded-r"
          />
        )}
        <span>{label}</span>
        {badge !== undefined && (
          <span
            style={{
              backgroundColor: 'var(--oc-sidebar-hover)',
              border: '1px solid var(--oc-sidebar-border)',
              color: 'var(--oc-sidebar-muted)',
            }}
            className="px-1.5 py-0.2 rounded text-[10px] font-mono tabular-nums"
          >
            {badge}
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
      className="w-[200px] shrink-0 flex flex-col justify-between select-none"
    >
      {/* Top Navigation Sections */}
      <div className="p-2.5 space-y-5">
        <div>
          <div
            style={{ color: 'var(--oc-sidebar-subtle)' }}
            className="px-3 mb-1.5 text-[11px] font-medium"
          >
            Studios
          </div>
          <div className="space-y-0.5">
            {studioPlaces.map((item) => renderNavButton(item.id, item.label, item.badge))}
          </div>
        </div>

        <div>
          <div
            style={{ color: 'var(--oc-sidebar-subtle)' }}
            className="px-3 mb-1.5 text-[11px] font-medium"
          >
            Media & Tools
          </div>
          <div className="space-y-0.5">
            {utilityItems.map((item) => renderNavButton(item.id, item.label, item.badge))}
          </div>
        </div>

        <div>
          <div
            style={{ color: 'var(--oc-sidebar-subtle)' }}
            className="px-3 mb-1.5 text-[11px] font-medium"
          >
            System
          </div>
          <div className="space-y-0.5">{renderNavButton('settings', 'Preferences')}</div>
        </div>
      </div>

      {/* Bottom Palette & Build Footer */}
      <div
        style={{ borderTop: '1px solid var(--oc-sidebar-border)' }}
        className="p-2.5 space-y-2"
      >
        <button
          type="button"
          onClick={() => onTabChange('settings')}
          style={{
            backgroundColor: 'var(--oc-sidebar-hover)',
            border: '1px solid var(--oc-sidebar-border)',
          }}
          className="w-full px-2.5 py-2 rounded-md flex items-center justify-between text-left transition-opacity hover:opacity-90"
          title="Customize Background, Navbar, Sidebar, and Accent colors"
        >
          <span
            style={{ color: 'var(--oc-sidebar-muted)' }}
            className="text-[11.5px] font-medium"
          >
            Appearance
          </span>
          <span className="flex items-center gap-1">
            {[theme.bgColor, theme.navbarColor, theme.sidebarColor, theme.accentColor].map(
              (hex, idx) => (
                <span
                  key={idx}
                  style={{
                    backgroundColor: hex,
                    border: '1px solid var(--oc-sidebar-border)',
                  }}
                  className="w-2.5 h-2.5 rounded-full"
                />
              )
            )}
          </span>
        </button>

        <div
          style={{ color: 'var(--oc-sidebar-subtle)' }}
          className="px-1.5 flex items-center justify-between text-[10px] font-mono"
        >
          <span>Local Studio</span>
          <span>{systemStatus ? `v${systemStatus.version}` : 'v3.0.0'}</span>
        </div>
      </div>
    </aside>
  );
};
