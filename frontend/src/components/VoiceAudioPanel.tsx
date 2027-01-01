import React, { useEffect, useRef, useState } from 'react';
import { api } from '../services/api';
import type {
  AudioSeparateTask,
  MediaAsset,
  SfxPresetId,
  TimelineClip,
  TrackKind,
} from '../types';
import { formatTimecode } from '../utils/formatters';
import { Switch } from './Switch';

interface VoiceAudioPanelProps {
  mediaAssets: MediaAsset[];
  selectedClip: TimelineClip | null;
  selectedBinAssetId: string | null;
  playhead: number;
  audioSepTasks: AudioSeparateTask[];
  onAudioSepTaskUpsert: (task: AudioSeparateTask) => void;
  onVoiceoverRecorded: (asset: MediaAsset, startTimelineSec: number) => void;
  onSfxGenerated?: (asset: MediaAsset, startTimelineSec: number) => void;
  onPlaceStemOnTrack: (assetId: string, track: TrackKind, alignToClip?: TimelineClip | null) => void;
  onSplitClipToStems: (clip: TimelineClip, vocalsAssetId: string, instAssetId: string) => void;
  onSetPlayingForDub: (playing: boolean) => void;
}

export const VoiceAudioPanel: React.FC<VoiceAudioPanelProps> = ({
  mediaAssets,
  selectedClip,
  selectedBinAssetId,
  playhead,
  audioSepTasks,
  onAudioSepTaskUpsert,
  onVoiceoverRecorded,
  onSfxGenerated,
  onPlaceStemOnTrack,
  onSplitClipToStems,
  onSetPlayingForDub,
}) => {
  const [isRecording, setIsRecording] = useState(false);
  const [dubPlayback, setDubPlayback] = useState(true);
  const [recordElapsed, setRecordElapsed] = useState(0);
  const [inputLevel, setInputLevel] = useState(0);
  const [uploadingVo, setUploadingVo] = useState(false);
  const [voError, setVoError] = useState<string | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const recordStartTimelineRef = useRef<number>(0);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const levelRafRef = useRef<number>(0);
  const timerRef = useRef<number>(0);
  const streamRef = useRef<MediaStream | null>(null);

  const audibleAssets = mediaAssets.filter(
    (a) => a.has_audio && (a.media_type === 'video' || a.media_type === 'audio')
  );
  const [targetAssetId, setTargetAssetId] = useState<string>('');
  const [startingSep, setStartingSep] = useState(false);
  const [sepError, setSepError] = useState<string | null>(null);
  const [generatingSfx, setGeneratingSfx] = useState<SfxPresetId | null>(null);

  const handleGenerateSfx = async (preset: SfxPresetId, dur = 1.8) => {
    setGeneratingSfx(preset);
    setVoError(null);
    try {
      const asset = await api.generateStudioSfx(preset, dur);
      if (onSfxGenerated) {
        onSfxGenerated(asset, playhead);
      } else {
        onVoiceoverRecorded(asset, playhead);
      }
    } catch (err) {
      setVoError(err instanceof Error ? err.message : 'Failed to synthesize SFX');
    } finally {
      setGeneratingSfx(null);
    }
  };

  useEffect(() => {
    if (selectedClip && audibleAssets.some((a) => a.id === selectedClip.asset_id)) {
      setTargetAssetId(selectedClip.asset_id);
    } else if (selectedBinAssetId && audibleAssets.some((a) => a.id === selectedBinAssetId)) {
      setTargetAssetId(selectedBinAssetId);
    } else if (!targetAssetId && audibleAssets[0]) {
      setTargetAssetId(audibleAssets[0].id);
    }
  }, [audibleAssets, selectedBinAssetId, selectedClip, targetAssetId]);

  const cleanupRecordingResources = () => {
    if (levelRafRef.current) cancelAnimationFrame(levelRafRef.current);
    if (timerRef.current) window.clearInterval(timerRef.current);
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setInputLevel(0);
  };

  useEffect(() => {
    return () => {
      cleanupRecordingResources();
    };
  }, []);

  const handleStartRecording = async () => {
    setVoError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      streamRef.current = stream;

      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : '';
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);

      chunksRef.current = [];
      recordStartTimelineRef.current = playhead;
      setRecordElapsed(0);

      const audioCtx = new AudioContext();
      audioCtxRef.current = audioCtx;
      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      const dataArray = new Uint8Array(analyser.frequencyBinCount);

      const pollLevel = () => {
        analyser.getByteTimeDomainData(dataArray);
        let peak = 0;
        for (let i = 0; i < dataArray.length; i++) {
          const amp = Math.abs(dataArray[i] - 128) / 128;
          if (amp > peak) peak = amp;
        }
        setInputLevel(Math.min(100, Math.round(peak * 145)));
        levelRafRef.current = requestAnimationFrame(pollLevel);
      };
      levelRafRef.current = requestAnimationFrame(pollLevel);

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) {
          chunksRef.current.push(e.data);
        }
      };

      recorder.onstop = async () => {
        onSetPlayingForDub(false);
        cleanupRecordingResources();
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        if (blob.size < 64) return;

        setUploadingVo(true);
        try {
          const asset = await api.uploadVoiceoverBlob(blob, '.webm');
          onVoiceoverRecorded(asset, recordStartTimelineRef.current);
        } catch (err) {
          setVoError(err instanceof Error ? err.message : 'Failed to save voiceover recording');
        } finally {
          setUploadingVo(false);
        }
      };

      recorderRef.current = recorder;
      recorder.start(200);
      setIsRecording(true);
      if (dubPlayback) {
        onSetPlayingForDub(true);
      }

      const startedAt = performance.now();
      timerRef.current = window.setInterval(() => {
        setRecordElapsed((performance.now() - startedAt) / 1000);
      }, 80);
    } catch (err) {
      cleanupRecordingResources();
      setVoError(
        err instanceof Error
          ? err.message
          : 'Microphone access unavailable. Check system input permissions.'
      );
    }
  };

  const handleStopRecording = () => {
    setIsRecording(false);
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
    } else {
      cleanupRecordingResources();
    }
  };

  const handleStartSeparation = async () => {
    if (!targetAssetId) return;
    setStartingSep(true);
    setSepError(null);
    try {
      const task = await api.startAudioSeparation(targetAssetId, 'htdemucs');
      onAudioSepTaskUpsert(task);
    } catch (err) {
      setSepError(err instanceof Error ? err.message : 'Failed to start Demucs separation');
    } finally {
      setStartingSep(false);
    }
  };

  return (
    <div className="space-y-5 text-xs">
      {/* 1. Microphone Voiceover Recorder */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <span style={{ color: 'var(--oc-muted)' }} className="font-medium">
            Voiceover Capture
          </span>
          <span style={{ color: 'var(--oc-subtle)' }} className="text-[11px] font-mono tabular-nums">
            VO @ {formatTimecode(isRecording ? recordStartTimelineRef.current : playhead)}
          </span>
        </div>

        <div className="oc-card rounded-lg p-3 space-y-3">
          <div>
            <div
              style={{ color: 'var(--oc-muted)' }}
              className="flex items-center justify-between text-[11px] mb-1 tabular-nums"
            >
              <span>{isRecording ? 'Recording live' : 'Input meter'}</span>
              <span className="font-mono">
                {isRecording ? formatTimecode(recordElapsed) : `${inputLevel}%`}
              </span>
            </div>
            <div
              style={{ backgroundColor: 'var(--oc-input)' }}
              className="h-1.5 w-full rounded-full overflow-hidden"
            >
              <div
                className={`h-full transition-all duration-75 rounded-full ${
                  inputLevel > 85
                    ? 'bg-rose-500'
                    : inputLevel > 55
                      ? 'bg-amber-400'
                      : 'bg-emerald-500'
                }`}
                style={{ width: `${inputLevel}%` }}
              />
            </div>
          </div>

          <Switch
            checked={dubPlayback}
            onChange={setDubPlayback}
            disabled={isRecording}
            label="Play sequence while recording"
          />

          {isRecording ? (
            <button
              type="button"
              onClick={handleStopRecording}
              className="w-full h-8 rounded-md text-xs font-semibold border border-rose-500/45 bg-rose-500/20 text-rose-200 hover:bg-rose-500/30"
            >
              Stop & Place on VO
            </button>
          ) : (
            <button
              type="button"
              disabled={uploadingVo}
              onClick={handleStartRecording}
              className="w-full h-8 rounded-md text-xs font-semibold oc-btn-primary disabled:opacity-35"
            >
              {uploadingVo ? 'Saving WAV...' : 'Record Voiceover'}
            </button>
          )}

          {voError && (
            <div className="p-2 rounded border border-rose-500/25 bg-rose-500/10 text-[11px] text-rose-300 break-words">
              {voError}
            </div>
          )}
        </div>
      </div>

      {/* 2. Procedural Studio Foley & SFX Generator */}
      <div style={{ borderTop: '1px solid var(--oc-border)' }} className="pt-4 space-y-2.5">
        <div className="flex items-center justify-between">
          <span style={{ color: 'var(--oc-muted)' }} className="font-medium">
            Studio SFX Generator
          </span>
          <span style={{ color: 'var(--oc-subtle)' }} className="text-[10.5px] font-mono">
            48kHz Stereo WAV → A1
          </span>
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          {(
            [
              { id: 'whoosh_transition', label: 'Whoosh Sweep', dur: 1.2 },
              { id: 'cinematic_boom', label: 'Cinema Boom', dur: 2.2 },
              { id: 'cyber_riser', label: 'Cyber Riser', dur: 2.4 },
              { id: 'censor_beep', label: '1kHz Censor', dur: 0.9 },
              { id: 'lofi_vinyl', label: 'Lo-Fi Vinyl', dur: 4.0 },
              { id: 'glass_chime', label: 'Crystal Chime', dur: 1.8 },
            ] as Array<{ id: SfxPresetId; label: string; dur: number }>
          ).map((sfx) => (
            <button
              key={sfx.id}
              type="button"
              disabled={generatingSfx !== null}
              onClick={() => handleGenerateSfx(sfx.id, sfx.dur)}
              className="h-7 px-2.5 rounded-md text-[11px] font-medium text-left oc-btn-secondary disabled:opacity-40 truncate"
            >
              {generatingSfx === sfx.id ? 'Synthesizing...' : `+ ${sfx.label}`}
            </button>
          ))}
        </div>
      </div>

      {/* 3. Local AI Stem Isolation (Demucs) */}
      <div style={{ borderTop: '1px solid var(--oc-border)' }} className="pt-4 space-y-3">
        <div className="flex items-center justify-between">
          <span style={{ color: 'var(--oc-muted)' }} className="font-medium">
            Stem Isolation (Demucs)
          </span>
        </div>

        <p style={{ color: 'var(--oc-muted)' }} className="text-[11.5px] leading-relaxed">
          Split vocals and background music into separate local WAV tracks.
        </p>

        <select
          value={targetAssetId}
          onChange={(e) => setTargetAssetId(e.target.value)}
          className="w-full h-8 px-2.5 rounded-md text-xs oc-input"
        >
          {audibleAssets.length === 0 ? (
            <option value="">No audible media in Bin</option>
          ) : (
            audibleAssets.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))
          )}
        </select>

        <button
          type="button"
          disabled={!targetAssetId || startingSep}
          onClick={handleStartSeparation}
          className="w-full h-8 rounded-md text-xs font-medium oc-btn-secondary disabled:opacity-35"
        >
          {startingSep ? 'Starting Demucs...' : 'Separate Vocals & Music'}
        </button>

        {sepError && (
          <div className="p-2 rounded border border-rose-500/25 bg-rose-500/10 text-[11px] text-rose-300 break-words">
            {sepError}
          </div>
        )}

        {audioSepTasks.length > 0 && (
          <div className="space-y-2 pt-1">
            {audioSepTasks.slice(0, 4).map((task) => {
              const canReplaceSelectedClip =
                task.status === 'completed' &&
                task.vocals_asset_id &&
                task.instrumental_asset_id &&
                selectedClip &&
                selectedClip.asset_id === task.asset_id;

              return (
                <div key={task.task_id} className="oc-card rounded-lg p-2.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium truncate" title={task.source_name}>
                      {task.source_name}
                    </span>
                    <span className="text-[10.5px] font-mono tabular-nums shrink-0">
                      {task.progress.toFixed(0)}%
                    </span>
                  </div>

                  <div
                    style={{ backgroundColor: 'var(--oc-input)' }}
                    className="h-1 w-full rounded-full overflow-hidden"
                  >
                    <div
                      className="h-full transition-all duration-150 rounded-full"
                      style={{
                        width: `${Math.min(100, Math.max(0, task.progress))}%`,
                        backgroundColor:
                          task.status === 'completed'
                            ? '#10b981'
                            : task.status === 'error'
                              ? '#f43f5e'
                              : 'var(--oc-accent)',
                      }}
                    />
                  </div>

                  <div style={{ color: 'var(--oc-muted)' }} className="text-[11px]">
                    {task.error || task.stage_text}
                  </div>

                  {task.status === 'completed' &&
                    task.vocals_asset_id &&
                    task.instrumental_asset_id && (
                      <div className="pt-1 space-y-1.5">
                        <div className="grid grid-cols-2 gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              onPlaceStemOnTrack(task.vocals_asset_id!, 'voiceover', selectedClip)
                            }
                            className="h-6 px-2 rounded-md text-[11px] font-medium oc-btn-secondary"
                          >
                            + Vocals
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              onPlaceStemOnTrack(task.instrumental_asset_id!, 'audio', selectedClip)
                            }
                            className="h-6 px-2 rounded-md text-[11px] font-medium oc-btn-secondary"
                          >
                            + Music
                          </button>
                        </div>

                        {canReplaceSelectedClip && selectedClip && (
                          <button
                            type="button"
                            onClick={() =>
                              onSplitClipToStems(
                                selectedClip,
                                task.vocals_asset_id!,
                                task.instrumental_asset_id!
                              )
                            }
                            className="w-full h-6 px-2 rounded-md text-[11px] font-semibold oc-btn-primary"
                          >
                            Replace Clip Audio with Stems
                          </button>
                        )}
                      </div>
                    )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
