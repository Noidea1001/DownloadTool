import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CaptureStudioView } from './components/CaptureStudioView';
import { CommandPalette } from './components/CommandPalette';
import { DJStudioView } from './components/DJStudioView';
import { DownloaderView } from './components/DownloaderView';
import { EditorStudio } from './components/EditorStudio';
import { MediaToolboxView } from './components/MediaToolboxView';
import { SettingsView } from './components/SettingsView';
import { Sidebar } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { useBackendSocket } from './hooks/useBackendSocket';
import { useThemeSettings } from './hooks/useThemeSettings';
import { api } from './services/api';
import type {
  AudioSeparateTask,
  DownloadTask,
  ExportTask,
  MediaAsset,
  SystemStatus,
  ToolkitTask,
  TranscribeTask,
  WorkspaceTab,
} from './types';

export const App: React.FC = () => {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('editor');
  const [commandPaletteOpen, setCommandPaletteOpen] = useState<boolean>(false);
  const [systemStatus, setSystemStatus] = useState<SystemStatus | null>(null);
  const [tasks, setTasks] = useState<DownloadTask[]>([]);
  const [exportTasks, setExportTasks] = useState<ExportTask[]>([]);
  const [toolkitTasks, setToolkitTasks] = useState<ToolkitTask[]>([]);
  const [transcribeTasks, setTranscribeTasks] = useState<TranscribeTask[]>([]);
  const [audioSepTasks, setAudioSepTasks] = useState<AudioSeparateTask[]>([]);
  const [mediaAssets, setMediaAssets] = useState<MediaAsset[]>([]);
  const [selectedAssetId, setSelectedAssetId] = useState<string | null>(null);
  const [outputDir, setOutputDir] = useState<string>('');

  // Shared DJ Place Deck A / Deck B Slots
  const [deckAAssetId, setDeckAAssetId] = useState<string | null>(null);
  const [deckBAssetId, setDeckBAssetId] = useState<string | null>(null);
  const nextDjSlotRef = useRef<'A' | 'B'>('A');

  const { theme, updateColor, applyPreset, resetTheme } = useThemeSettings();

  // Global Ctrl+K / Cmd+K Studio Command Palette Shortcut
  useEffect(() => {
    const handleGlobalKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandPaletteOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', handleGlobalKey);
    return () => window.removeEventListener('keydown', handleGlobalKey);
  }, []);

  const refreshInitialState = useCallback(async () => {
    try {
      const [
        health,
        existingTasks,
        existingMedia,
        existingExports,
        existingSeps,
        existingTrans,
        existingToolkit,
      ] = await Promise.all([
        api.getHealth(),
        api.listDownloadTasks(),
        api.listMediaBin(),
        api.listExports(),
        api.listAudioSeparations(),
        api.listSubtitleTasks(),
        api.listToolkitTasks(),
      ]);
      setSystemStatus(health);
      setTasks(existingTasks);
      setMediaAssets(existingMedia);
      setExportTasks(existingExports);
      setAudioSepTasks(existingSeps);
      setTranscribeTasks(existingTrans);
      setToolkitTasks(existingToolkit);
      setOutputDir((curr) => curr || health.downloads_dir || '');
    } catch {
      // Backend may still be booting; WebSocket reconnect callback triggers refresh
    }
  }, []);

  useEffect(() => {
    refreshInitialState();
  }, [refreshInitialState]);

  const upsertTask = useCallback((incoming: DownloadTask) => {
    setTasks((prev) => {
      const idx = prev.findIndex((t) => t.task_id === incoming.task_id);
      if (idx === -1) return [incoming, ...prev];
      const next = [...prev];
      next[idx] = incoming;
      return next;
    });
  }, []);

  const upsertExportTask = useCallback((incoming: ExportTask) => {
    setExportTasks((prev) => {
      const idx = prev.findIndex((t) => t.task_id === incoming.task_id);
      if (idx === -1) return [incoming, ...prev];
      const next = [...prev];
      next[idx] = incoming;
      return next;
    });
  }, []);

  const upsertToolkitTask = useCallback((incoming: ToolkitTask) => {
    setToolkitTasks((prev) => {
      const idx = prev.findIndex((t) => t.task_id === incoming.task_id);
      if (idx === -1) return [incoming, ...prev];
      const next = [...prev];
      next[idx] = incoming;
      return next;
    });
  }, []);

  const removeToolkitTask = useCallback((taskId: string) => {
    setToolkitTasks((prev) => prev.filter((t) => t.task_id !== taskId));
  }, []);

  const upsertTranscribeTask = useCallback((incoming: TranscribeTask) => {
    setTranscribeTasks((prev) => {
      const idx = prev.findIndex((t) => t.task_id === incoming.task_id);
      if (idx === -1) return [incoming, ...prev];
      const next = [...prev];
      next[idx] = incoming;
      return next;
    });
  }, []);

  const upsertAudioSepTask = useCallback((incoming: AudioSeparateTask) => {
    setAudioSepTasks((prev) => {
      const idx = prev.findIndex((t) => t.task_id === incoming.task_id);
      if (idx === -1) return [incoming, ...prev];
      const next = [...prev];
      next[idx] = incoming;
      return next;
    });
  }, []);

  const removeTask = useCallback((taskId: string) => {
    setTasks((prev) => prev.filter((t) => t.task_id !== taskId));
  }, []);

  const upsertMediaAsset = useCallback((asset: MediaAsset) => {
    setMediaAssets((prev) => {
      const filtered = prev.filter((a) => a.id !== asset.id);
      return [asset, ...filtered];
    });
  }, []);

  const removeMediaAsset = useCallback((assetId: string) => {
    setMediaAssets((prev) => prev.filter((a) => a.id !== assetId));
    setSelectedAssetId((curr) => (curr === assetId ? null : curr));
    setDeckAAssetId((curr) => (curr === assetId ? null : curr));
    setDeckBAssetId((curr) => (curr === assetId ? null : curr));
  }, []);

  const { wsConnected } = useBackendSocket({
    onSnapshot: (snapshotTasks, snapshotExports, snapshotToolkit) => {
      setTasks(snapshotTasks);
      setExportTasks(snapshotExports);
      setToolkitTasks(snapshotToolkit);
    },
    onTaskUpdate: upsertTask,
    onExportUpdate: upsertExportTask,
    onToolkitUpdate: upsertToolkitTask,
    onTranscribeUpdate: upsertTranscribeTask,
    onAudioSepUpdate: upsertAudioSepTask,
    onMediaAssetAdded: upsertMediaAsset,
    onMediaAssetRemoved: removeMediaAsset,
    onConnected: refreshInitialState,
  });

  const activeDownloadsCount = tasks.filter(
    (t) => t.status === 'queued' || t.status === 'downloading' || t.status === 'processing'
  ).length;

  const activeToolkitCount = toolkitTasks.filter(
    (t) => t.status === 'queued' || t.status === 'processing'
  ).length;

  const djLoadedCount = (deckAAssetId ? 1 : 0) + (deckBAssetId ? 1 : 0);

  const handleOpenInEditor = (assetId?: string | null) => {
    if (assetId) {
      setSelectedAssetId(assetId);
    }
    setActiveTab('editor');
  };

  const handleSendToDjDeck = useCallback(
    (assetId: string) => {
      if (!deckAAssetId) {
        setDeckAAssetId(assetId);
        nextDjSlotRef.current = 'B';
      } else if (!deckBAssetId) {
        setDeckBAssetId(assetId);
        nextDjSlotRef.current = 'A';
      } else if (nextDjSlotRef.current === 'A') {
        setDeckAAssetId(assetId);
        nextDjSlotRef.current = 'B';
      } else {
        setDeckBAssetId(assetId);
        nextDjSlotRef.current = 'A';
      }
      setActiveTab('dj');
    },
    [deckAAssetId, deckBAssetId]
  );

  return (
    <div
      style={{
        backgroundColor: 'var(--oc-bg)',
        color: 'var(--oc-text)',
      }}
      className="h-screen w-screen flex flex-col overflow-hidden"
    >
      <TopBar
        activeTab={activeTab}
        onTabChange={setActiveTab}
        onOpenCommandPalette={() => setCommandPaletteOpen(true)}
        systemStatus={systemStatus}
        wsConnected={wsConnected}
      />

      <div className="flex-1 flex min-h-0 overflow-hidden">
        <Sidebar
          activeTab={activeTab}
          onTabChange={setActiveTab}
          activeDownloadsCount={activeDownloadsCount}
          activeToolkitCount={activeToolkitCount}
          mediaBinCount={mediaAssets.length}
          djLoadedCount={djLoadedCount}
          systemStatus={systemStatus}
          theme={theme}
        />

        <main className="flex-1 min-w-0 overflow-hidden">
          {activeTab === 'downloader' && (
            <DownloaderView
              tasks={tasks}
              systemStatus={systemStatus}
              outputDir={outputDir}
              onChangeOutputDir={setOutputDir}
              onTaskCreated={upsertTask}
              onTaskRemoved={removeTask}
              onOpenInEditor={handleOpenInEditor}
            />
          )}

          {activeTab === 'editor' && (
            <EditorStudio
              mediaAssets={mediaAssets}
              selectedBinAssetId={selectedAssetId}
              onSelectBinAsset={setSelectedAssetId}
              onAssetsImported={(assets) => assets.forEach(upsertMediaAsset)}
              onAssetDeleted={removeMediaAsset}
              systemStatus={systemStatus}
              exportTasks={exportTasks}
              onExportTaskUpsert={upsertExportTask}
              transcribeTasks={transcribeTasks}
              onTranscribeTaskUpsert={upsertTranscribeTask}
              audioSepTasks={audioSepTasks}
              onAudioSepTaskUpsert={upsertAudioSepTask}
              onSendToDjDeck={handleSendToDjDeck}
              onOpenDjPlace={() => setActiveTab('dj')}
            />
          )}

          {activeTab === 'dj' && (
            <DJStudioView
              mediaAssets={mediaAssets}
              deckAAssetId={deckAAssetId}
              deckBAssetId={deckBAssetId}
              audioSepTasks={audioSepTasks}
              onAudioSepTaskUpsert={upsertAudioSepTask}
              onChangeDeckA={setDeckAAssetId}
              onChangeDeckB={setDeckBAssetId}
              onAssetsImported={(assets) => assets.forEach(upsertMediaAsset)}
              onSendAssetToEditor={(assetId) => handleOpenInEditor(assetId)}
            />
          )}

          {activeTab === 'capture' && (
            <CaptureStudioView
              mediaAssets={mediaAssets}
              onAssetsImported={(assets) => assets.forEach(upsertMediaAsset)}
              onOpenInEditor={(assetId) => handleOpenInEditor(assetId)}
              onSendToDj={handleSendToDjDeck}
            />
          )}

          {activeTab === 'toolbox' && (
            <MediaToolboxView
              mediaAssets={mediaAssets}
              toolkitTasks={toolkitTasks}
              outputDir={outputDir}
              onTaskUpsert={upsertToolkitTask}
              onTaskRemoved={removeToolkitTask}
              onAssetsImported={(assets) => assets.forEach(upsertMediaAsset)}
              onOpenInEditor={handleOpenInEditor}
            />
          )}

          {activeTab === 'settings' && (
            <SettingsView
              theme={theme}
              onUpdateColor={updateColor}
              onApplyPreset={applyPreset}
              onResetTheme={resetTheme}
              systemStatus={systemStatus}
              defaultOutputDir={outputDir}
              onChangeDefaultOutputDir={setOutputDir}
            />
          )}
        </main>
      </div>

      <CommandPalette
        isOpen={commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
        onSelectTab={setActiveTab}
        onApplyThemePreset={applyPreset}
        onResetTheme={resetTheme}
      />
    </div>
  );
};

export default App;
