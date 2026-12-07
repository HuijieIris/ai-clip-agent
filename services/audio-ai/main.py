import os
from pathlib import Path
from threading import Lock

from fastapi import FastAPI, HTTPException, Response
from pydantic import BaseModel, Field, FiniteFloat

from analysis import analyze, decode, embed
from index import search, update

app = FastAPI()
audio_lock = Lock()
root = Path(os.getenv("MUSIC_MEDIA_DIR", str(
    Path(__file__).resolve().parents[2] / "apps/server/data/uploads"
))).resolve()


class AudioRequest(BaseModel):
    file_path: str


class TextRequest(BaseModel):
    text: str = Field(min_length=1, max_length=500)


class IndexRequest(BaseModel):
    embedding: list[FiniteFloat] = Field(min_length=1, max_length=4096)
    model_id: str = Field(min_length=1, max_length=200)


def audio_path(request):
    path = Path(request.file_path).resolve()
    if not path.is_relative_to(root) or not path.is_file():
        raise HTTPException(400, "Audio must be a file inside MUSIC_MEDIA_DIR")
    return path


@app.post("/analyze")
def analyze_audio(request: AudioRequest):
    path = audio_path(request)
    try:
        with audio_lock:
            return analyze(path)
    except Exception as error:
        raise HTTPException(422, "Audio analysis failed") from error


def embedding_response(**kwargs):
    if not os.getenv("CLAP_MODEL_PATH"):
        raise HTTPException(503, "Local CLAP model unavailable")
    try:
        vectors, model_id = embed(**kwargs)
        vector = vectors[0].tolist()
        return dict(embedding=vector, dimension=len(vector), model_id=model_id)
    except Exception as error:
        raise HTTPException(503, "Local CLAP model unavailable or inference failed") from error


@app.post("/embed/audio")
def embed_audio(request: AudioRequest):
    path = audio_path(request)
    if not os.getenv("CLAP_MODEL_PATH"):
        raise HTTPException(503, "Local CLAP model unavailable")
    with audio_lock:
        try:
            audio = decode(path, 48000)
        except Exception as error:
            raise HTTPException(422, "Audio decoding failed") from error
        middle = max(0, (len(audio) - 480000) // 2)
        return embedding_response(audio=audio[middle:middle + 480000])


@app.post("/embed/text")
def embed_text(request: TextRequest):
    with audio_lock:
        return embedding_response(texts=[request.text])


@app.put("/index/tracks/{track_id}")
def index_track(track_id: str, request: IndexRequest):
    try:
        return {"indexed_at": update(track_id, request.embedding, request.model_id)}
    except ValueError as error:
        raise HTTPException(409, str(error)) from error


@app.delete("/index/tracks/{track_id}", status_code=204)
def delete_track(track_id: str):
    update(track_id)
    return Response(status_code=204)


class SearchRequest(IndexRequest):
    limit: int = Field(default=20, ge=1, le=20)


@app.post("/index/search")
def search_index(request: SearchRequest):
    try:
        return search(request.embedding, request.model_id, request.limit)
    except ValueError as error:
        raise HTTPException(409, str(error)) from error
