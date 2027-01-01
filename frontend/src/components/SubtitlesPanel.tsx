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
import { Switch } from './Switch';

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
    label: 'Studio Mono',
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

  const audibleAssets = mediaAssets.filter(
    (a) => a.has_audio && (a.media_type === 'video' || a.media_type === 'audio')
  );

  const isRunning = activeTask?.status === 'queued' || activeTask?.status === 'processing';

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
      {/* 1. Whisper Auto-Captions */}
      <div className="space-y-2.5">
        <span style={{ color: 'var(--oc-muted)' }} className="block font-medium">
          Speech-to-Text (faster-whisper)
        </span>

        <select
          value={sourceMode}
          onChange={(e) => setSourceMode(e.target.value)}
          className="w-full h-8 px-2.5 rounded-md text-xs oc-input"
        >
          <option value="__timeline__">Timeline Sequence ({clips.length} clips)</option>
          {audibleAssets.map((a) => (
            <option key={a.id} value={a.id}>
              Asset: {a.name}
            </option>
          ))}
        </select>

        <div className="grid grid-cols-3 gap-1.5">
          <select
            value={modelSize}
            onChange={(e) => setModelSize(e.target.value as WhisperModelSize)}
            className="h-7 px-2 rounded-md text-[11px] oc-input"
            title="Whisper Model Size"
          >
            <option value="tiny">Tiny</option>
            <option value="base">Base</option>
            <option value="small">Small</option>
          </select>

          <select
            value={maxWords}
            onChange={(e) => setMaxWords(Number(e.target.value))}
            className="h-7 px-2 rounded-md text-[11px] oc-input"
            title="Words per Caption"
          >
            <option value={3}>3 words</option>
            <option value={5}>5 words</option>
            <option value={8}>8 words</option>
          </select>

          <select
            value={language}
            onChange={(e) => setLanguage(e.target.value)}
            className="h-7 px-2 rounded-md text-[11px] oc-input"
            title="Spoken Language"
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

        <button
          type="button"
          disabled={submitting || isRunning}
          onClick={handleGenerate}
          className="w-full h-8 rounded-md text-xs font-semibold oc-btn-primary disabled:opacity-35"
        >
          {isRunning
            ? `Transcribing (${activeTask?.progress.toFixed(0)}%)...`
            : 'Generate Captions'}
        </button>

        {activeTask && (isRunning || activeTask.status === 'error') && (
          <div className="oc-card rounded-lg p-2.5 space-y-1.5">
            <div
              style={{ backgroundColor: 'var(--oc-input)' }}
              className="h-1 w-full rounded-full overflow-hidden"
            >
              <div
                className="h-full transition-all duration-150 rounded-full"
                style={{
                  width: `${Math.min(100, Math.max(0, activeTask.progress))}%`,
                  backgroundColor:
                    activeTask.status === 'error' ? '#f43f5e' : 'var(--oc-accent)',
                }}
              />
            </div>
            <div style={{ color: 'var(--oc-muted)' }} className="text-[11px] break-words">
              {activeTask.error || activeTask.stage_text}
            </div>
          </div>
        )}

        {errText && (
          <div className="p-2 rounded border border-rose-500/25 bg-rose-500/10 text-[11px] text-rose-300 break-words">
            {errText}
          </div>
        )}
      </div>

      {/* 2. Caption Style */}
      <div style={{ borderTop: '1px solid var(--oc-border)' }} className="pt-3.5 space-y-3">
        <span style={{ color: 'var(--oc-muted)' }} className="block font-medium">
          Style & Burn-In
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
                  borderColor: active ? 'var(--oc-accent)' : 'var(--oc-border)',
                  backgroundColor: active ? 'var(--oc-accent-soft)' : 'var(--oc-elevated)',
                }}
                className="h-7 px-2.5 rounded-md border text-xs font-medium text-left truncate transition-colors"
              >
                {p.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center justify-between">
          <span style={{ color: 'var(--oc-muted)' }}>Text / Highlight / Outline</span>
          <div className="flex items-center gap-1.5">
            {(
              [
                { key: 'primary_color', val: style.primary_color, title: 'Primary Text' },
                { key: 'highlight_color', val: style.highlight_color, title: 'Active Word' },
                { key: 'outline_color', val: style.outline_color, title: 'Outline' },
              ] as const
            ).map((item) => (
              <label
                key={item.key}
                style={{ borderColor: 'var(--oc-border-strong)', backgroundColor: item.val }}
                className="relative w-7 h-6 rounded border cursor-pointer overflow-hidden"
                title={item.title}
              >
                <input
                  type="color"
                  value={item.val}
                  onChange={(e) => onChangeStyle({ [item.key]: e.target.value })}
                  className="opacity-0 absolute inset-0 cursor-pointer"
                />
              </label>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between gap-3">
          <span style={{ color: 'var(--oc-muted)' }}>Position</span>
          <div className="oc-segmented">
            {(['bottom', 'middle', 'top'] as SubtitlePosition[]).map((pos) => (
              <button
                key={pos}
                type="button"
                data-active={style.position === pos}
                onClick={() => onChangeStyle({ position: pos })}
                className="oc-segmented-item h-6 px-2.5 capitalize"
              >
                {pos}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-1">
          <div className="flex justify-between">
            <span style={{ color: 'var(--oc-muted)' }}>Font Size</span>
            <span className="font-mono">{style.font_size}px</span>
          </div>
          <input
            type="range"
            min={26}
            max={96}
            value={style.font_size}
            onChange={(e) => onChangeStyle({ font_size: Number(e.target.value) })}
            className="w-full"
          />
        </div>

        <div className="space-y-2 pt-0.5">
          <Switch
            checked={style.word_highlight}
            onChange={(v) => onChangeStyle({ word_highlight: v })}
            label="Active-word highlight"
          />
          <Switch
            checked={style.uppercase}
            onChange={(v) => onChangeStyle({ uppercase: v })}
            label="Uppercase captions"
          />
          <Switch
            checked={burnSubtitles}
            onChange={onChangeBurnSubtitles}
            label="Burn into exported video"
          />
        </div>
      </div>

      {/* 3. Editable Cue List */}
      <div style={{ borderTop: '1px solid var(--oc-border)' }} className="pt-3.5 space-y-2">
        <div className="flex items-center justify-between">
          <span style={{ color: 'var(--oc-muted)' }} className="font-medium">
            Cues ({subtitles.length})
          </span>
          <div className="flex items-center gap-1">
            {subtitles.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => handleExportSubFile('srt')}
                  className="h-6 px-2 rounded text-[10.5px] font-mono oc-btn-secondary"
                >
                  SRT
                </button>
                <button
                  type="button"
                  onClick={() => handleExportSubFile('ass')}
                  className="h-6 px-2 rounded text-[10.5px] font-mono oc-btn-secondary"
                >
                  ASS
                </button>
              </>
            )}
            <button
              type="button"
              onClick={handleAddManualCue}
              className="h-6 px-2 rounded text-[11px] font-medium oc-btn-secondary"
            >
              + Cue
            </button>
            {subtitles.length > 0 && (
              <button
                type="button"
                onClick={() => onChangeSubtitles([])}
                className="h-6 px-1.5 rounded text-[11px] oc-btn-ghost hover:text-rose-400"
              >
                Clear
              </button>
            )}
          </div>
        </div>

        {exportedPath && (
          <div className="oc-card rounded-md px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px]">
            <span className="truncate text-emerald-400">Subtitle file exported</span>
            <button
              type="button"
              onClick={() => api.revealPath(exportedPath)}
              className="px-2 py-0.5 rounded oc-btn-secondary shrink-0 text-[10.5px]"
            >
              Show
            </button>
          </div>
        )}

        {subtitles.length === 0 ? (
          <p style={{ color: 'var(--oc-muted)' }} className="py-2">
            No cues yet. Generate captions above or insert a manual cue.
          </p>
        ) : (
          <div className="space-y-1.5 max-h-60 overflow-y-auto pr-0.5">
            {subtitles.map((cue) => {
              const isActive = playhead >= cue.start && playhead <= cue.end;
              return (
                <div
                  key={cue.id}
                  style={{
                    borderColor: isActive ? 'var(--oc-accent)' : 'var(--oc-border)',
                  }}
                  className="oc-card rounded-md p-2 space-y-1.5"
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
                        className="w-14 h-6 px-1.5 rounded text-[10.5px] font-mono oc-input tabular-nums"
                      />
                      <span style={{ color: 'var(--oc-subtle)' }}>–</span>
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
                        className="w-14 h-6 px-1.5 rounded text-[10.5px] font-mono oc-input tabular-nums"
                      />
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onSeek(cue.start)}
                        style={{ color: 'var(--oc-muted)' }}
                        className="text-[10.5px] font-mono hover:underline"
                      >
                        {formatTimecode(cue.start)}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteCue(cue.id)}
                        className="text-[11px] oc-btn-ghost px-1 rounded hover:text-rose-400"
                      >
                        ×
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
