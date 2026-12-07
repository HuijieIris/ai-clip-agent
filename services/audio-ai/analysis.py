import logging
import os
import subprocess
from functools import lru_cache
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np


def decode(path: Path, rate: int) -> np.ndarray:
    result = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", str(path), "-map", "0:a:0", "-t", "600",
         "-ac", "1", "-ar", str(rate), "-f", "f32le", "pipe:1"],
        capture_output=True, timeout=60, check=True,
    )
    audio = np.frombuffer(result.stdout, dtype="<f4").copy()
    if not len(audio) or not np.isfinite(audio).all():
        raise ValueError("Invalid audio samples")
    return audio


@lru_cache(maxsize=1)
def clap():
    from transformers import ClapModel, ClapProcessor

    path = Path(os.environ["CLAP_MODEL_PATH"]).resolve(strict=True)
    if not path.is_dir():
        raise ValueError("CLAP_MODEL_PATH must be a local Transformers model directory")
    model_id = os.environ["CLAP_MODEL_ID"]
    return (
        ClapModel.from_pretrained(path, local_files_only=True).eval(),
        ClapProcessor.from_pretrained(path, local_files_only=True),
        model_id,
    )


def embed(*, audio: np.ndarray | None = None, texts: list[str] | None = None):
    import torch

    model, processor, model_id = clap()
    with torch.inference_mode():
        if audio is not None:
            inputs = processor(audios=audio, sampling_rate=48000, return_tensors="pt")
            features = model.get_audio_features(**inputs)
        else:
            inputs = processor(text=texts, padding=True, truncation=True, return_tensors="pt")
            features = model.get_text_features(**inputs)
        vectors = torch.nn.functional.normalize(features, dim=-1).cpu().numpy()
    if not np.isfinite(vectors).all() or np.any(np.linalg.norm(vectors, axis=-1) < 1e-8):
        raise ValueError("Invalid CLAP embedding")
    return vectors, model_id


MOODS = ["calm", "tense", "uplifting", "reflective", "energetic", "dark"]
GENRES = ["electronic", "ambient", "lo-fi", "cinematic", "jazz", "rock", "classical"]


def tags(path: Path):
    if not os.getenv("CLAP_MODEL_PATH"):
        return [], []
    audio = decode(path, 48000)
    middle = max(0, (len(audio) - 480000) // 2)
    vectors, _ = embed(audio=audio[middle:middle + 480000])

    def best(labels, kind):
        references, _ = embed(texts=[f"{label} {kind} music" for label in labels])
        return [labels[int(np.argmax(references @ vectors[0]))]]

    return best(MOODS, "mood"), best(GENRES, "style")


def analyze(path: Path):
    audio = decode(path, 44100)
    duration = float(subprocess.check_output(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration",
         "-of", "default=nk=1:nw=1", str(path)], timeout=15,
    ))
    if not np.isfinite(duration) or duration <= 0:
        raise ValueError("Invalid audio duration")
    bpm = key = None
    if np.any(audio):
        try:
            import essentia.standard as es

            tempo, _, confidence, _, _ = es.RhythmExtractor2013()(audio)
            if confidence > 0:
                bpm = float(tempo)
            note, scale, strength = es.KeyExtractor()(audio)
            if strength > 0:
                key = f"{note} {scale}"
        except (ImportError, RuntimeError, ValueError):
            pass
        if bpm is None:
            try:
                import librosa

                tempo, _ = librosa.beat.beat_track(y=audio, sr=44100)
                bpm = float(np.asarray(tempo).reshape(-1)[0]) or None
            except (ImportError, RuntimeError, ValueError):
                pass
    # RMS at the same 512-sample hop used for the energy window.
    padded = np.pad(audio, (1024, 1024))
    windows = np.lib.stride_tricks.sliding_window_view(padded, 2048)[::512]
    rms = np.sqrt(np.einsum("ij,ij->i", windows, windows) / windows.shape[1])
    length = min(15, duration, len(audio) / 44100)
    frames = max(1, min(len(rms), round(length * 44100 / 512)))
    start = min(max(0, len(audio) / 44100 - length),
                int(np.argmax(np.convolve(rms, np.ones(frames), mode="valid"))) * 512 / 44100)
    method = "energy_peak"
    # The chorus algorithm allocates a quadratic similarity matrix.
    if 30 <= duration <= 180:
        try:
            from pychorus import find_and_output_chorus

            with TemporaryDirectory() as folder:
                detected = find_and_output_chorus(str(path), str(Path(folder) / "chorus.wav"), 15)
            if detected is not None and 0 <= detected <= duration - length:
                start, method = float(detected), "pychorus"
        except Exception:
            pass
    try:
        mood, genre = tags(path)
    except Exception:
        logging.getLogger(__name__).warning('CLAP tags unavailable; returning basic audio features', exc_info=True)
        mood, genre = [], []
    return dict(duration_sec=duration, bpm=bpm, key=key,
                energy=float(np.clip(np.mean(rms), 0, 1)), mood=mood, genre=genre,
                chorus_start_sec=start, chorus_end_sec=start + length, chorus_method=method)
