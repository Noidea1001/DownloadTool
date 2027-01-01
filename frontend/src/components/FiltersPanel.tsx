import React from 'react';
import type { TimelineClip, TransitionType, VisualFilterId } from '../types';
import { Switch } from './Switch';

export const VISUAL_FILTER_PRESETS: Array<{
  id: VisualFilterId;
  label: string;
  spec: string;
}> = [
  { id: 'none', label: 'Neutral', spec: 'Original' },
  { id: 'cinematic', label: 'Cinematic', spec: 'Teal & amber' },
  { id: 'vibrant', label: 'Vibrant', spec: 'Rich chroma' },
  { id: 'bw_noir', label: 'Monochrome', spec: 'High contrast' },
  { id: 'warm_vintage', label: 'Warm Film', spec: 'Golden tone' },
  { id: 'cool_matte', label: 'Cool Matte', spec: 'Slate shadows' },
  { id: 'vignette', label: 'Vignette', spec: 'Edge falloff' },
  { id: 'soft_blur', label: 'Soft Focus', spec: 'Diffusion' },
];

const CHROMA_SWATCHES = ['#00ff00', '#00b140', '#0047bb', '#ff00ff'];

export const TRANSITION_OPTIONS: Array<{ id: TransitionType; label: string }> = [
  { id: 'none', label: 'Hard Cut (None)' },
  { id: 'dissolve', label: 'Cross Dissolve' },
  { id: 'slide_left', label: 'Slide Left' },
  { id: 'slide_right', label: 'Slide Right' },
  { id: 'slide_up', label: 'Slide Up' },
  { id: 'flash_white', label: 'Flash White' },
  { id: 'dip_black', label: 'Dip to Black' },
];

export function computeClipPreviewStyles(
  clip: TimelineClip,
  elapsedInClipSec: number,
  clipDurationSec: number
): {
  filterCss: string;
  opacity: number;
  hasVignette: boolean;
} {
  const preset = clip.filter_preset || 'none';
  const b = clip.brightness ?? 0;
  const c = clip.contrast ?? 1;
  const s = clip.saturation ?? 1;
  const sharpen = clip.sharpen ?? 0;

  const parts: string[] = [];

  if (preset === 'cinematic') {
    parts.push('contrast(1.14) brightness(0.98) saturate(0.90)');
  } else if (preset === 'vibrant') {
    parts.push('contrast(1.08) brightness(1.02) saturate(1.38)');
  } else if (preset === 'bw_noir') {
    parts.push('grayscale(1) contrast(1.24) brightness(0.98)');
  } else if (preset === 'warm_vintage') {
    parts.push('sepia(0.24) contrast(0.96) brightness(1.03) saturate(0.95)');
  } else if (preset === 'cool_matte') {
    parts.push('contrast(1.05) saturate(0.84) hue-rotate(10deg)');
  } else if (preset === 'soft_blur') {
    parts.push('blur(5px)');
  }

  if (Math.abs(b) > 0.005) {
    parts.push(`brightness(${(1 + b).toFixed(2)})`);
  }
  if (Math.abs(c - 1) > 0.005) {
    parts.push(`contrast(${c.toFixed(2)})`);
  }
  if (Math.abs(s - 1) > 0.005) {
    parts.push(`saturate(${s.toFixed(2)})`);
  }
  if (sharpen > 0.05) {
    parts.push(`contrast(${(1 + sharpen * 0.06).toFixed(2)})`);
  }

  let fadeAlpha = 1;
  const fadeIn = clip.fade_in ?? 0;
  const fadeOut = clip.fade_out ?? 0;
  if (fadeIn > 0.02 && elapsedInClipSec < fadeIn) {
    fadeAlpha = Math.min(1, Math.max(0, elapsedInClipSec / fadeIn));
  }
  if (fadeOut > 0.02 && elapsedInClipSec > clipDurationSec - fadeOut) {
    const rem = Math.max(0, clipDurationSec - elapsedInClipSec);
    fadeAlpha = Math.min(fadeAlpha, Math.max(0, rem / fadeOut));
  }

  const baseOpacity = clip.opacity ?? 1;

  return {
    filterCss: parts.length > 0 ? parts.join(' ') : 'none',
    opacity: Math.max(0, Math.min(1, baseOpacity * fadeAlpha)),
    hasVignette: preset === 'vignette',
  };
}

interface FiltersPanelProps {
  selectedClip: TimelineClip | null;
  videoClipCount: number;
  onUpdateClip: (clipId: string, patch: Partial<TimelineClip>) => void;
  onApplyPresetToAllVideo: (preset: VisualFilterId) => void;
  onApplyTransitionToAllCuts?: (transition: TransitionType, duration: number) => void;
}

export const FiltersPanel: React.FC<FiltersPanelProps> = ({
  selectedClip,
  videoClipCount,
  onUpdateClip,
  onApplyPresetToAllVideo,
  onApplyTransitionToAllCuts,
}) => {
  const isVisualTrack =
    selectedClip && (selectedClip.track === 'video' || selectedClip.track === 'overlay');

  if (!selectedClip || !isVisualTrack) {
    return (
      <div className="space-y-4 text-xs">
        <p style={{ color: 'var(--oc-muted)' }} className="leading-relaxed">
          Select a clip on <span className="font-mono">V1</span> or{' '}
          <span className="font-mono">V2</span> to adjust color grading, opacity, sharpening,
          chroma key, and fades.
        </p>

        {videoClipCount > 0 && (
          <div className="space-y-2 pt-3" style={{ borderTop: '1px solid var(--oc-border)' }}>
            <div className="font-medium" style={{ color: 'var(--oc-muted)' }}>
              Apply Look to All Video Clips ({videoClipCount})
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {VISUAL_FILTER_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => onApplyPresetToAllVideo(p.id)}
                  className="p-2 rounded-md border text-left oc-btn-secondary"
                >
                  <div className="text-xs font-medium">{p.label}</div>
                  <div style={{ color: 'var(--oc-muted)' }} className="text-[10.5px] truncate">
                    {p.spec}
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  }

  const currentPreset = selectedClip.filter_preset || 'none';
  const brightness = selectedClip.brightness ?? 0;
  const contrast = selectedClip.contrast ?? 1;
  const saturation = selectedClip.saturation ?? 1;
  const opacity = selectedClip.opacity ?? 1;
  const sharpen = selectedClip.sharpen ?? 0;
  const fadeIn = selectedClip.fade_in ?? 0;
  const fadeOut = selectedClip.fade_out ?? 0;
  const chromaEnabled = Boolean(selectedClip.chroma_key_enabled);
  const chromaColor = selectedClip.chroma_key_color || '#00ff00';
  const chromaSim = selectedClip.chroma_key_similarity ?? 0.28;
  const chromaBlend = selectedClip.chroma_key_blend ?? 0.08;

  return (
    <div className="space-y-4 text-xs">
      {/* 1. Preset Looks */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span style={{ color: 'var(--oc-muted)' }} className="font-medium">
            Look Preset
          </span>
          {videoClipCount > 1 && (
            <button
              type="button"
              onClick={() => onApplyPresetToAllVideo(currentPreset)}
              style={{ color: 'var(--oc-accent)' }}
              className="text-[11px] font-medium hover:underline"
            >
              Apply to all
            </button>
          )}
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          {VISUAL_FILTER_PRESETS.map((p) => {
            const active = currentPreset === p.id;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => onUpdateClip(selectedClip.id, { filter_preset: p.id })}
                style={{
                  borderColor: active ? 'var(--oc-accent)' : 'var(--oc-border)',
                  backgroundColor: active ? 'var(--oc-accent-soft)' : 'var(--oc-elevated)',
                }}
                className="p-2 rounded-md border text-left transition-colors"
              >
                <div className="text-xs font-medium">{p.label}</div>
                <div style={{ color: 'var(--oc-muted)' }} className="text-[10.5px] truncate">
                  {p.spec}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* 2. Primary Color, Opacity & Detail Adjustments */}
      <div style={{ borderTop: '1px solid var(--oc-border)' }} className="pt-3.5 space-y-3">
        <div className="flex items-center justify-between">
          <span style={{ color: 'var(--oc-muted)' }} className="font-medium">
            Color & Detail
          </span>
          <button
            type="button"
            onClick={() =>
              onUpdateClip(selectedClip.id, {
                brightness: 0,
                contrast: 1,
                saturation: 1,
                opacity: 1,
                sharpen: 0,
                filter_preset: 'none',
              })
            }
            className="text-[11px] oc-btn-ghost px-1.5 py-0.5 rounded"
          >
            Reset
          </button>
        </div>

        <div className="space-y-1">
          <div className="flex justify-between text-[11.5px]">
            <span style={{ color: 'var(--oc-muted)' }}>Opacity</span>
            <span className="font-mono tabular-nums">{Math.round(opacity * 100)}%</span>
          </div>
          <input
            type="range"
            min={5}
            max={100}
            value={Math.round(opacity * 100)}
            onChange={(e) =>
              onUpdateClip(selectedClip.id, { opacity: Number(e.target.value) / 100 })
            }
            className="w-full"
          />
        </div>

        <div className="space-y-1">
          <div className="flex justify-between text-[11.5px]">
            <span style={{ color: 'var(--oc-muted)' }}>Exposure</span>
            <span className="font-mono tabular-nums">
              {brightness >= 0
                ? `+${Math.round(brightness * 100)}%`
                : `${Math.round(brightness * 100)}%`}
            </span>
          </div>
          <input
            type="range"
            min={-40}
            max={40}
            value={Math.round(brightness * 100)}
            onChange={(e) =>
              onUpdateClip(selectedClip.id, { brightness: Number(e.target.value) / 100 })
            }
            className="w-full"
          />
        </div>

        <div className="space-y-1">
          <div className="flex justify-between text-[11.5px]">
            <span style={{ color: 'var(--oc-muted)' }}>Contrast</span>
            <span className="font-mono tabular-nums">{Math.round(contrast * 100)}%</span>
          </div>
          <input
            type="range"
            min={50}
            max={180}
            value={Math.round(contrast * 100)}
            onChange={(e) =>
              onUpdateClip(selectedClip.id, { contrast: Number(e.target.value) / 100 })
            }
            className="w-full"
          />
        </div>

        <div className="space-y-1">
          <div className="flex justify-between text-[11.5px]">
            <span style={{ color: 'var(--oc-muted)' }}>Saturation</span>
            <span className="font-mono tabular-nums">{Math.round(saturation * 100)}%</span>
          </div>
          <input
            type="range"
            min={0}
            max={200}
            value={Math.round(saturation * 100)}
            onChange={(e) =>
              onUpdateClip(selectedClip.id, { saturation: Number(e.target.value) / 100 })
            }
            className="w-full"
          />
        </div>

        <div className="space-y-1">
          <div className="flex justify-between text-[11.5px]">
            <span style={{ color: 'var(--oc-muted)' }}>Sharpen (Unsharp)</span>
            <span className="font-mono tabular-nums">{Math.round(sharpen * 100)}%</span>
          </div>
          <input
            type="range"
            min={0}
            max={150}
            value={Math.round(sharpen * 100)}
            onChange={(e) =>
              onUpdateClip(selectedClip.id, { sharpen: Number(e.target.value) / 100 })
            }
            className="w-full"
          />
        </div>
      </div>

      {/* 3. Chroma Key (Green / Blue Screen Removal) */}
      <div style={{ borderTop: '1px solid var(--oc-border)' }} className="pt-3.5 space-y-3">
        <Switch
          checked={chromaEnabled}
          onChange={(v) => onUpdateClip(selectedClip.id, { chroma_key_enabled: v })}
          label="Chroma Key (Green Screen)"
          description="Key out solid background color into RGBA alpha on export"
        />

        {chromaEnabled && (
          <div className="space-y-2.5 pt-1">
            <div className="flex items-center justify-between gap-2">
              <span style={{ color: 'var(--oc-muted)' }}>Key Color</span>
              <div className="flex items-center gap-1.5">
                {CHROMA_SWATCHES.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    onClick={() => onUpdateClip(selectedClip.id, { chroma_key_color: hex })}
                    style={{
                      backgroundColor: hex,
                      outline:
                        chromaColor.toLowerCase() === hex
                          ? '2px solid var(--oc-text)'
                          : '1px solid var(--oc-border)',
                      outlineOffset: '1px',
                    }}
                    className="w-4 h-4 rounded-full"
                  />
                ))}
                <input
                  type="color"
                  value={chromaColor}
                  onChange={(e) =>
                    onUpdateClip(selectedClip.id, { chroma_key_color: e.target.value })
                  }
                  className="w-6 h-6 rounded border-0 p-0 cursor-pointer bg-transparent"
                />
              </div>
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-[11px]">
                <span style={{ color: 'var(--oc-muted)' }}>Similarity</span>
                <span className="font-mono">{Math.round(chromaSim * 100)}%</span>
              </div>
              <input
                type="range"
                min={2}
                max={65}
                value={Math.round(chromaSim * 100)}
                onChange={(e) =>
                  onUpdateClip(selectedClip.id, {
                    chroma_key_similarity: Number(e.target.value) / 100,
                  })
                }
                className="w-full"
              />
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-[11px]">
                <span style={{ color: 'var(--oc-muted)' }}>Edge Blend</span>
                <span className="font-mono">{Math.round(chromaBlend * 100)}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={45}
                value={Math.round(chromaBlend * 100)}
                onChange={(e) =>
                  onUpdateClip(selectedClip.id, {
                    chroma_key_blend: Number(e.target.value) / 100,
                  })
                }
                className="w-full"
              />
            </div>
          </div>
        )}
      </div>

      {/* 4. Video Cut Transitions & Fades */}
      <div style={{ borderTop: '1px solid var(--oc-border)' }} className="pt-3.5 space-y-2.5">
        <div className="flex items-center justify-between">
          <span style={{ color: 'var(--oc-muted)' }} className="font-medium">
            Cut Transition & Fades
          </span>
          {selectedClip.track === 'video' &&
            videoClipCount > 1 &&
            onApplyTransitionToAllCuts &&
            (selectedClip.transition_in || 'none') !== 'none' && (
              <button
                type="button"
                onClick={() =>
                  onApplyTransitionToAllCuts(
                    selectedClip.transition_in || 'dissolve',
                    selectedClip.transition_duration ?? 0.45
                  )
                }
                style={{ color: 'var(--oc-accent)' }}
                className="text-[11px] font-medium hover:underline"
              >
                Apply to all cuts
              </button>
            )}
        </div>

        {selectedClip.track === 'video' && (
          <>
            <div className="flex items-center justify-between gap-2">
              <span style={{ color: 'var(--oc-muted)' }}>Entrance</span>
              <select
                value={selectedClip.transition_in || 'none'}
                onChange={(e) =>
                  onUpdateClip(selectedClip.id, {
                    transition_in: e.target.value as TransitionType,
                  })
                }
                className="w-40 h-7 px-2 rounded-md text-xs oc-input"
              >
                {TRANSITION_OPTIONS.map((tr) => (
                  <option key={tr.id} value={tr.id}>
                    {tr.label}
                  </option>
                ))}
              </select>
            </div>

            {(selectedClip.transition_in || 'none') !== 'none' && (
              <div className="space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span style={{ color: 'var(--oc-muted)' }}>Transition Duration</span>
                  <span className="font-mono">
                    {(selectedClip.transition_duration ?? 0.45).toFixed(2)}s
                  </span>
                </div>
                <input
                  type="range"
                  min={15}
                  max={200}
                  step={5}
                  value={Math.round((selectedClip.transition_duration ?? 0.45) * 100)}
                  onChange={(e) =>
                    onUpdateClip(selectedClip.id, {
                      transition_duration: Number(e.target.value) / 100,
                    })
                  }
                  className="w-full"
                />
              </div>
            )}
          </>
        )}

        <div className="flex items-center justify-between gap-3">
          <span style={{ color: 'var(--oc-muted)' }}>Fade In (s)</span>
          <input
            type="number"
            min={0}
            max={5}
            step={0.1}
            value={fadeIn}
            onChange={(e) =>
              onUpdateClip(selectedClip.id, {
                fade_in: Math.max(0, Math.min(5, Number(e.target.value) || 0)),
              })
            }
            className="w-24 h-7 px-2 rounded-md text-xs font-mono oc-input text-right"
          />
        </div>

        <div className="flex items-center justify-between gap-3">
          <span style={{ color: 'var(--oc-muted)' }}>Fade Out (s)</span>
          <input
            type="number"
            min={0}
            max={5}
            step={0.1}
            value={fadeOut}
            onChange={(e) =>
              onUpdateClip(selectedClip.id, {
                fade_out: Math.max(0, Math.min(5, Number(e.target.value) || 0)),
              })
            }
            className="w-24 h-7 px-2 rounded-md text-xs font-mono oc-input text-right"
          />
        </div>
      </div>
    </div>
  );
};
