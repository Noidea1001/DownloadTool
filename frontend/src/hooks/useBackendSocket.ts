import { useCallback, useEffect, useRef, useState } from 'react';
import { WS_BASE_URL } from '../services/api';
import type {
  AudioSeparateTask,
  DownloadTask,
  ExportTask,
  MediaAsset,
  ToolkitTask,
  TranscribeTask,
} from '../types';

interface UseBackendSocketOptions {
  onTaskUpdate: (task: DownloadTask) => void;
  onExportUpdate: (task: ExportTask) => void;
  onTranscribeUpdate?: (task: TranscribeTask) => void;
  onAudioSepUpdate?: (task: AudioSeparateTask) => void;
  onToolkitUpdate?: (task: ToolkitTask) => void;
  onSnapshot: (
    tasks: DownloadTask[],
    exportsList: ExportTask[],
    toolkitTasks: ToolkitTask[]
  ) => void;
  onMediaAssetAdded: (asset: MediaAsset) => void;
  onMediaAssetRemoved: (assetId: string) => void;
  onConnected?: () => void;
}

export function useBackendSocket({
  onTaskUpdate,
  onExportUpdate,
  onTranscribeUpdate,
  onAudioSepUpdate,
  onToolkitUpdate,
  onSnapshot,
  onMediaAssetAdded,
  onMediaAssetRemoved,
  onConnected,
}: UseBackendSocketOptions) {
  const [wsConnected, setWsConnected] = useState(false);
  const callbacksRef = useRef({
    onTaskUpdate,
    onExportUpdate,
    onTranscribeUpdate,
    onAudioSepUpdate,
    onToolkitUpdate,
    onSnapshot,
    onMediaAssetAdded,
    onMediaAssetRemoved,
    onConnected,
  });

  useEffect(() => {
    callbacksRef.current = {
      onTaskUpdate,
      onExportUpdate,
      onTranscribeUpdate,
      onAudioSepUpdate,
      onToolkitUpdate,
      onSnapshot,
      onMediaAssetAdded,
      onMediaAssetRemoved,
      onConnected,
    };
  });

  const connect = useCallback(() => {
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let pingInterval: number | null = null;
    let disposed = false;

    const openSocket = () => {
      if (disposed) return;
      try {
        ws = new WebSocket(WS_BASE_URL);
      } catch {
        reconnectTimer = window.setTimeout(openSocket, 2000);
        return;
      }

      ws.onopen = () => {
        if (disposed) return;
        setWsConnected(true);
        callbacksRef.current.onConnected?.();
        pingInterval = window.setInterval(() => {
          if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ping' }));
          }
        }, 15000);
      };

      ws.onmessage = (event) => {
        try {
          const payload = JSON.parse(event.data);
          if (payload.type === 'snapshot') {
            callbacksRef.current.onSnapshot(
              Array.isArray(payload.tasks) ? (payload.tasks as DownloadTask[]) : [],
              Array.isArray(payload.exports) ? (payload.exports as ExportTask[]) : [],
              Array.isArray(payload.toolkit_tasks) ? (payload.toolkit_tasks as ToolkitTask[]) : []
            );
          } else if (payload.type === 'download_task' && payload.task) {
            callbacksRef.current.onTaskUpdate(payload.task as DownloadTask);
          } else if (payload.type === 'export_task' && payload.task) {
            callbacksRef.current.onExportUpdate(payload.task as ExportTask);
          } else if (payload.type === 'transcribe_task' && payload.task) {
            callbacksRef.current.onTranscribeUpdate?.(payload.task as TranscribeTask);
          } else if (payload.type === 'audio_sep_task' && payload.task) {
            callbacksRef.current.onAudioSepUpdate?.(payload.task as AudioSeparateTask);
          } else if (payload.type === 'toolkit_task' && payload.task) {
            callbacksRef.current.onToolkitUpdate?.(payload.task as ToolkitTask);
          } else if (payload.type === 'media_bin_updated' && payload.asset) {
            callbacksRef.current.onMediaAssetAdded(payload.asset as MediaAsset);
          } else if (payload.type === 'media_bin_removed' && payload.asset_id) {
            callbacksRef.current.onMediaAssetRemoved(String(payload.asset_id));
          }
        } catch {
          // ignore malformed messages
        }
      };

      ws.onclose = () => {
        setWsConnected(false);
        if (pingInterval) {
          clearInterval(pingInterval);
          pingInterval = null;
        }
        if (!disposed) {
          reconnectTimer = window.setTimeout(openSocket, 1800);
        }
      };

      ws.onerror = () => {
        ws?.close();
      };
    };

    openSocket();

    return () => {
      disposed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (pingInterval) clearInterval(pingInterval);
      ws?.close();
    };
  }, []);

  useEffect(() => {
    const cleanup = connect();
    return cleanup;
  }, [connect]);

  return { wsConnected };
}
