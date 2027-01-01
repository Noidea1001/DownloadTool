import React from 'react';
import type { TitleOverlay } from '../types';
import { formatTimecode } from '../utils/formatters';
import { Switch } from './Switch';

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
      {/* 1. Quick Insert */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span style={{ color: 'var(--oc-muted)' }} className="font-medium">
            Add Overlay
          </span>
          <span style={{ color: 'var(--oc-subtle)' }} className="text-[11px] font-mono tabular-nums">
            @ {formatTimecode(playhead)}
          </span>
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          <button
            type="button"
            onClick={() => onAddTitle('headline')}
            className="h-7 px-2 rounded-md text-xs font-semibold oc-btn-primary"
          >
            Headline
          </button>
          <button
            type="button"
            onClick={() => onAddTitle('lower_third')}
            className="h-7 px-2 rounded-md text-xs font-medium oc-btn-secondary"
          >
            Lower 3rd
          </button>
          <button
            type="button"
            onClick={() => onAddTitle('watermark')}
            className="h-7 px-2 rounded-md text-xs font-medium oc-btn-secondary"
          >
            Badge
          </button>
        </div>
      </div>

      {/* 2. Selected Title Properties */}
      {selected ? (
        <div style={{ borderTop: '1px solid var(--oc-border)' }} className="pt-3.5 space-y-3">
          <div className="flex items-center justify-between">
            <span style={{ color: 'var(--oc-muted)' }} className="font-medium">
              Selected Title
            </span>
            <button
              type="button"
              onClick={() => onDeleteTitle(selected.id)}
              className="text-[11px] text-rose-400 hover:underline"
            >
              Remove
            </button>
          </div>

          <textarea
            rows={2}
            value={selected.text}
            onChange={(e) => onUpdateTitle(selected.id, { text: e.target.value })}
            placeholder="Title text..."
            className="w-full p-2.5 rounded-md text-xs oc-input resize-y"
          />

          <div className="flex items-center justify-between gap-3">
            <span style={{ color: 'var(--oc-muted)' }}>Start / Duration</span>
            <div className="flex items-center gap-1.5">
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
                className="w-[62px] h-7 px-1.5 rounded-md text-xs font-mono oc-input text-right"
              />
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
                className="w-[62px] h-7 px-1.5 rounded-md text-xs font-mono oc-input text-right"
              />
            </div>
          </div>

          <div className="flex items-center justify-between gap-3">
            <span style={{ color: 'var(--oc-muted)' }}>Font</span>
            <select
              value={selected.font_family}
              onChange={(e) => onUpdateTitle(selected.id, { font_family: e.target.value })}
              className="w-36 h-7 px-2 rounded-md text-xs oc-input"
            >
              <option value="Arial">Arial</option>
              <option value="Arial Black">Arial Black</option>
              <option value="Segoe UI">Segoe UI</option>
              <option value="Georgia">Georgia</option>
              <option value="Consolas">Consolas</option>
            </select>
          </div>

          <div className="space-y-1">
            <div className="flex justify-between">
              <span style={{ color: 'var(--oc-muted)' }}>Size</span>
              <span className="font-mono">{selected.font_size}px</span>
            </div>
            <input
              type="range"
              min={20}
              max={140}
              value={selected.font_size}
              onChange={(e) => onUpdateTitle(selected.id, { font_size: Number(e.target.value) })}
              className="w-full"
            />
          </div>

          <div className="flex items-center justify-between gap-2">
            <span style={{ color: 'var(--oc-muted)' }}>Text & Backdrop</span>
            <div className="flex items-center gap-2">
              <label
                style={{ borderColor: 'var(--oc-border-strong)', backgroundColor: selected.color }}
                className="relative w-7 h-6 rounded border cursor-pointer overflow-hidden"
                title="Text Color"
              >
                <input
                  type="color"
                  value={selected.color}
                  onChange={(e) => onUpdateTitle(selected.id, { color: e.target.value })}
                  className="opacity-0 absolute inset-0 cursor-pointer"
                />
              </label>

              <label
                style={{
                  borderColor: 'var(--oc-border-strong)',
                  backgroundColor: selected.bg_color,
                }}
                className="relative w-7 h-6 rounded border cursor-pointer overflow-hidden"
                title="Backdrop Color"
              >
                <input
                  type="color"
                  value={selected.bg_color}
                  onChange={(e) => onUpdateTitle(selected.id, { bg_color: e.target.value })}
                  className="opacity-0 absolute inset-0 cursor-pointer"
                />
              </label>

              <input
                type="range"
                min={0}
                max={100}
                value={Math.round(selected.bg_opacity * 100)}
                onChange={(e) =>
                  onUpdateTitle(selected.id, { bg_opacity: Number(e.target.value) / 100 })
                }
                title={`Backdrop Opacity: ${Math.round(selected.bg_opacity * 100)}%`}
                className="w-16"
              />
            </div>
          </div>

          {/* Placement Grid */}
          <div className="grid grid-cols-12 gap-2.5 items-center pt-1">
            <div className="col-span-6 space-y-2">
              <div>
                <div className="flex justify-between text-[11px]" style={{ color: 'var(--oc-muted)' }}>
                  <span>X</span>
                  <span className="font-mono">{selected.x_pct.toFixed(0)}%</span>
                </div>
                <input
                  type="range"
                  min={5}
                  max={95}
                  value={Math.round(selected.x_pct)}
                  onChange={(e) => onUpdateTitle(selected.id, { x_pct: Number(e.target.value) })}
                  className="w-full"
                />
              </div>
              <div>
                <div className="flex justify-between text-[11px]" style={{ color: 'var(--oc-muted)' }}>
                  <span>Y</span>
                  <span className="font-mono">{selected.y_pct.toFixed(0)}%</span>
                </div>
                <input
                  type="range"
                  min={6}
                  max={94}
                  value={Math.round(selected.y_pct)}
                  onChange={(e) => onUpdateTitle(selected.id, { y_pct: Number(e.target.value) })}
                  className="w-full"
                />
              </div>
            </div>

            <div className="col-span-6 grid grid-cols-3 gap-1">
              {ANCHOR_GRID.map((pt) => (
                <button
                  key={pt.label}
                  type="button"
                  onClick={() => onUpdateTitle(selected.id, { x_pct: pt.x, y_pct: pt.y })}
                  className="h-6 rounded text-[9.5px] font-mono oc-btn-secondary"
                >
                  {pt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-between gap-3">
            <span style={{ color: 'var(--oc-muted)' }}>Fade In / Out</span>
            <div className="flex items-center gap-1.5">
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
                className="w-[62px] h-7 px-1.5 rounded-md text-xs font-mono oc-input text-right"
              />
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
                className="w-[62px] h-7 px-1.5 rounded-md text-xs font-mono oc-input text-right"
              />
            </div>
          </div>

          <div className="space-y-2 pt-1">
            <Switch
              checked={selected.bold}
              onChange={(v) => onUpdateTitle(selected.id, { bold: v })}
              label="Bold weight"
            />
            <Switch
              checked={selected.uppercase}
              onChange={(v) => onUpdateTitle(selected.id, { uppercase: v })}
              label="Uppercase text"
            />
          </div>
        </div>
      ) : (
        <p style={{ color: 'var(--oc-muted)' }} className="py-2 leading-relaxed">
          Insert a title above or click an existing overlay on the <span className="font-mono">T1</span>{' '}
          lane. You can also drag titles directly inside the Program Monitor.
        </p>
      )}

      {titles.length > 0 && (
        <div style={{ borderTop: '1px solid var(--oc-border)' }} className="pt-3.5 space-y-1.5">
          <div style={{ color: 'var(--oc-muted)' }} className="font-medium">
            Active Overlays ({titles.length})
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
                    borderColor: isSel ? 'var(--oc-accent)' : 'var(--oc-border)',
                  }}
                  className="oc-card rounded-md px-2.5 py-1.5 flex items-center justify-between gap-2 cursor-pointer"
                >
                  <span className="text-xs font-medium truncate">{t.text}</span>
                  <span
                    style={{ color: 'var(--oc-muted)' }}
                    className="text-[10.5px] font-mono tabular-nums shrink-0"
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
