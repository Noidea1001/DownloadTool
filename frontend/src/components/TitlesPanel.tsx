import React from 'react';
import type { TitleOverlay } from '../types';
import { formatTimecode } from '../utils/formatters';

interface TitlesPanelProps {
  titles: TitleOverlay[];
  selectedTitleId: string | null;
  playhead: number;
  onSelectTitle: (id: string | null) => void;
  onAddTitle: (preset: 'headline' | 'lower_third' | 'watermark') => void;
  onUpdateTitle: (id: string, patch: Partial<TitleOverlay>) => void;
  onDeleteTitle: (id: string) => void;
  onSeek: (sec: number) => void;
}

const ANCHOR_GRID: Array<{ label: string; x: number; y: number }> = [
  { label: 'TL', x: 20, y: 14 },
  { label: 'TC', x: 50, y: 14 },
  { label: 'TR', x: 80, y: 14 },
  { label: 'ML', x: 20, y: 50 },
  { label: 'MC', x: 50, y: 50 },
  { label: 'MR', x: 80, y: 50 },
  { label: 'BL', x: 24, y: 84 },
  { label: 'BC', x: 50, y: 84 },
  { label: 'BR', x: 80, y: 84 },
];

export const TitlesPanel: React.FC<TitlesPanelProps> = ({
  titles,
  selectedTitleId,
  playhead,
  onSelectTitle,
  onAddTitle,
  onUpdateTitle,
  onDeleteTitle,
  onSeek,
}) => {
  const selected = titles.find((t) => t.id === selectedTitleId) ?? null;

  return (
    <div className="space-y-4 text-xs">
      {/* 1. Quick Insert Bar */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span
            style={{ color: 'var(--oc-muted)' }}
            className="text-[10px] font-mono uppercase tracking-[0.1em]"
          >
            Insert Title Overlay (@ {formatTimecode(playhead)})
          </span>
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          <button
            type="button"
            onClick={() => onAddTitle('headline')}
            className="h-7 px-2 rounded text-[11px] font-semibold oc-btn-primary"
          >
            + Headline
          </button>
          <button
            type="button"
            onClick={() => onAddTitle('lower_third')}
            className="h-7 px-2 rounded text-[11px] font-medium oc-btn-secondary"
          >
            + Lower 3rd
          </button>
          <button
            type="button"
            onClick={() => onAddTitle('watermark')}
            className="h-7 px-2 rounded text-[11px] font-medium oc-btn-secondary"
          >
            + Tag
          </button>
        </div>
      </div>

      {/* 2. Selected Title Editor */}
      {selected ? (
        <div
          style={{ borderTop: '1px solid var(--oc-border)' }}
          className="pt-3 space-y-3"
        >
          <div className="flex items-center justify-between">
            <span
              style={{ color: 'var(--oc-muted)' }}
              className="text-[10px] font-mono uppercase tracking-[0.1em]"
            >
              Active Title Properties
            </span>
            <button
              type="button"
              onClick={() => onDeleteTitle(selected.id)}
              className="text-[10px] text-rose-400 hover:underline"
            >
              Delete Title
            </button>
          </div>

          <div>
            <label
              style={{ color: 'var(--oc-muted)' }}
              className="block text-[10px] font-mono uppercase mb-1"
            >
              Text Content (Drag directly in Monitor to position)
            </label>
            <textarea
              rows={2}
              value={selected.text}
              onChange={(e) => onUpdateTitle(selected.id, { text: e.target.value })}
              className="w-full p-2 rounded text-xs oc-input resize-y"
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label
                style={{ color: 'var(--oc-muted)' }}
                className="block text-[10px] font-mono uppercase mb-1"
              >
                Start (s)
              </label>
              <input
                type="number"
                min={0}
                step={0.1}
                value={selected.timeline_start}
                onChange={(e) =>
                  onUpdateTitle(selected.id, {
                    timeline_start: Math.max(0, Number(e.target.value) || 0),
                  })
                }
                className="w-full h-7 px-2 rounded text-xs font-mono oc-input"
              />
            </div>

            <div>
              <label
                style={{ color: 'var(--oc-muted)' }}
                className="block text-[10px] font-mono uppercase mb-1"
              >
                Duration (s)
              </label>
              <input
                type="number"
                min={0.2}
                step={0.1}
                value={selected.duration}
                onChange={(e) =>
                  onUpdateTitle(selected.id, {
                    duration: Math.max(0.2, Number(e.target.value) || 1),
                  })
                }
                className="w-full h-7 px-2 rounded text-xs font-mono oc-input"
              />
            </div>
          </div>

          {/* Font & Size */}
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label
                style={{ color: 'var(--oc-muted)' }}
                className="block text-[10px] font-mono uppercase mb-1"
              >
                Font Family
              </label>
              <select
                value={selected.font_family}
                onChange={(e) => onUpdateTitle(selected.id, { font_family: e.target.value })}
                className="w-full h-7 px-1.5 rounded text-[11px] oc-input"
              >
                <option value="Arial">Arial</option>
                <option value="Arial Black">Arial Black</option>
                <option value="Segoe UI">Segoe UI</option>
                <option value="Georgia">Georgia</option>
                <option value="Consolas">Consolas</option>
              </select>
            </div>

            <div>
              <label
                style={{ color: 'var(--oc-muted)' }}
                className="block text-[10px] font-mono uppercase mb-1"
              >
                Size ({selected.font_size}px)
              </label>
              <input
                type="range"
                min={20}
                max={140}
                value={selected.font_size}
                onChange={(e) =>
                  onUpdateTitle(selected.id, { font_size: Number(e.target.value) })
                }
                className="w-full accent-sky-500 mt-1"
              />
            </div>
          </div>

          {/* Colors & Box Opacity */}
          <div className="grid grid-cols-3 gap-2">
            <div>
              <label
                style={{ color: 'var(--oc-muted)' }}
                className="block text-[10px] font-mono uppercase mb-1"
              >
                Text Color
              </label>
              <input
                type="color"
                value={selected.color}
                onChange={(e) => onUpdateTitle(selected.id, { color: e.target.value })}
                className="w-full h-7 rounded border cursor-pointer bg-transparent"
                style={{ borderColor: 'var(--oc-border-strong)' }}
              />
            </div>

            <div>
              <label
                style={{ color: 'var(--oc-muted)' }}
                className="block text-[10px] font-mono uppercase mb-1"
              >
                Box Color
              </label>
              <input
                type="color"
                value={selected.bg_color}
                onChange={(e) => onUpdateTitle(selected.id, { bg_color: e.target.value })}
                className="w-full h-7 rounded border cursor-pointer bg-transparent"
                style={{ borderColor: 'var(--oc-border-strong)' }}
              />
            </div>

            <div>
              <label
                style={{ color: 'var(--oc-muted)' }}
                className="block text-[10px] font-mono uppercase mb-1"
              >
                Box {Math.round(selected.bg_opacity * 100)}%
              </label>
              <input
                type="range"
                min={0}
                max={100}
                value={Math.round(selected.bg_opacity * 100)}
                onChange={(e) =>
                  onUpdateTitle(selected.id, { bg_opacity: Number(e.target.value) / 100 })
                }
                className="w-full accent-sky-500 mt-1"
              />
            </div>
          </div>

          {/* Position Coordinates & 9-Point Snap Grid */}
          <div className="grid grid-cols-12 gap-2 items-center">
            <div className="col-span-6 space-y-1.5">
              <div>
                <div className="flex justify-between text-[10px] font-mono" style={{ color: 'var(--oc-muted)' }}>
                  <span>X Pos</span>
                  <span>{selected.x_pct.toFixed(0)}%</span>
                </div>
                <input
                  type="range"
                  min={5}
                  max={95}
                  value={Math.round(selected.x_pct)}
                  onChange={(e) => onUpdateTitle(selected.id, { x_pct: Number(e.target.value) })}
                  className="w-full accent-sky-500"
                />
              </div>
              <div>
                <div className="flex justify-between text-[10px] font-mono" style={{ color: 'var(--oc-muted)' }}>
                  <span>Y Pos</span>
                  <span>{selected.y_pct.toFixed(0)}%</span>
                </div>
                <input
                  type="range"
                  min={6}
                  max={94}
                  value={Math.round(selected.y_pct)}
                  onChange={(e) => onUpdateTitle(selected.id, { y_pct: Number(e.target.value) })}
                  className="w-full accent-sky-500"
                />
              </div>
            </div>

            <div className="col-span-6 grid grid-cols-3 gap-1">
              {ANCHOR_GRID.map((pt) => (
                <button
                  key={pt.label}
                  type="button"
                  onClick={() => onUpdateTitle(selected.id, { x_pct: pt.x, y_pct: pt.y })}
                  className="h-6 rounded text-[9px] font-mono oc-btn-secondary"
                >
                  {pt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Fade In/Out & Style Flags */}
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label
                style={{ color: 'var(--oc-muted)' }}
                className="block text-[10px] font-mono uppercase mb-1"
              >
                Fade In (s)
              </label>
              <input
                type="number"
                min={0}
                max={3}
                step={0.1}
                value={selected.fade_in}
                onChange={(e) =>
                  onUpdateTitle(selected.id, {
                    fade_in: Math.max(0, Number(e.target.value) || 0),
                  })
                }
                className="w-full h-7 px-2 rounded text-xs font-mono oc-input"
              />
            </div>

            <div>
              <label
                style={{ color: 'var(--oc-muted)' }}
                className="block text-[10px] font-mono uppercase mb-1"
              >
                Fade Out (s)
              </label>
              <input
                type="number"
                min={0}
                max={3}
                step={0.1}
                value={selected.fade_out}
                onChange={(e) =>
                  onUpdateTitle(selected.id, {
                    fade_out: Math.max(0, Number(e.target.value) || 0),
                  })
                }
                className="w-full h-7 px-2 rounded text-xs font-mono oc-input"
              />
            </div>
          </div>

          <div className="flex items-center gap-4 pt-1">
            <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={selected.bold}
                onChange={(e) => onUpdateTitle(selected.id, { bold: e.target.checked })}
                className="w-3.5 h-3.5 rounded accent-sky-500"
              />
              <span className="text-[11px]">Bold</span>
            </label>

            <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={selected.uppercase}
                onChange={(e) => onUpdateTitle(selected.id, { uppercase: e.target.checked })}
                className="w-3.5 h-3.5 rounded accent-sky-500"
              />
              <span className="text-[11px]">UPPERCASE</span>
            </label>
          </div>
        </div>
      ) : (
        <div style={{ color: 'var(--oc-muted)' }} className="py-2 text-[11px]">
          Add a title overlay above or select an existing block on the <span className="font-mono">T1</span> timeline track.
        </div>
      )}

      {/* 3. All Sequence Titles List */}
      {titles.length > 0 && (
        <div style={{ borderTop: '1px solid var(--oc-border)' }} className="pt-3 space-y-1.5">
          <div
            style={{ color: 'var(--oc-muted)' }}
            className="text-[10px] font-mono uppercase tracking-[0.1em]"
          >
            Sequence Titles ({titles.length})
          </div>
          <div className="space-y-1 max-h-36 overflow-y-auto">
            {titles.map((t) => {
              const isSel = t.id === selectedTitleId;
              return (
                <div
                  key={t.id}
                  onClick={() => {
                    onSelectTitle(t.id);
                    onSeek(t.timeline_start);
                  }}
                  style={{
                    borderColor: isSel ? '#38bdf8' : 'var(--oc-border)',
                  }}
                  className="oc-card rounded px-2.5 py-1.5 flex items-center justify-between gap-2 cursor-pointer"
                >
                  <span className="text-[11px] font-medium truncate">{t.text}</span>
                  <span
                    style={{ color: 'var(--oc-muted)' }}
                    className="text-[10px] font-mono tabular-nums shrink-0"
                  >
                    {formatTimecode(t.timeline_start)}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
