import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../services/api';
import type { DesktopCaptureSource, MediaAsset } from '../types';
import { formatBytes, formatDuration } from '../utils/formatters';
import { Switch } from './Switch';

type CaptureMode = 'screen' | 'screen_pip' | 'camera';
type PipCorner = 'br' | 'bl' | 'tr' | 'tl';

interface CaptureStudioViewProps {
  mediaAssets: MediaAsset[];
  onAssetsImported: (assets: MediaAsset[]) => void;
  onOpenInEditor: (assetId: string) => void;
  onSendToDj: (assetId: string) => void;
}

export const CaptureStudioView: React.FC<CaptureStudioViewProps> = ({
  mediaAssets,
  onAssetsImported,
  onOpenInEditor,
  onSendToDj,
}) => {
  const [captureMode, setCaptureMode] = useState<CaptureMode>('screen');
  const [pipCorner, setPipCorner] = useState<PipCorner>('br');
  const [includeMic, setIncludeMic] = useState<boolean>(true);
  const [includeSystemAudio, setIncludeSystemAudio] = useState<boolean>(true);
  const [useCountdown, setUseCountdown] = useState<boolean>(true);
  const [clipPrefix, setClipPrefix] = useState<string>('ScreenCapture');

  // Electron Native Monitor / Window Sources
  const [sources, setSources] = useState<DesktopCaptureSource[]>([]);
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(null);
  const [loadingSources, setLoadingSources] = useState<boolean>(false);

  // Live Preview & Recording State
  const [isPreviewActive, setIsPreviewActive] = useState<boolean>(false);
  const [countdownVal, setCountdownVal] = useState<number | null>(null);
  const [isRecording, setIsRecording] = useState<boolean>(false);
  const [isPaused, setIsPaused] = useState<boolean>(false);
  const [elapsedSec, setElapsedSec] = useState<number>(0);
  const [audioLevel, setAudioLevel] = useState<number>(0);
  const [finalizing, setFinalizing] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lastSavedAsset, setLastSavedAsset] = useState<MediaAsset | null>(null);

  const stageVideoRef = useRef<HTMLVideoElement | null>(null);
  const screenVideoHiddenRef = useRef<HTMLVideoElement | null>(null);
  const camVideoHiddenRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const activeStreamsRef = useRef<MediaStream[]>([]);
  const compositeStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const canvasRafRef = useRef<number | null>(null);
  const meterRafRef = useRef<number | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  const pipCornerRef = useRef<PipCorner>(pipCorner);
  pipCornerRef.current = pipCorner;

  const refreshDesktopSources = useCallback(async () => {
    if (!window.omnicutDesktop?.isElectron || !window.omnicutDesktop.listCaptureSources) return;
    setLoadingSources(true);
    try {
      const list = await window.omnicutDesktop.listCaptureSources();
      setSources(list);
      if (list.length > 0 && !selectedSourceId) {
        setSelectedSourceId(list[0].id);
        await window.omnicutDesktop.setPreferredCaptureSource?.(list[0].id);
      }
    } catch {
      // ignore
    } finally {
      setLoadingSources(false);
    }
  }, [selectedSourceId]);

  useEffect(() => {
    refreshDesktopSources();
  }, [refreshDesktopSources]);

  const stopAllStreams = useCallback(() => {
    if (canvasRafRef.current) {
      cancelAnimationFrame(canvasRafRef.current);
      canvasRafRef.current = null;
    }
    if (meterRafRef.current) {
      cancelAnimationFrame(meterRafRef.current);
      meterRafRef.current = null;
    }
    for (const s of activeStreamsRef.current) {
      s.getTracks().forEach((t) => t.stop());
    }
    activeStreamsRef.current = [];
    if (compositeStreamRef.current) {
      compositeStreamRef.current.getTracks().forEach((t) => t.stop());
      compositeStreamRef.current = null;
    }
    if (stageVideoRef.current) {
      stageVideoRef.current.srcObject = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
      analyserRef.current = null;
    }
    setAudioLevel(0);
    setIsPreviewActive(false);
  }, []);

  useEffect(() => {
    return () => {
      stopAllStreams();
    };
  }, [stopAllStreams]);

  useEffect(() => {
    if (!isRecording || isPaused) return;
    const timer = window.setInterval(() => setElapsedSec((s) => s + 1), 1000);
    return () => clearInterval(timer);
  }, [isPaused, isRecording]);

  // Arm & Preview Live Capture Stream (Screen, Screen + Webcam PiP, or Camera)
  const startLivePreview = async (): Promise<MediaStream | null> => {
    stopAllStreams();
    setErrorMsg(null);

    try {
      if (
        window.omnicutDesktop?.isElectron &&
        selectedSourceId &&
        window.omnicutDesktop.setPreferredCaptureSource
      ) {
        await window.omnicutDesktop.setPreferredCaptureSource(selectedSourceId);
      }

      let screenStream: MediaStream | null = null;
      let camStream: MediaStream | null = null;
      let micStream: MediaStream | null = null;

      if (captureMode === 'screen' || captureMode === 'screen_pip') {
        screenStream = await navigator.mediaDevices.getDisplayMedia({
          video: { frameRate: { ideal: 30, max: 60 } },
          audio: includeSystemAudio,
        });
        activeStreamsRef.current.push(screenStream);
      }

      if (captureMode === 'camera' || captureMode === 'screen_pip') {
        camStream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
        activeStreamsRef.current.push(camStream);
      }

      if (includeMic) {
        try {
          micStream = await navigator.mediaDevices.getUserMedia({
            video: false,
            audio: {
              echoCancellation: true,
              noiseSuppression: true,
            },
          });
          activeStreamsRef.current.push(micStream);
        } catch {
          // Continue cleanly if no microphone hardware is plugged in
        }
      }

      // Mix Desktop Loopback Audio + Microphone Audio via Web Audio API
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      audioCtxRef.current = ctx;
      const mixDest = ctx.createMediaStreamDestination();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyserRef.current = analyser;

      let connectedAudioCount = 0;
      if (screenStream && screenStream.getAudioTracks().length > 0) {
        const sysSrc = ctx.createMediaStreamSource(
          new MediaStream(screenStream.getAudioTracks())
        );
        sysSrc.connect(mixDest);
        sysSrc.connect(analyser);
        connectedAudioCount += 1;
      }
      if (micStream && micStream.getAudioTracks().length > 0) {
        const micSrc = ctx.createMediaStreamSource(new MediaStream(micStream.getAudioTracks()));
        micSrc.connect(mixDest);
        micSrc.connect(analyser);
        connectedAudioCount += 1;
      }

      if (connectedAudioCount > 0) {
        const dataBuf = new Uint8Array(128);
        const updateMeter = () => {
          if (!analyserRef.current) return;
          analyserRef.current.getByteTimeDomainData(dataBuf);
          let sum = 0;
          for (let i = 0; i < dataBuf.length; i++) {
            const v = (dataBuf[i] - 128) / 128;
            sum += v * v;
          }
          setAudioLevel(Math.min(1, Math.sqrt(sum / dataBuf.length) * 3.4));
          meterRafRef.current = requestAnimationFrame(updateMeter);
        };
        meterRafRef.current = requestAnimationFrame(updateMeter);
      }

      let finalVideoTrack: MediaStreamTrack;

      if (captureMode === 'screen_pip' && screenStream && camStream) {
        const sVid = screenVideoHiddenRef.current!;
        const cVid = camVideoHiddenRef.current!;
        sVid.srcObject = screenStream;
        cVid.srcObject = camStream;
        await Promise.all([sVid.play().catch(() => {}), cVid.play().catch(() => {})]);

        const canvas = canvasRef.current!;
        canvas.width = 1920;
        canvas.height = 1080;
        const c2d = canvas.getContext('2d')!;

        const drawFrame = () => {
          c2d.fillStyle = '#000000';
          c2d.fillRect(0, 0, 1920, 1080);

          if (sVid.readyState >= 2) {
            c2d.drawImage(sVid, 0, 0, 1920, 1080);
          }

          if (cVid.readyState >= 2) {
            const pw = 420;
            const ph = 236;
            const margin = 36;
            const corner = pipCornerRef.current;
            const px = corner === 'br' || corner === 'tr' ? 1920 - pw - margin : margin;
            const py = corner === 'br' || corner === 'bl' ? 1080 - ph - margin : margin;

            c2d.save();
            c2d.beginPath();
            c2d.roundRect(px, py, pw, ph, 14);
            c2d.clip();
            c2d.drawImage(cVid, px, py, pw, ph);
            c2d.restore();

            c2d.strokeStyle = 'rgba(255,255,255,0.65)';
            c2d.lineWidth = 3;
            c2d.beginPath();
            c2d.roundRect(px, py, pw, ph, 14);
            c2d.stroke();
          }

          canvasRafRef.current = requestAnimationFrame(drawFrame);
        };
        canvasRafRef.current = requestAnimationFrame(drawFrame);

        const canvasStream = canvas.captureStream(30);
        finalVideoTrack = canvasStream.getVideoTracks()[0];
      } else if (captureMode === 'camera' && camStream) {
        finalVideoTrack = camStream.getVideoTracks()[0];
      } else if (screenStream) {
        finalVideoTrack = screenStream.getVideoTracks()[0];
      } else {
        throw new Error('Could not initialize video capture source.');
      }

      const outTracks: MediaStreamTrack[] = [finalVideoTrack];
      if (connectedAudioCount > 0 && mixDest.stream.getAudioTracks()[0]) {
        outTracks.push(mixDest.stream.getAudioTracks()[0]);
      }

      const combined = new MediaStream(outTracks);
      compositeStreamRef.current = combined;

      if (stageVideoRef.current) {
        stageVideoRef.current.srcObject = combined;
        stageVideoRef.current.muted = true;
        stageVideoRef.current.play().catch(() => {});
      }

      setIsPreviewActive(true);
      return combined;
    } catch (err) {
      stopAllStreams();
      setErrorMsg(
        err instanceof Error ? err.message : 'Screen or camera permission was declined.'
      );
      return null;
    }
  };

  const beginMediaRecorder = (stream: MediaStream) => {
    chunksRef.current = [];
    const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9,opus')
      ? 'video/webm;codecs=vp9,opus'
      : MediaRecorder.isTypeSupported('video/webm;codecs=vp8,opus')
        ? 'video/webm;codecs=vp8,opus'
        : 'video/webm';

    const rec = new MediaRecorder(stream, {
      mimeType: mime,
      videoBitsPerSecond: 8_000_000,
    });

    rec.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
    };

    rec.onstop = async () => {
      setIsRecording(false);
      setIsPaused(false);
      stopAllStreams();
      if (!chunksRef.current.length) return;

      setFinalizing(true);
      try {
        const blob = new Blob(chunksRef.current, { type: mime });
        const mp4Asset = await api.uploadCaptureBlob(
          blob,
          clipPrefix.trim() || 'ScreenCapture',
          '.webm'
        );
        onAssetsImported([mp4Asset]);
        setLastSavedAsset(mp4Asset);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to encode MP4 capture');
      } finally {
        setFinalizing(false);
      }
    };

    recorderRef.current = rec;
    setElapsedSec(0);
    rec.start(400);
    setIsRecording(true);
    setIsPaused(false);
  };

  const handleStartRecordingClick = async () => {
    let stream = compositeStreamRef.current;
    if (!stream || !isPreviewActive) {
      stream = await startLivePreview();
      if (!stream) return;
    }

    if (useCountdown) {
      for (const count of [3, 2, 1]) {
        setCountdownVal(count);
        await new Promise((r) => setTimeout(r, 850));
      }
      setCountdownVal(null);
    }

    beginMediaRecorder(stream);
  };

  const handleTogglePause = () => {
    const rec = recorderRef.current;
    if (!rec) return;
    if (rec.state === 'recording') {
      rec.pause();
      setIsPaused(true);
    } else if (rec.state === 'paused') {
      rec.resume();
      setIsPaused(false);
    }
  };

  const handleStopRecording = () => {
    recorderRef.current?.stop();
  };

  const recentCaptures = mediaAssets.slice(0, 8);

  return (
    <div className="h-full grid grid-cols-1 lg:grid-cols-12 overflow-hidden">
      {/* Hidden Compositor Elements */}
      <video ref={screenVideoHiddenRef} muted playsInline className="hidden" />
      <video ref={camVideoHiddenRef} muted playsInline className="hidden" />
      <canvas ref={canvasRef} className="hidden" />

      {/* Left / Center Capture Monitor & Transport (8 cols) */}
      <section
        style={{ borderRight: '1px solid var(--oc-border)' }}
        className="lg:col-span-8 flex flex-col min-h-0 overflow-hidden bg-[#07080b]"
      >
        {/* Header Bar */}
        <div
          style={{
            backgroundColor: 'var(--oc-surface)',
            borderBottom: '1px solid var(--oc-border)',
          }}
          className="h-11 px-4 flex items-center justify-between gap-3 shrink-0"
        >
          <div className="flex items-center gap-3">
            <span className="text-xs font-semibold">Capture Place · Screen & Camera Studio</span>
            {isRecording && (
              <span className="px-2 py-0.5 rounded bg-rose-500/20 text-rose-400 text-[11px] font-mono font-bold">
                {isPaused ? 'PAUSED' : 'REC'} · {formatDuration(elapsedSec)}
              </span>
            )}
          </div>

          <div className="oc-segmented">
            {(
              [
                { id: 'screen', label: 'Screen' },
                { id: 'screen_pip', label: 'Screen + Cam PiP' },
                { id: 'camera', label: 'Camera Only' },
              ] as Array<{ id: CaptureMode; label: string }>
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                disabled={isRecording}
                data-active={captureMode === m.id}
                onClick={() => {
                  setCaptureMode(m.id);
                  if (isPreviewActive) stopAllStreams();
                }}
                className="oc-segmented-item h-7 px-3 text-[11.5px] disabled:opacity-45"
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>

        {/* Live Video Stage */}
        <div className="flex-1 min-h-0 flex items-center justify-center p-5 relative overflow-hidden">
          <div className="w-full max-h-full aspect-video rounded-lg border border-white/[0.08] bg-black relative overflow-hidden flex items-center justify-center shadow-2xl">
            <video
              ref={stageVideoRef}
              playsInline
              muted
              className={`w-full h-full object-contain ${isPreviewActive ? 'block' : 'hidden'}`}
            />

            {!isPreviewActive && !finalizing && (
              <div className="text-center px-6 space-y-2">
                <div className="text-xs font-medium text-neutral-300">
                  {captureMode === 'screen_pip'
                    ? '1080p Screen + Rounded Facecam PiP Compositor Ready'
                    : captureMode === 'camera'
                      ? 'Camera & Microphone Capture Ready'
                      : 'Desktop Screen & System Audio Capture Ready'}
                </div>
                <p className="text-[11px] text-neutral-500 max-w-sm">
                  Click Preview Stream to check framing and audio levels, or press Start Recording
                  below.
                </p>
              </div>
            )}

            {finalizing && (
              <div className="text-center space-y-1.5">
                <div className="text-xs font-mono font-semibold text-cyan-400">
                  Encoding Faststart H.264 MP4 via FFmpeg...
                </div>
                <div className="text-[11px] text-neutral-400">
                  Registering recording into your project Media Bin
                </div>
              </div>
            )}

            {countdownVal !== null && (
              <div className="absolute inset-0 bg-black/75 flex items-center justify-center z-30">
                <span className="text-5xl font-mono font-bold text-white">{countdownVal}</span>
              </div>
            )}
          </div>
        </div>

        {/* Bottom Audio Meter & Transport Bar */}
        <div
          style={{
            backgroundColor: 'var(--oc-surface)',
            borderTop: '1px solid var(--oc-border)',
          }}
          className="h-14 px-5 flex items-center justify-between gap-4 shrink-0"
        >
          {/* Live Input Audio Meter */}
          <div className="flex items-center gap-2.5 min-w-[180px]">
            <span style={{ color: 'var(--oc-muted)' }} className="text-[11px] font-mono">
              AUDIO IN
            </span>
            <div
              style={{
                backgroundColor: 'var(--oc-input)',
                border: '1px solid var(--oc-border)',
              }}
              className="w-32 h-2.5 rounded-full overflow-hidden p-[1px]"
            >
              <div
                style={{
                  width: `${Math.round(audioLevel * 100)}%`,
                  backgroundColor:
                    audioLevel > 0.85 ? '#f43f5e' : audioLevel > 0.6 ? '#f59e0b' : '#10b981',
                }}
                className="h-full rounded-full transition-all duration-75"
              />
            </div>
          </div>

          {/* Recording Controls */}
          <div className="flex items-center gap-2.5">
            {!isRecording ? (
              <>
                <button
                  type="button"
                  disabled={finalizing}
                  onClick={() => (isPreviewActive ? stopAllStreams() : startLivePreview())}
                  className="h-8 px-3.5 rounded-md text-xs font-medium oc-btn-secondary"
                >
                  {isPreviewActive ? 'Stop Preview' : 'Preview Stream'}
                </button>
                <button
                  type="button"
                  disabled={finalizing || countdownVal !== null}
                  onClick={handleStartRecordingClick}
                  className="h-8 px-5 rounded-md text-xs font-semibold oc-btn-primary disabled:opacity-40"
                >
                  Start Recording
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={handleTogglePause}
                  className="h-8 px-3.5 rounded-md text-xs font-medium oc-btn-secondary"
                >
                  {isPaused ? 'Resume' : 'Pause'}
                </button>
                <button
                  type="button"
                  onClick={handleStopRecording}
                  className="h-8 px-5 rounded-md text-xs font-semibold bg-rose-500 text-white hover:bg-rose-600"
                >
                  Stop & Save MP4
                </button>
              </>
            )}
          </div>
        </div>
      </section>

      {/* Right Pane: Capture Configuration, Source Picker & Saved Recordings (4 cols) */}
      <section className="lg:col-span-4 flex flex-col overflow-y-auto p-5 gap-5">
        {errorMsg && (
          <div className="px-3.5 py-2.5 rounded-lg border border-rose-500/25 bg-rose-500/10 text-xs text-rose-300">
            {errorMsg}
          </div>
        )}

        {lastSavedAsset && (
          <div className="oc-panel rounded-lg p-3.5 space-y-2.5 border-emerald-500/35">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-emerald-400">Capture Saved to Bin</span>
              <span style={{ color: 'var(--oc-muted)' }} className="text-[11px] font-mono">
                {formatBytes(lastSavedAsset.size_bytes)}
              </span>
            </div>
            <p className="text-xs truncate font-medium">{lastSavedAsset.name}</p>
            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                onClick={() => onOpenInEditor(lastSavedAsset.id)}
                className="h-7 rounded-md text-[11px] font-semibold oc-btn-primary"
              >
                Edit in Editor Place
              </button>
              <button
                type="button"
                onClick={() => onSendToDj(lastSavedAsset.id)}
                className="h-7 rounded-md text-[11px] font-medium oc-btn-secondary"
              >
                Send to DJ Place
              </button>
            </div>
          </div>
        )}

        {/* Electron Native Screen / Window Source Selector */}
        {window.omnicutDesktop?.isElectron &&
          (captureMode === 'screen' || captureMode === 'screen_pip') && (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold">Display / Window Source</span>
                <button
                  type="button"
                  disabled={loadingSources || isRecording}
                  onClick={refreshDesktopSources}
                  className="text-[11px] oc-btn-ghost px-2 py-0.5 rounded"
                >
                  {loadingSources ? 'Scanning...' : 'Refresh'}
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2 max-h-48 overflow-y-auto pr-0.5">
                {sources.map((src) => {
                  const active = src.id === selectedSourceId;
                  return (
                    <button
                      key={src.id}
                      type="button"
                      disabled={isRecording}
                      onClick={async () => {
                        setSelectedSourceId(src.id);
                        await window.omnicutDesktop?.setPreferredCaptureSource?.(src.id);
                      }}
                      style={{
                        borderColor: active ? 'var(--oc-accent)' : 'var(--oc-border)',
                        backgroundColor: active ? 'var(--oc-accent-soft)' : 'var(--oc-surface)',
                      }}
                      className="p-1.5 rounded-md border text-left transition-colors"
                    >
                      {src.thumbnailDataUrl && (
                        <img
                          src={src.thumbnailDataUrl}
                          alt={src.name}
                          className="w-full aspect-video object-cover rounded-[3px] bg-black mb-1"
                        />
                      )}
                      <div className="text-[10.5px] font-medium truncate">{src.name}</div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

        {/* Recording Settings Sheet */}
        <div className="oc-panel rounded-lg divide-y" style={{ borderColor: 'var(--oc-border)' }}>
          <div
            style={{ borderColor: 'var(--oc-border)' }}
            className="px-3.5 py-3 flex items-center justify-between gap-3"
          >
            <span className="text-xs font-medium">Filename Prefix</span>
            <input
              type="text"
              value={clipPrefix}
              disabled={isRecording}
              onChange={(e) => setClipPrefix(e.target.value)}
              className="w-36 h-7 px-2 rounded-md text-xs font-mono oc-input"
            />
          </div>

          {captureMode === 'screen_pip' && (
            <div
              style={{ borderColor: 'var(--oc-border)' }}
              className="px-3.5 py-3 flex items-center justify-between gap-2"
            >
              <span className="text-xs font-medium">Facecam Corner</span>
              <div className="oc-segmented">
                {(
                  [
                    { id: 'tl', label: 'TL' },
                    { id: 'tr', label: 'TR' },
                    { id: 'bl', label: 'BL' },
                    { id: 'br', label: 'BR' },
                  ] as const
                ).map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    data-active={pipCorner === c.id}
                    onClick={() => setPipCorner(c.id)}
                    className="oc-segmented-item h-6 px-2 font-mono text-[10.5px]"
                  >
                    {c.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {captureMode !== 'camera' && (
            <div style={{ borderColor: 'var(--oc-border)' }} className="px-3.5 py-3">
              <Switch
                checked={includeSystemAudio}
                disabled={isRecording}
                onChange={setIncludeSystemAudio}
                label="Capture Windows system audio"
                description="Loopback desktop sound from games, browser, or apps"
              />
            </div>
          )}

          <div style={{ borderColor: 'var(--oc-border)' }} className="px-3.5 py-3">
            <Switch
              checked={includeMic}
              disabled={isRecording}
              onChange={setIncludeMic}
              label="Capture microphone narration"
              description="Mix voice commentary into the recorded MP4"
            />
          </div>

          <div style={{ borderColor: 'var(--oc-border)' }} className="px-3.5 py-3">
            <Switch
              checked={useCountdown}
              disabled={isRecording}
              onChange={setUseCountdown}
              label="3-second start countdown"
            />
          </div>
        </div>

        {/* Recent Media Bin Items Quick Jump */}
        {recentCaptures.length > 0 && (
          <div className="space-y-2">
            <span style={{ color: 'var(--oc-muted)' }} className="text-[11px] font-medium">
              Recent Media Bin Assets
            </span>
            <div className="space-y-1">
              {recentCaptures.map((a) => (
                <div
                  key={a.id}
                  className="oc-panel rounded-md px-3 py-2 flex items-center justify-between gap-2 text-xs"
                >
                  <span className="truncate font-medium">{a.name}</span>
                  <button
                    type="button"
                    onClick={() => onOpenInEditor(a.id)}
                    className="h-6 px-2 rounded text-[10.5px] oc-btn-secondary shrink-0"
                  >
                    Editor →
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
