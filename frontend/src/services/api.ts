import type {
  AspectRatio,
  AudioSeparateTask,
  DownloadTask,
  ExportRequestPayload,
  ExportTask,
  MediaAsset,
  MediaMetadata,
  ProjectState,
  ProjectSummary,
  SilenceDetectResponse,
  StartDownloadPayload,
  SubtitleCue,
  SubtitleFileExportResponse,
  SubtitleStyle,
  SystemStatus,
  TranscribeRequestPayload,
  TranscribeTask,
  WaveformPeaksResponse,
} from '../types';

const API_PORT = import.meta.env.VITE_OMNICUT_API_PORT || '18765';
export const API_BASE_URL = `http://127.0.0.1:${API_PORT}`;
export const WS_BASE_URL = `ws://127.0.0.1:${API_PORT}/ws`;

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });

  if (!response.ok) {
    let detail = `Request failed (${response.status})`;
    try {
      const payload = await response.json();
      if (payload?.detail) {
        detail = typeof payload.detail === 'string' ? payload.detail : JSON.stringify(payload.detail);
      }
    } catch {
      // ignore JSON parse failure
    }
    throw new Error(detail);
  }

  return response.json() as Promise<T>;
}

export function resolveBackendMediaUrl(urlOrPath: string | null): string | null {
  if (!urlOrPath) return null;
  if (urlOrPath.startsWith('http://') || urlOrPath.startsWith('https://')) {
    return urlOrPath;
  }
  if (urlOrPath.startsWith('/')) {
    return `${API_BASE_URL}${urlOrPath}`;
  }
  return urlOrPath;
}

export const api = {
  getHealth: () => requestJson<SystemStatus>('/api/health'),

  analyzeUrl: (url: string) =>
    requestJson<MediaMetadata>('/api/downloader/analyze', {
      method: 'POST',
      body: JSON.stringify({ url }),
    }),

  startDownload: (payload: StartDownloadPayload) =>
    requestJson<DownloadTask>('/api/downloader/start', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listDownloadTasks: () => requestJson<DownloadTask[]>('/api/downloader/tasks'),

  cancelDownload: (taskId: string) =>
    requestJson<DownloadTask>(`/api/downloader/cancel/${taskId}`, {
      method: 'POST',
    }),

  deleteDownloadTask: (taskId: string) =>
    requestJson<{ removed: boolean; task_id: string }>(`/api/downloader/tasks/${taskId}`, {
      method: 'DELETE',
    }),

  listMediaBin: () => requestJson<MediaAsset[]>('/api/media'),

  importLocalPaths: (filePaths: string[], copyToWorkspace = false) =>
    requestJson<MediaAsset[]>('/api/media/import-paths', {
      method: 'POST',
      body: JSON.stringify({
        file_paths: filePaths,
        copy_to_workspace: copyToWorkspace,
      }),
    }),

  uploadMediaFile: async (file: File): Promise<MediaAsset> => {
    const formData = new FormData();
    formData.append('file', file);
    const response = await fetch(`${API_BASE_URL}/api/media/upload`, {
      method: 'POST',
      body: formData,
    });
    if (!response.ok) {
      throw new Error(`Upload failed (${response.status})`);
    }
    return response.json() as Promise<MediaAsset>;
  },

  deleteMediaAsset: (assetId: string) =>
    requestJson<{ removed: boolean; asset_id: string }>(`/api/media/${assetId}`, {
      method: 'DELETE',
    }),

  getWaveformPeaks: (assetId: string, bins = 240) =>
    requestJson<WaveformPeaksResponse>(`/api/media/peaks/${assetId}?bins=${bins}`),

  // Phase 3: Microphone Voiceover, Demucs Separation & Whisper Subtitles
  uploadVoiceoverBlob: async (blob: Blob, ext = '.webm'): Promise<MediaAsset> => {
    const formData = new FormData();
    formData.append('file', blob, `voiceover${ext}`);
    const response = await fetch(`${API_BASE_URL}/api/audio/voiceover`, {
      method: 'POST',
      body: formData,
    });
    if (!response.ok) {
      let detail = `Voiceover save failed (${response.status})`;
      try {
        const payload = await response.json();
        if (payload?.detail) detail = String(payload.detail);
      } catch {
        // ignore
      }
      throw new Error(detail);
    }
    return response.json() as Promise<MediaAsset>;
  },

  startAudioSeparation: (assetId: string, modelName = 'htdemucs') =>
    requestJson<AudioSeparateTask>('/api/audio/separate', {
      method: 'POST',
      body: JSON.stringify({ asset_id: assetId, model_name: modelName }),
    }),

  listAudioSeparations: () => requestJson<AudioSeparateTask[]>('/api/audio/separations'),

  startTranscription: (payload: TranscribeRequestPayload) =>
    requestJson<TranscribeTask>('/api/subtitles/transcribe', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listSubtitleTasks: () => requestJson<TranscribeTask[]>('/api/subtitles/tasks'),

  exportSubtitleFile: (payload: {
    project_name: string;
    format: 'srt' | 'ass';
    aspect_ratio: AspectRatio;
    subtitles: SubtitleCue[];
    subtitle_style: SubtitleStyle;
  }) =>
    requestJson<SubtitleFileExportResponse>('/api/subtitles/export-file', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Phase 4: Silence Auto-Cut & Frame Snapshot
  detectSpeechSpans: (payload: {
    asset_id: string;
    source_start: number;
    source_end: number;
    noise_db?: number;
    min_silence_sec?: number;
    padding_sec?: number;
  }) =>
    requestJson<SilenceDetectResponse>('/api/editor/detect-speech', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  captureSnapshot: (assetId: string, sourceTimeSec: number) =>
    requestJson<MediaAsset>('/api/editor/snapshot', {
      method: 'POST',
      body: JSON.stringify({
        asset_id: assetId,
        source_time_sec: sourceTimeSec,
      }),
    }),

  // Project Workspace Persistence
  listProjects: () => requestJson<ProjectSummary[]>('/api/projects'),

  saveProject: (project: ProjectState) =>
    requestJson<ProjectState>('/api/projects/save', {
      method: 'POST',
      body: JSON.stringify(project),
    }),

  loadProject: (projectId: string) =>
    requestJson<ProjectState>(`/api/projects/${projectId}`),

  deleteProject: (projectId: string) =>
    requestJson<{ removed: boolean; project_id: string }>(`/api/projects/${projectId}`, {
      method: 'DELETE',
    }),

  // Multi-Track FFmpeg Export
  startExport: (payload: ExportRequestPayload) =>
    requestJson<ExportTask>('/api/editor/export', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listExports: () => requestJson<ExportTask[]>('/api/editor/exports'),

  cancelExport: (taskId: string) =>
    requestJson<ExportTask>(`/api/editor/cancel/${taskId}`, {
      method: 'POST',
    }),

  revealPath: async (targetPath: string): Promise<void> => {
    if (window.omnicutDesktop?.isElectron) {
      const ok = await window.omnicutDesktop.revealInExplorer(targetPath);
      if (ok) return;
    }
    await requestJson('/api/system/reveal', {
      method: 'POST',
      body: JSON.stringify({ path: targetPath }),
    });
  },
};
