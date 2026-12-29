import React from 'react';
import type { TimelineClip, VisualFilterId } from '../types';

export const VISUAL_FILTER_PRESETS: Array<{
  id: VisualFilterId;
  label: string;
  spec: string;
}> = [
  { id: 'none', label: 'Neutral', spec: 'Unmodified source' },
  { id: 'cinematic', label: 'Cinematic', spec: 'Teal-amber contrast' },
  { id: 'vibrant', label: 'Vibrant', spec: 'High chroma punch' },
  { id: 'bw_noir', label: 'B&W Noir', spec: 'High-contrast mono' },
  { id: 'warm_vintage', label: 'Warm Film', spec: 'Golden midtones' },
  { id: 'cool_matte', label: 'Cool Matte', spec: 'Desaturated slate' },
  { id: 'vignette', label: 'Vignette', spec: 'Optical edge falloff' },
  { id: 'soft_blur', label: 'Soft Focus', spec: 'Gaussian diffusion' },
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

  let opacity = 1;
  const fadeIn = clip.fade_in ?? 0;
  const fadeOut = clip.fade_out ?? 0;
  if (fadeIn > 0.02 && elapsedInClipSec < fadeIn) {
    opacity = Math.min(1, Math.max(0, elapsedInClipSec / fadeIn));
  }
  if (fadeOut > 0.02 && elapsedInClipSec > clipDurationSec - fadeOut) {
    const rem = Math.max(0, clipDurationSec - elapsedInClipSec);
    opacity = Math.min(opacity, Math.max(0, rem / fadeOut));
  }

  return {
    filterCss: parts.length > 0 ? parts.join(' ') : 'none',
    opacity,
    hasVignette: preset === 'vignette',
  };
}

interface FiltersPanelProps {
  selectedClip: TimelineClip | null;
  videoClipCount: number;
  onUpdateClip: (clipId: string, patch: Partial<TimelineClip>) => void;
  onApplyPresetToAllVideo: (preset: VisualFilterId) => void;
}

export const FiltersPanel: React.FC<FiltersPanelProps> = ({
  selectedClip,
  videoClipCount,
  onUpdateClip,
  onApplyPresetToAllVideo,
}) => {
  if (!selectedClip || selectedClip.track !== 'video') {
    return (
      <div className="space-y-4 text-xs">
        <div
          style={{ color: 'var(--oc-muted)' }}
          className="text-[10px] font-mono uppercase tracking-[0.1em]"
        >
          Color Grading & Transitions
        </div>

        <p style={{ color: 'var(--oc-muted)' }} className="text-xs leading-relaxed">
          Select a clip on the <span className="font-mono">V1 Video</span> track to adjust color
          looks, brightness/contrast/saturation sliders, and fade transitions—or apply a global look
          to all video clips below.
        </p>

        {videoClipCount > 0 && (
          <div className="space-y-2 pt-2" style={{ borderTop: '1px solid var(--oc-border)' }}>
            <div
              style={{ color: 'var(--oc-muted)' }}
              className="text-[10px] font-mono uppercase tracking-[0.1em]"
            >
              Apply Global Look ({videoClipCount} clips)
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {VISUAL_FILTER_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => onApplyPresetToAllVideo(p.id)}
                  className="p-2 rounded border text-left oc-btn-secondary"
                >
                  <div className="text-[11px] font-semibold">{p.label}</div>
                  <div style={{ color: 'var(--oc-muted)' }} className="text-[10px] truncate">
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
  const fadeIn = selectedClip.fade_in ?? 0;
  const fadeOut = selectedClip.fade_out ?? 0;

  return (
    <div className="space-y-4 text-xs">
      {/* 1. Filter Preset Grid */}
      <div>
        <div className="flex items-center justify-between mb-2">
          <span
            style={{ color: 'var(--oc-muted)' }}
            className="text-[10px] font-mono uppercase tracking-[0.1em]"
          >
            Visual Look Preset
          </span>
          {videoClipCount > 1 && (
            <button
              type="button"
              onClick={() => onApplyPresetToAllVideo(currentPreset)}
              style={{ color: '#38bdf8' }}
              className="text-[10px] font-mono hover:underline"
            >
              Apply to All V1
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
                  borderColor: active ? '#38bdf8' : 'var(--oc-border)',
                  backgroundColor: active ? 'var(--oc-active)' : 'var(--oc-elevated)',
                }}
                className="p-2 rounded border text-left transition-colors"
              >
                <div className="text-[11px] font-semibold">{p.label}</div>
                <div style={{ color: 'var(--oc-muted)' }} className="text-[10px] truncate">
                  {p.spec}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* 2. Manual Color Grading Sliders */}
      <div style={{ borderTop: '1px solid var(--oc-border)' }} className="pt-3 space-y-2.5">
        <div className="flex items-center justify-between">
          <span
            style={{ color: 'var(--oc-muted)' }}
            className="text-[10px] font-mono uppercase tracking-[0.1em]"
          >
            Primary Color Wheels
          </span>
          <button
            type="button"
            onClick={() =>
              onUpdateClip(selectedClip.id, {
                brightness: 0,
                contrast: 1,
                saturation: 1,
                filter_preset: 'none',
              })
            }
            style={{ color: 'var(--oc-muted)' }}
            className="text-[10px] hover:underline"
          >
            Reset
          </button>
        </div>

        <div>
          <div className="flex justify-between text-[11px] font-mono tabular-nums mb-0.5">
            <span style={{ color: 'var(--oc-muted)' }}>Brightness</span>
            <span>{brightness >= 0 ? `+${Math.round(brightness * 100)}%` : `${Math.round(brightness * 100)}%`}</span>
          </div>
          <input
            type="range"
            min={-40}
            max={40}
            value={Math.round(brightness * 100)}
            onChange={(e) =>
              onUpdateClip(selectedClip.id, { brightness: Number(e.target.value) / 100 })
            }
            className="w-full accent-sky-500 cursor-pointer"
          />
        </div>

        <div>
          <div className="flex justify-between text-[11px] font-mono tabular-nums mb-0.5">
            <span style={{ color: 'var(--oc-muted)' }}>Contrast</span>
            <span>{Math.round(contrast * 100)}%</span>
          </div>
          <input
            type="range"
            min={50}
            max={180}
            value={Math.round(contrast * 100)}
            onChange={(e) =>
              onUpdateClip(selectedClip.id, { contrast: Number(e.target.value) / 100 })
            }
            className="w-full accent-sky-500 cursor-pointer"
          />
        </div>

        <div>
          <div className="flex justify-between text-[11px] font-mono tabular-nums mb-0.5">
            <span style={{ color: 'var(--oc-muted)' }}>Saturation</span>
            <span>{Math.round(saturation * 100)}%</span>
          </div>
          <input
            type="range"
            min={0}
            max={200}
            value={Math.round(saturation * 100)}
            onChange={(e) =>
              onUpdateClip(selectedClip.id, { saturation: Number(e.target.value) / 100 })
            }
            className="w-full accent-sky-500 cursor-pointer"
          />
        </div>
      </div>

      {/* 3. Fade In / Fade Out Transitions */}
      <div style={{ borderTop: '1px solid var(--oc-border)' }} className="pt-3 space-y-2">
        <span
          style={{ color: 'var(--oc-muted)' }}
          className="block text-[10px] font-mono uppercase tracking-[0.1em]"
        >
          Fade Transitions (Video + Audio)
        </span>

        <div className="grid grid-cols-2 gap-2.5">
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
              max={5}
              step={0.1}
              value={fadeIn}
              onChange={(e) =>
                onUpdateClip(selectedClip.id, {
                  fade_in: Math.max(0, Math.min(5, Number(e.target.value) || 0)),
                })
              }
              className="w-full h-8 px-2.5 rounded text-xs font-mono oc-input"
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
              max={5}
              step={0.1}
              value={fadeOut}
              onChange={(e) =>
                onUpdateClip(selectedClip.id, {
                  fade_out: Math.max(0, Math.min(5, Number(e.target.value) || 0)),
                })
              }
              className="w-full h-8 px-2.5 rounded text-xs font-mono oc-input"
            />
          </div>
        </div>
      </div>
    </div>
  );
};
