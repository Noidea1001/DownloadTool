import React, { useCallback, useEffect, useState } from 'react';
import { DownloaderView } from './components/DownloaderView';
import { EditorStudio } from './components/EditorStudio';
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
  TranscribeTask,
  WorkspaceTab,
} from './types';

export const App: React.FC = () => {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('downloader');
  const [systemStatus, setSystemStatus] = useState<SystemStatus | null>(null);
  const [tasks, setTasks] = useState<DownloadTask[]>([]);
  const [exportTasks, setExportTasks] = useState<ExportTask[]>([]);
  const [transcribeTasks, setTranscribeTasks] = useState<TranscribeTask[]>([]);
  const [audioSepTasks, setAudioSepTasks] = useState<AudioSeparateTask[]>([]);
  const [mediaAssets, setMediaAssets] = useState<MediaAsset[]>([]);
  const [selectedAssetId, setSelectedAssetId] = useState<string | null>(null);
  const [outputDir, setOutputDir] = useState<string>('');

  const { theme, updateColor, applyPreset, resetTheme } = useThemeSettings();

  const refreshInitialState = useCallback(async () => {
    try {
      const [health, existingTasks, existingMedia, existingExports, existingSeps, existingTrans] =
        await Promise.all([
          api.getHealth(),
          api.listDownloadTasks(),
          api.listMediaBin(),
          api.listExports(),
          api.listAudioSeparations(),
          api.listSubtitleTasks(),
        ]);
      setSystemStatus(health);
      setTasks(existingTasks);
      setMediaAssets(existingMedia);
      setExportTasks(existingExports);
      setAudioSepTasks(existingSeps);
      setTranscribeTasks(existingTrans);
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
  }, []);

  const { wsConnected } = useBackendSocket({
    onSnapshot: (snapshotTasks, snapshotExports) => {
      setTasks(snapshotTasks);
      setExportTasks(snapshotExports);
    },
    onTaskUpdate: upsertTask,
    onExportUpdate: upsertExportTask,
    onTranscribeUpdate: upsertTranscribeTask,
    onAudioSepUpdate: upsertAudioSepTask,
    onMediaAssetAdded: upsertMediaAsset,
    onMediaAssetRemoved: removeMediaAsset,
    onConnected: refreshInitialState,
  });

  const activeDownloadsCount = tasks.filter(
    (t) => t.status === 'queued' || t.status === 'downloading' || t.status === 'processing'
  ).length;

  const handleOpenInEditor = (assetId?: string | null) => {
    if (assetId) {
      setSelectedAssetId(assetId);
    }
    setActiveTab('editor');
  };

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
        systemStatus={systemStatus}
        wsConnected={wsConnected}
      />

      <div className="flex-1 flex min-h-0 overflow-hidden">
        <Sidebar
          activeTab={activeTab}
          onTabChange={setActiveTab}
          activeDownloadsCount={activeDownloadsCount}
          mediaBinCount={mediaAssets.length}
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
    </div>
  );
};

export default App;
