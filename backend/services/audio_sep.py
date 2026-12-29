"""Local Demucs AI vocal & instrumental audio separation service."""

from __future__ import annotations

import importlib.util
import logging
import os
import subprocess
import threading
import time
import uuid
import wave
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from core.config import MEDIA_BIN_DIR, TEMP_DIR, ensure_workspace_dirs, resolve_ffmpeg_binaries
from core.ws_manager import ws_manager
from models.schemas import AudioSeparateRequest, AudioSeparateTaskState
from services.media_bin import media_bin_service

logger = logging.getLogger("omnicut.audio_sep")


def _read_wav_float32(wav_path: Path):
    """Read a 16-bit PCM WAV file into a numpy float32 array shaped (channels, samples)."""
    import numpy as np  # type: ignore

    with wave.open(str(wav_path), "rb") as wf:
        channels = wf.getnchannels()
        sample_rate = wf.getframerate()
        n_frames = wf.getnframes()
        raw_bytes = wf.readframes(n_frames)

    pcm = np.frombuffer(raw_bytes, dtype=np.int16).astype(np.float32) / 32768.0
    if channels > 1:
        pcm = pcm.reshape(-1, channels).T
    else:
        pcm = np.stack([pcm, pcm], axis=0)
    return pcm, sample_rate


def _write_wav_int16(wav_path: Path, audio_ch_samples, sample_rate: int) -> None:
    """Write a (channels, samples) float32 numpy array to a 16-bit PCM stereo WAV file."""
    import numpy as np  # type: ignore

    clipped = np.clip(audio_ch_samples, -1.0, 1.0)
    pcm16 = (clipped.T * 32767.0).astype(np.int16)
    channels = pcm16.shape[1] if pcm16.ndim == 2 else 1

    wav_path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(wav_path), "wb") as wf:
        wf.setnchannels(channels)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm16.tobytes())


class AudioSeparatorService:
    def __init__(self) -> None:
        ensure_workspace_dirs()
        self._lock = threading.RLock()
        self._executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="demucs_worker")
        self._tasks: Dict[str, AudioSeparateTaskState] = {}
        self._stems_dir = MEDIA_BIN_DIR / "stems"
        self._stems_dir.mkdir(parents=True, exist_ok=True)
        self._cached_models: Dict[str, Tuple[object, str]] = {}

    def is_available(self) -> bool:
        return importlib.util.find_spec("demucs") is not None

    def list_tasks(self) -> List[AudioSeparateTaskState]:
        with self._lock:
            return sorted(self._tasks.values(), key=lambda t: t.created_at, reverse=True)

    def _emit_task(self, task: AudioSeparateTaskState, *, force: bool = False) -> None:
        ws_manager.broadcast_from_thread(
            {"type": "audio_sep_task", "task": task.model_dump()},
            throttle_key=f"sep_{task.task_id}",
            force=force,
        )

    def _get_demucs_model(self, model_name: str) -> Tuple[object, str]:
        if model_name in self._cached_models:
            return self._cached_models[model_name]

        import torch  # type: ignore
        from demucs.pretrained import get_model  # type: ignore

        device = "cuda" if torch.cuda.is_available() else "cpu"
        model = get_model(model_name)
        model.eval()
        model.to(device)
        self._cached_models[model_name] = (model, device)
        return model, device

    def start_separation(self, req: AudioSeparateRequest) -> AudioSeparateTaskState:
        if not self.is_available():
            raise RuntimeError("Demucs is not installed in the backend environment.")

        asset = media_bin_service.get_asset(req.asset_id)
        if not asset or not Path(asset.file_path).is_file():
            raise FileNotFoundError("Media asset not found in Media Bin.")
        if not asset.has_audio:
            raise ValueError("Selected media asset has no audio stream to separate.")

        task_id = uuid.uuid4().hex[:12]
        task = AudioSeparateTaskState(
            task_id=task_id,
            asset_id=asset.id,
            source_name=asset.name,
            status="queued",
            progress=0.0,
            stage_text="Queued for vocal/music isolation",
            created_at=time.time(),
        )
        with self._lock:
            self._tasks[task_id] = task

        self._emit_task(task, force=True)
        self._executor.submit(self._run_worker, task_id, req, asset.file_path, asset.name)
        return task

    def _run_worker(
        self,
        task_id: str,
        req: AudioSeparateRequest,
        source_path_str: str,
        source_name: str,
    ) -> None:
        with self._lock:
            task = self._tasks.get(task_id)
            if not task:
                return
            task.status = "processing"
            task.progress = 8.0
            task.stage_text = "Decoding stereo PCM via FFmpeg..."
            self._emit_task(task, force=True)

        ffmpeg_path, _ = resolve_ffmpeg_binaries()
        if not ffmpeg_path:
            task.status = "error"
            task.error = "FFmpeg binary not found."
            self._emit_task(task, force=True)
            return

        temp_wav = TEMP_DIR / f"demucs_in_{task_id}.wav"
        try:
            task.progress = 20.0
            task.stage_text = f"Loading Demucs ({req.model_name})..."
            self._emit_task(task, force=True)

            import numpy as np  # type: ignore
            import torch  # type: ignore
            from demucs.apply import apply_model  # type: ignore

            model, device = self._get_demucs_model(req.model_name)
            sample_rate = int(getattr(model, "samplerate", 44100))
            task.device = device

            proc = subprocess.run(
                [
                    ffmpeg_path,
                    "-y",
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-i",
                    source_path_str,
                    "-vn",
                    "-ac",
                    "2",
                    "-ar",
                    str(sample_rate),
                    "-c:a",
                    "pcm_s16le",
                    str(temp_wav),
                ],
                capture_output=True,
                text=True,
                creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
            )
            if proc.returncode != 0 or not temp_wav.is_file():
                raise RuntimeError(proc.stderr.strip() or "Failed to decode audio for Demucs.")

            task.progress = 38.0
            task.stage_text = f"Isolating vocals & music ({device.upper()})..."
            self._emit_task(task, force=True)

            pcm, sr = _read_wav_float32(temp_wav)
            wav_tensor = torch.from_numpy(pcm).to(device)

            # Normalize as recommended by Demucs apply_model convention
            ref = wav_tensor.mean(0)
            mean = ref.mean()
            std = ref.std() + 1e-8
            norm_wav = (wav_tensor - mean) / std

            with torch.no_grad():
                sources = apply_model(
                    model,
                    norm_wav[None],
                    device=device,
                    shifts=1,
                    split=True,
                    overlap=0.25,
                    progress=False,
                )[0]
                sources = sources * std + mean

            sources_np = sources.cpu().numpy()
            source_names: List[str] = list(getattr(model, "sources", ["drums", "bass", "other", "vocals"]))
            if "vocals" not in source_names:
                raise RuntimeError(f"Model {req.model_name} does not expose a 'vocals' stem.")

            v_idx = source_names.index("vocals")
            vocals_np = sources_np[v_idx]
            inst_indices = [i for i in range(len(source_names)) if i != v_idx]
            instrumental_np = np.sum(sources_np[inst_indices], axis=0)

            task.progress = 88.0
            task.stage_text = "Writing isolated WAV stems to Media Bin..."
            self._emit_task(task, force=True)

            stem_base = Path(source_name).stem[:80]
            short_tag = task_id[:6]
            vocals_file = self._stems_dir / f"{stem_base} [Vocals {short_tag}].wav"
            inst_file = self._stems_dir / f"{stem_base} [Instrumental {short_tag}].wav"

            _write_wav_int16(vocals_file, vocals_np, sr)
            _write_wav_int16(inst_file, instrumental_np, sr)

            vocals_asset = media_bin_service.register_file(
                vocals_file,
                name=f"{stem_base} [Vocals].wav",
            )
            inst_asset = media_bin_service.register_file(
                inst_file,
                name=f"{stem_base} [Instrumental].wav",
            )

            ws_manager.broadcast_from_thread(
                {"type": "media_bin_updated", "asset": vocals_asset.model_dump()},
                force=True,
            )
            ws_manager.broadcast_from_thread(
                {"type": "media_bin_updated", "asset": inst_asset.model_dump()},
                force=True,
            )

            task.vocals_asset_id = vocals_asset.id
            task.instrumental_asset_id = inst_asset.id
            task.progress = 100.0
            task.status = "completed"
            task.stage_text = "Vocals & Instrumental stems added to Media Bin"
            self._emit_task(task, force=True)

        except Exception as exc:
            logger.exception("Demucs task %s failed", task_id)
            task.status = "error"
            task.error = str(exc)[:400]
            task.stage_text = "Audio separation failed"
            self._emit_task(task, force=True)
        finally:
            if temp_wav.is_file():
                try:
                    temp_wav.unlink()
                except Exception:
                    pass


audio_sep_service = AudioSeparatorService()
