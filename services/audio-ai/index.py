import os
from datetime import datetime, timezone
from pathlib import Path
from tempfile import NamedTemporaryFile
from threading import Lock

import faiss
import numpy as np

LOCK = Lock()
INDEX_DIR = Path(os.getenv("MUSIC_INDEX_DIR", str(
    Path(__file__).resolve().parents[2] / "data/music_index"
)))


def update(track_id: str, embedding=None, model_id=None):
    with LOCK:
        file = INDEX_DIR / "tracks.npz"
        ids = []
        index = None
        if file.exists():
            with np.load(file, allow_pickle=False) as saved:
                index = faiss.deserialize_index(saved["index"])
                ids = saved["ids"].tolist()
                saved_model = str(saved["model_id"].item())
        if embedding is None and track_id not in ids:
            return
        if embedding is not None:
            vector = np.asarray([embedding], dtype=np.float32)
            norm = float(np.linalg.norm(vector))
            if not np.isfinite(norm) or norm < 1e-8:
                raise ValueError("Embedding must have a finite non-zero norm")
            if index is None or not ids:
                index = faiss.IndexFlatIP(vector.shape[1])
                saved_model = model_id
            if saved_model != model_id or index.d != vector.shape[1]:
                raise ValueError("CLAP model or dimension changed; rebuild index")
        if track_id in ids:
            index.remove_ids(np.array([ids.index(track_id)], dtype=np.int64))
            ids.remove(track_id)
        if embedding is not None:
            index.add(vector / norm)
            ids.append(track_id)
        INDEX_DIR.mkdir(parents=True, exist_ok=True)
        with NamedTemporaryFile(dir=INDEX_DIR, delete=False) as temporary:
            try:
                np.savez(temporary, index=faiss.serialize_index(index),
                         ids=np.asarray(ids, dtype=str), model_id=saved_model)
                temporary.flush()
                os.fsync(temporary.fileno())
                os.replace(temporary.name, file)
            finally:
                Path(temporary.name).unlink(missing_ok=True)
        return datetime.now(timezone.utc).isoformat()


def search(embedding, model_id: str, limit: int):
    with LOCK:
        file = INDEX_DIR / "tracks.npz"
        if not file.exists():
            return []
        with np.load(file, allow_pickle=False) as saved:
            index = faiss.deserialize_index(saved["index"])
            ids = saved["ids"].tolist()
            saved_model = str(saved["model_id"].item())
        if not ids:
            return []
        vector = np.asarray([embedding], dtype=np.float32)
        norm = float(np.linalg.norm(vector))
        if saved_model != model_id or index.d != vector.shape[1]:
            raise ValueError("CLAP model or dimension does not match index")
        if not np.isfinite(norm) or norm < 1e-8:
            raise ValueError("Embedding must have a finite non-zero norm")
        scores, positions = index.search(vector / norm, min(limit, len(ids)))
        return [{"id": ids[position], "similarity": float(score)}
                for score, position in zip(scores[0], positions[0]) if position >= 0]
