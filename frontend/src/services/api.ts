import type {
  AspectRatio,
  AudioSeparateTask,
  BeatDetectResponse,
  DJAutoMixPayload,
  DJAutoMixResponse,
  DJRemixPayload,
  DJRemixResponse,
  DJVisualizerPayload,
  DJVisualizerResponse,
  DownloadTask,
  ExportRequestPayload,
  ExportTask,
  MediaAsset,
  MediaMetadata,
  ProjectState,
  ProjectSummary,
  SceneDetectResponse,
  SearchMediaResponse,
  SfxPresetId,
  SilenceDetectResponse,
  StartDownloadPayload,
  SubtitleCue,
  SubtitleFileExportResponse,
  SubtitleStyle,
  SystemStatus,
  ToolkitJobPayload,
  ToolkitTask,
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

  searchMedia: (query: string, maxResults = 8) =>
    requestJson<SearchMediaResponse>('/api/downloader/search', {
      method: 'POST',
      body: JSON.stringify({ query, max_results: maxResults }),
    }),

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

  // Microphone Voiceover, Demucs Separation & Whisper Subtitles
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

  generateStudioSfx: (preset: SfxPresetId, durationSec = 2.0) =>
    requestJson<MediaAsset>('/api/audio/generate-sfx', {
      method: 'POST',
      body: JSON.stringify({ preset, duration_sec: durationSec }),
    }),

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

  // Silence Auto-Cut, Scene Cut Detection & Frame Snapshot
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

  detectSceneCuts: (payload: {
    asset_id: string;
    source_start: number;
    source_end: number;
    threshold?: number;
    min_scene_sec?: number;
  }) =>
    requestJson<SceneDetectResponse>('/api/editor/detect-scenes', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  detectAudioBeats: (payload: {
    asset_id: string;
    every_n_beats?: 1 | 2 | 4;
    max_markers?: number;
  }) =>
    requestJson<BeatDetectResponse>('/api/editor/detect-beats', {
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

  // 8-in-1 Local Media Toolkit
  startToolkitJob: (payload: ToolkitJobPayload) =>
    requestJson<ToolkitTask>('/api/toolkit/start', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listToolkitTasks: () => requestJson<ToolkitTask[]>('/api/toolkit/tasks'),

  cancelToolkitTask: (taskId: string) =>
    requestJson<ToolkitTask>(`/api/toolkit/cancel/${taskId}`, {
      method: 'POST',
    }),

  deleteToolkitTask: (taskId: string) =>
    requestJson<{ removed: boolean; task_id: string }>(`/api/toolkit/tasks/${taskId}`, {
      method: 'DELETE',
    }),

  // DJ Place: Offline FFmpeg Automix & Live Mix Recording
  renderDjAutomix: (payload: DJAutoMixPayload) =>
    requestJson<DJAutoMixResponse>('/api/dj/automix', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  renderDjRemix: (payload: DJRemixPayload) =>
    requestJson<DJRemixResponse>('/api/dj/remix', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  renderDjVisualizer: (payload: DJVisualizerPayload) =>
    requestJson<DJVisualizerResponse>('/api/dj/visualizer', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  uploadCaptureBlob: async (blob: Blob, prefix = 'ScreenCapture', ext = '.webm'): Promise<MediaAsset> => {
    const formData = new FormData();
    formData.append('file', blob, `capture${ext}`);
    const response = await fetch(
      `${API_BASE_URL}/api/capture/save?prefix=${encodeURIComponent(prefix)}`,
      {
        method: 'POST',
        body: formData,
      }
    );
    if (!response.ok) {
      let detail = `Capture save failed (${response.status})`;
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

  uploadDjRecordingBlob: async (blob: Blob, ext = '.webm'): Promise<MediaAsset> => {
    const formData = new FormData();
    formData.append('file', blob, `dj_live_mix${ext}`);
    const response = await fetch(`${API_BASE_URL}/api/dj/recording`, {
      method: 'POST',
      body: formData,
    });
    if (!response.ok) {
      let detail = `DJ recording save failed (${response.status})`;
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
