import React, { useState } from 'react';
import { api } from '../services/api';
import type {
  AspectRatio,
  MediaAsset,
  SubtitleCue,
  SubtitlePosition,
  SubtitlePresetId,
  SubtitleStyle,
  SubtitleWord,
  TimelineClip,
  TranscribeTask,
  WhisperModelSize,
} from '../types';
import { formatTimecode } from '../utils/formatters';

interface SubtitlesPanelProps {
  projectName: string;
  aspectRatio: AspectRatio;
  mediaAssets: MediaAsset[];
  clips: TimelineClip[];
  subtitles: SubtitleCue[];
  style: SubtitleStyle;
  burnSubtitles: boolean;
  playhead: number;
  activeTask: TranscribeTask | null;
  onTranscribeStarted: (task: TranscribeTask) => void;
  onChangeSubtitles: (cues: SubtitleCue[]) => void;
  onChangeStyle: (patch: Partial<SubtitleStyle>) => void;
  onChangeBurnSubtitles: (burn: boolean) => void;
  onSeek: (sec: number) => void;
}

export const DEFAULT_SUBTITLE_STYLE: SubtitleStyle = {
  preset: 'capcut_pop',
  font_family: 'Arial',
  font_size: 54,
  primary_color: '#ffffff',
  highlight_color: '#38bdf8',
  outline_color: '#000000',
  outline_width: 3.0,
  shadow_depth: 1.5,
  position: 'bottom',
  word_highlight: true,
  uppercase: false,
};

const STYLE_PRESETS: Array<{
  id: SubtitlePresetId;
  label: string;
  style: SubtitleStyle;
}> = [
  {
    id: 'capcut_pop',
    label: 'CapCut Pop',
    style: {
      preset: 'capcut_pop',
      font_family: 'Arial',
      font_size: 56,
      primary_color: '#ffffff',
      highlight_color: '#38bdf8',
      outline_color: '#000000',
      outline_width: 3.5,
      shadow_depth: 1.5,
      position: 'bottom',
      word_highlight: true,
      uppercase: false,
    },
  },
  {
    id: 'amber_bold',
    label: 'Viral Bold',
    style: {
      preset: 'amber_bold',
      font_family: 'Arial Black',
      font_size: 60,
      primary_color: '#ffffff',
      highlight_color: '#f59e0b',
      outline_color: '#000000',
      outline_width: 4.0,
      shadow_depth: 2.0,
      position: 'middle',
      word_highlight: true,
      uppercase: true,
    },
  },
  {
    id: 'clean_cinema',
    label: 'Clean Cinema',
    style: {
      preset: 'clean_cinema',
      font_family: 'Segoe UI',
      font_size: 46,
      primary_color: '#f8fafc',
      highlight_color: '#fde047',
      outline_color: '#090a0f',
      outline_width: 2.2,
      shadow_depth: 1.2,
      position: 'bottom',
      word_highlight: false,
      uppercase: false,
    },
  },
  {
    id: 'minimal_mono',
    label: 'Tech Mono',
    style: {
      preset: 'minimal_mono',
      font_family: 'Consolas',
      font_size: 44,
      primary_color: '#e2e8f0',
      highlight_color: '#34d399',
      outline_color: '#000000',
      outline_width: 2.5,
      shadow_depth: 1.0,
      position: 'bottom',
      word_highlight: true,
      uppercase: false,
    },
  },
];

function rebuildProportionalWords(text: string, start: number, end: number): SubtitleWord[] {
  const tokens = text
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0) return [];
  const span = Math.max(0.1, end - start);
  const step = span / tokens.length;
  return tokens.map((tok, i) => ({
    word: tok,
    start: Number((start + i * step).toFixed(3)),
    end: Number((start + (i + 1) * step).toFixed(3)),
  }));
}

export const SubtitlesPanel: React.FC<SubtitlesPanelProps> = ({
  projectName,
  aspectRatio,
  mediaAssets,
  clips,
  subtitles,
  style,
  burnSubtitles,
  playhead,
  activeTask,
  onTranscribeStarted,
  onChangeSubtitles,
  onChangeStyle,
  onChangeBurnSubtitles,
  onSeek,
}) => {
  const [sourceMode, setSourceMode] = useState<string>('__timeline__');
  const [modelSize, setModelSize] = useState<WhisperModelSize>('base');
  const [maxWords, setMaxWords] = useState<number>(5);
  const [language, setLanguage] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const [errText, setErrText] = useState<string | null>(null);
  const [exportedPath, setExportedPath] = useState<string | null>(null);

  const handleExportSubFile = async (format: 'srt' | 'ass') => {
    if (subtitles.length === 0) return;
    setErrText(null);
    try {
      const res = await api.exportSubtitleFile({
        project_name: projectName,
        format,
        aspect_ratio: aspectRatio,
        subtitles,
        subtitle_style: style,
      });
      setExportedPath(res.output_path);
    } catch (err) {
      setErrText(err instanceof Error ? err.message : 'Subtitle export failed');
    }
  };

  const audibleAssets = mediaAssets.filter(
    (a) => a.has_audio && (a.media_type === 'video' || a.media_type === 'audio')
  );

  const isRunning = activeTask?.status === 'queued' || activeTask?.status === 'processing';

  const handleGenerate = async () => {
    setSubmitting(true);
    setErrText(null);
    try {
      const useTimeline = sourceMode === '__timeline__';
      if (useTimeline && clips.length === 0) {
        throw new Error('Add clips to the timeline first, or choose a Media Bin asset.');
      }
      const task = await api.startTranscription({
        asset_id: useTimeline ? null : sourceMode,
        clips: useTimeline ? clips : null,
        model_size: modelSize,
        language: language || null,
        max_words_per_cue: maxWords,
      });
      onTranscribeStarted(task);
    } catch (err) {
      setErrText(err instanceof Error ? err.message : 'Failed to start transcription');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAddManualCue = () => {
    const start = Number(playhead.toFixed(2));
    const end = Number((playhead + 2.5).toFixed(2));
    const text = 'New caption text';
    const nextCue: SubtitleCue = {
      id: `sub_${Math.random().toString(36).slice(2, 9)}`,
      start,
      end,
      text,
      words: rebuildProportionalWords(text, start, end),
    };
    const sorted = [...subtitles, nextCue].sort((a, b) => a.start - b.start);
    onChangeSubtitles(sorted);
  };

  const handleUpdateCue = (id: string, patch: Partial<SubtitleCue>) => {
    onChangeSubtitles(
      subtitles.map((c) => {
        if (c.id !== id) return c;
        const nextStart = patch.start !== undefined ? patch.start : c.start;
        const nextEnd = patch.end !== undefined ? Math.max(nextStart + 0.1, patch.end) : c.end;
        const nextText = patch.text !== undefined ? patch.text : c.text;
        const words =
          patch.text !== undefined || patch.start !== undefined || patch.end !== undefined
            ? rebuildProportionalWords(nextText, nextStart, nextEnd)
            : c.words;
        return {
          ...c,
          ...patch,
          start: nextStart,
          end: nextEnd,
          text: nextText,
          words,
        };
      })
    );
  };

  const handleDeleteCue = (id: string) => {
    onChangeSubtitles(subtitles.filter((c) => c.id !== id));
  };

  return (
    <div className="space-y-4 text-xs">
      {/* 1. AI Auto-Transcription Generator */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <span
            style={{ color: 'var(--oc-muted)' }}
            className="text-[10px] font-mono uppercase tracking-[0.1em]"
          >
            Auto-Subtitles (faster-whisper)
          </span>
          <span style={{ color: 'var(--oc-subtle)' }} className="text-[10px] font-mono">
            WORD TIMESTAMPS
          </span>
        </div>

        <div>
          <label
            style={{ color: 'var(--oc-muted)' }}
            className="block text-[10px] font-mono uppercase mb-1"
          >
            Audio Source
          </label>
          <select
            value={sourceMode}
            onChange={(e) => setSourceMode(e.target.value)}
            className="w-full h-8 px-2 rounded text-xs oc-input"
          >
            <option value="__timeline__">Edited Timeline Sequence ({clips.length} clips)</option>
            {audibleAssets.map((a) => (
              <option key={a.id} value={a.id}>
                Asset: {a.name}
              </option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          <div>
            <label
              style={{ color: 'var(--oc-muted)' }}
              className="block text-[10px] font-mono uppercase mb-1"
            >
              Model
            </label>
            <select
              value={modelSize}
              onChange={(e) => setModelSize(e.target.value as WhisperModelSize)}
              className="w-full h-7 px-1.5 rounded text-[11px] font-mono oc-input"
            >
              <option value="tiny">Tiny</option>
              <option value="base">Base</option>
              <option value="small">Small</option>
            </select>
          </div>

          <div>
            <label
              style={{ color: 'var(--oc-muted)' }}
              className="block text-[10px] font-mono uppercase mb-1"
            >
              Words/Line
            </label>
            <select
              value={maxWords}
              onChange={(e) => setMaxWords(Number(e.target.value))}
              className="w-full h-7 px-1.5 rounded text-[11px] font-mono oc-input"
            >
              <option value={3}>3 words</option>
              <option value={5}>5 words</option>
              <option value={8}>8 words</option>
            </select>
          </div>

          <div>
            <label
              style={{ color: 'var(--oc-muted)' }}
              className="block text-[10px] font-mono uppercase mb-1"
            >
              Lang
            </label>
            <select
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              className="w-full h-7 px-1.5 rounded text-[11px] font-mono oc-input"
            >
              <option value="">Auto</option>
              <option value="en">EN</option>
              <option value="vi">VI</option>
              <option value="zh">ZH</option>
              <option value="ja">JA</option>
              <option value="ko">KO</option>
              <option value="es">ES</option>
              <option value="fr">FR</option>
            </select>
          </div>
        </div>

        <button
          type="button"
          disabled={submitting || isRunning}
          onClick={handleGenerate}
          className="w-full h-8 rounded text-xs font-semibold oc-btn-primary disabled:opacity-40"
        >
          {isRunning
            ? `Transcribing (${activeTask?.progress.toFixed(0)}%)...`
            : 'Generate Subtitles'}
        </button>

        {activeTask && (isRunning || activeTask.status === 'error') && (
          <div className="oc-card rounded p-2.5 space-y-1.5">
            <div
              style={{ backgroundColor: 'var(--oc-input)' }}
              className="h-1.5 w-full rounded-sm overflow-hidden"
            >
              <div
                className={`h-full transition-all duration-150 ${
                  activeTask.status === 'error' ? 'bg-rose-500' : 'bg-sky-500'
                }`}
                style={{ width: `${Math.min(100, Math.max(0, activeTask.progress))}%` }}
              />
            </div>
            <div style={{ color: 'var(--oc-muted)' }} className="text-[10px] font-mono break-words">
              {activeTask.error || activeTask.stage_text}
            </div>
          </div>
        )}

        {errText && (
          <div className="p-2 rounded border border-rose-500/30 bg-rose-500/10 text-[11px] text-rose-300 break-words">
            {errText}
          </div>
        )}
      </div>

      {/* 2. CapCut-Style Visual Presets & .ass Styling */}
      <div style={{ borderTop: '1px solid var(--oc-border)' }} className="pt-3 space-y-2.5">
        <span
          style={{ color: 'var(--oc-muted)' }}
          className="block text-[10px] font-mono uppercase tracking-[0.1em]"
        >
          Caption Style (.ass Burn-In)
        </span>

        <div className="grid grid-cols-2 gap-1.5">
          {STYLE_PRESETS.map((p) => {
            const active = style.preset === p.id;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => onChangeStyle(p.style)}
                style={{
                  borderColor: active ? '#38bdf8' : 'var(--oc-border)',
                  backgroundColor: active ? 'var(--oc-active)' : 'var(--oc-elevated)',
                }}
                className="h-7 px-2 rounded border text-[11px] font-medium text-left truncate"
              >
                {p.label}
              </button>
            );
          })}
        </div>

        {/* Colors & Position */}
        <div className="grid grid-cols-3 gap-2">
          <div>
            <label
              style={{ color: 'var(--oc-muted)' }}
              className="block text-[10px] font-mono uppercase mb-1"
            >
              Text
            </label>
            <input
              type="color"
              value={style.primary_color}
              onChange={(e) => onChangeStyle({ primary_color: e.target.value })}
              className="w-full h-7 rounded border cursor-pointer bg-transparent"
              style={{ borderColor: 'var(--oc-border-strong)' }}
            />
          </div>
          <div>
            <label
              style={{ color: 'var(--oc-muted)' }}
              className="block text-[10px] font-mono uppercase mb-1"
            >
              Highlight
            </label>
            <input
              type="color"
              value={style.highlight_color}
              onChange={(e) => onChangeStyle({ highlight_color: e.target.value })}
              className="w-full h-7 rounded border cursor-pointer bg-transparent"
              style={{ borderColor: 'var(--oc-border-strong)' }}
            />
          </div>
          <div>
            <label
              style={{ color: 'var(--oc-muted)' }}
              className="block text-[10px] font-mono uppercase mb-1"
            >
              Outline
            </label>
            <input
              type="color"
              value={style.outline_color}
              onChange={(e) => onChangeStyle({ outline_color: e.target.value })}
              className="w-full h-7 rounded border cursor-pointer bg-transparent"
              style={{ borderColor: 'var(--oc-border-strong)' }}
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label
              style={{ color: 'var(--oc-muted)' }}
              className="block text-[10px] font-mono uppercase mb-1"
            >
              Size ({style.font_size}px)
            </label>
            <input
              type="range"
              min={26}
              max={96}
              value={style.font_size}
              onChange={(e) => onChangeStyle({ font_size: Number(e.target.value) })}
              className="w-full accent-sky-500"
            />
          </div>

          <div>
            <label
              style={{ color: 'var(--oc-muted)' }}
              className="block text-[10px] font-mono uppercase mb-1"
            >
              Position
            </label>
            <select
              value={style.position}
              onChange={(e) => onChangeStyle({ position: e.target.value as SubtitlePosition })}
              className="w-full h-7 px-2 rounded text-[11px] font-mono oc-input"
            >
              <option value="bottom">Bottom</option>
              <option value="middle">Center</option>
              <option value="top">Top</option>
            </select>
          </div>
        </div>

        <div className="flex flex-col gap-1.5 pt-1">
          <label className="inline-flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={style.word_highlight}
              onChange={(e) => onChangeStyle({ word_highlight: e.target.checked })}
              className="w-3.5 h-3.5 rounded accent-sky-500"
            />
            <span className="text-[11px]">Animated active-word highlight</span>
          </label>

          <label className="inline-flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={style.uppercase}
              onChange={(e) => onChangeStyle({ uppercase: e.target.checked })}
              className="w-3.5 h-3.5 rounded accent-sky-500"
            />
            <span className="text-[11px]">Force UPPERCASE text</span>
          </label>

          <label className="inline-flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={burnSubtitles}
              onChange={(e) => onChangeBurnSubtitles(e.target.checked)}
              className="w-3.5 h-3.5 rounded accent-sky-500"
            />
            <span className="text-[11px]">Burn .ass captions into MP4 export</span>
          </label>
        </div>
      </div>

      {/* 3. Editable Subtitle Cue List */}
      <div style={{ borderTop: '1px solid var(--oc-border)' }} className="pt-3 space-y-2">
        <div className="flex items-center justify-between">
          <span
            style={{ color: 'var(--oc-muted)' }}
            className="text-[10px] font-mono uppercase tracking-[0.1em]"
          >
            Cues ({subtitles.length})
          </span>
          <div className="flex items-center gap-1.5">
            {subtitles.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => handleExportSubFile('srt')}
                  className="h-6 px-1.5 rounded text-[10px] font-mono oc-btn-secondary"
                  title="Save standalone .SRT file"
                >
                  .SRT
                </button>
                <button
                  type="button"
                  onClick={() => handleExportSubFile('ass')}
                  className="h-6 px-1.5 rounded text-[10px] font-mono oc-btn-secondary"
                  title="Save standalone .ASS file"
                >
                  .ASS
                </button>
              </>
            )}
            <button
              type="button"
              onClick={handleAddManualCue}
              className="h-6 px-2 rounded text-[10px] font-medium oc-btn-secondary"
            >
              + Cue
            </button>
            {subtitles.length > 0 && (
              <button
                type="button"
                onClick={() => onChangeSubtitles([])}
                style={{ color: 'var(--oc-subtle)' }}
                className="text-[10px] hover:text-rose-400"
              >
                Clear
              </button>
            )}
          </div>
        </div>

        {exportedPath && (
          <div className="oc-card rounded p-2 flex items-center justify-between gap-2 text-[10px] font-mono">
            <span className="truncate text-emerald-400">Saved subtitle file</span>
            <button
              type="button"
              onClick={() => api.revealPath(exportedPath)}
              className="px-2 py-0.5 rounded oc-btn-secondary shrink-0"
            >
              Reveal
            </button>
          </div>
        )}

        {subtitles.length === 0 ? (
          <div style={{ color: 'var(--oc-muted)' }} className="py-3 text-[11px]">
            No subtitle cues yet. Click Generate Subtitles or add a manual cue.
          </div>
        ) : (
          <div className="space-y-2 max-h-64 overflow-y-auto pr-0.5">
            {subtitles.map((cue) => {
              const isActive = playhead >= cue.start && playhead <= cue.end;
              return (
                <div
                  key={cue.id}
                  style={{
                    borderColor: isActive ? '#38bdf8' : 'var(--oc-border)',
                  }}
                  className="oc-card rounded p-2 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <div className="flex items-center gap-1">
                      <input
                        type="number"
                        min={0}
                        step={0.1}
                        value={cue.start}
                        onChange={(e) =>
                          handleUpdateCue(cue.id, {
                            start: Math.max(0, Number(e.target.value) || 0),
                          })
                        }
                        className="w-16 h-6 px-1.5 rounded text-[10px] font-mono oc-input tabular-nums"
                      />
                      <span style={{ color: 'var(--oc-subtle)' }} className="text-[10px]">
                        -
                      </span>
                      <input
                        type="number"
                        min={cue.start + 0.1}
                        step={0.1}
                        value={cue.end}
                        onChange={(e) =>
                          handleUpdateCue(cue.id, {
                            end: Math.max(cue.start + 0.1, Number(e.target.value) || cue.end),
                          })
                        }
                        className="w-16 h-6 px-1.5 rounded text-[10px] font-mono oc-input tabular-nums"
                      />
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onSeek(cue.start)}
                        style={{ color: 'var(--oc-muted)' }}
                        className="text-[10px] font-mono hover:underline"
                      >
                        {formatTimecode(cue.start)}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteCue(cue.id)}
                        style={{ color: 'var(--oc-subtle)' }}
                        className="text-[10px] hover:text-rose-400"
                      >
                        Del
                      </button>
                    </div>
                  </div>

                  <input
                    type="text"
                    value={cue.text}
                    onChange={(e) => handleUpdateCue(cue.id, { text: e.target.value })}
                    className="w-full h-7 px-2 rounded text-xs oc-input"
                  />
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
