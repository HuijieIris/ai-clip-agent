import { createHash } from 'node:crypto'
import { existsSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, extname, join, resolve } from 'node:path'
import type { MusicCatalogMetadata, MusicCatalogTrack, MusicTrack } from '../../../../packages/shared/music'
import { probe } from '../ffmpeg'
import { Store, UPLOAD_DIR, uid } from '../store'
import { audioAI } from './audio-ai'

interface StoredTrack extends MusicTrack {
  metadata?: MusicCatalogMetadata
  file_path?: string
  removed?: boolean
}

export const library = new Store<StoredTrack>('music_library')
export const maxMusicBytes = 50 * 1024 * 1024
export const musicExtension = /\.(mp3|wav|m4a|aac|ogg|flac)$/i
const imports = new Map<string, Promise<MusicCatalogTrack>>()

export function catalogTrack(track: StoredTrack): MusicCatalogTrack {
  const { file_path, removed, metadata, ...publicTrack } = track
  return {
    ...publicTrack,
    metadata: metadata ?? {
      title: track.name, artist: null, source: track.id.startsWith('original_') ? 'builtin' : 'user',
      duration: track.duration, bpm: track.bpm || null, mood: [], genre: [], energy: null, key: null,
      chorus_start: null, chorus_end: null, chorus_method: null, hot_score: 0, trend_tags: [],
      analysis_status: 'pending', index_status: 'pending', indexed_at: null,
    },
  }
}

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const labels = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string').slice(0, 30) : []

function saveAnalysis(track: StoredTrack, metadata: MusicCatalogMetadata) {
  const latest = library.get(track.id)?.metadata
  if (latest) {
    metadata.hot_score = latest.hot_score
    metadata.trend_tags = latest.trend_tags
  }
  library.put(track)
}

async function enrich(track: StoredTrack, metadata: MusicCatalogMetadata, path: string) {
  if (!process.env.AUDIO_AI_URL) return
  if (metadata.analysis_status === 'pending' || (metadata.index_status === 'pending' && !metadata.mood.length && !metadata.genre.length)) {
    try {
      const result = await audioAI('/analyze', 'POST', { file_path: path }) as Record<string, unknown>
      if (!finite(result.duration_sec) || result.duration_sec <= 0 || !finite(result.energy) || result.energy < 0 || result.energy > 1)
        throw new Error('Invalid audio analysis')
      metadata.bpm = finite(result.bpm) && result.bpm > 0 ? result.bpm : null
      metadata.key = typeof result.key === 'string' ? result.key : null
      metadata.energy = result.energy
      metadata.mood = labels(result.mood)
      metadata.genre = labels(result.genre)
      if (finite(result.chorus_start_sec) && finite(result.chorus_end_sec)) {
        const start = Math.round(result.chorus_start_sec * 1000)
        const end = Math.min(track.duration, Math.round(result.chorus_end_sec * 1000))
        if (start >= 0 && end > start) {
          metadata.chorus_start = start
          metadata.chorus_end = end
          metadata.chorus_method = result.chorus_method === 'pychorus' || result.chorus_method === 'energy_peak'
            ? result.chorus_method : null
        }
      }
      track.bpm = metadata.bpm ?? 0
      track.mood = metadata.mood[0] ?? track.mood
      track.tags = metadata.genre
      metadata.analysis_status = 'ready'
      saveAnalysis(track, metadata)
    } catch {
      // Keep the audio playable and retry analysis on the next import.
    }
  }
  if (metadata.index_status !== 'ready') {
    try {
      const result = await audioAI('/embed/audio', 'POST', { file_path: path }) as Record<string, unknown>
      const { embedding, dimension, model_id } = result
      if (!Array.isArray(embedding) || !embedding.length || embedding.length > 4096 ||
          dimension !== embedding.length || !embedding.every(finite) ||
          typeof model_id !== 'string' || !model_id.trim()) throw new Error('Invalid embedding')
      const indexed = await audioAI(`/index/tracks/${track.id}`, 'PUT', { embedding, model_id }) as Record<string, unknown>
      if (typeof indexed.indexed_at !== 'string' || !Number.isFinite(Date.parse(indexed.indexed_at)))
        throw new Error('Index persistence not confirmed')
      metadata.indexed_at = indexed.indexed_at
      metadata.index_status = 'ready'
      saveAnalysis(track, metadata)
    } catch {
      // The legacy recommendation reads SQLite and does not depend on FAISS.
    }
  }
}

export function importTrack(
  name: string,
  audio: Uint8Array,
  source: MusicCatalogMetadata['source'],
  info: { title?: string; artist?: string; license?: string } = {},
): Promise<MusicCatalogTrack> {
  if (!audio.length || audio.length > maxMusicBytes || !musicExtension.test(name))
    return Promise.reject(new Error('请导入 50MB 以内的有效音频文件'))
  const id = 'music_' + createHash('sha256').update(audio).digest('hex')
  const existing = imports.get(id)
  if (existing) return existing
  const task = (async () => {
    let track = library.get(id)
    if (track?.removed) throw new Error('该曲目已从曲库移除')
    const path = track?.file_path ?? resolve(UPLOAD_DIR, id + extname(name).toLowerCase())
    if (!track || !existsSync(path)) {
      const temporary = join(UPLOAD_DIR, uid('music_tmp_') + extname(name).toLowerCase())
      try {
        writeFileSync(temporary, audio)
        const media = await probe(temporary)
        if (!media.hasAudio || !Number.isFinite(media.duration) || media.duration <= 0)
          throw new Error('无法读取音频文件')
        renameSync(temporary, path)
        if (!track) {
          track = {
            id, name: info.title || basename(name), url: `/files/uploads/${basename(path)}`,
            duration: media.duration, bpm: 0, mood: '待分析', tags: [],
            source: source === 'builtin' ? '内置曲库' : '用户上传',
            license: info.license || '授权由导入者确认', file_path: path,
          }
          track.metadata = { ...catalogTrack(track).metadata, source, artist: info.artist || null }
          library.put(track)
        }
      } finally {
        if (existsSync(temporary)) unlinkSync(temporary)
      }
    }
    const metadata = track.metadata ??= catalogTrack(track).metadata
    await enrich(track, metadata, path)
    return catalogTrack(library.get(id) ?? track)
  })().finally(() => imports.delete(id))
  imports.set(id, task)
  return task
}

export async function reindexTrack(id: string): Promise<MusicCatalogTrack> {
  const track = library.get(id)
  if (!track || track.removed) throw new Error('曲目不存在')
  const path = track.file_path ?? resolve(UPLOAD_DIR, basename(track.url))
  if (!existsSync(path)) throw new Error('曲目音频文件不存在')
  const metadata = track.metadata ??= catalogTrack(track).metadata
  track.file_path = path
  library.put(track)
  await enrich(track, metadata, path)
  return catalogTrack(library.get(id) ?? track)
}

export async function removeTrack(id: string) {
  await imports.get(id)?.catch(() => {})
  const track = library.get(id)
  if (!track) return
  const metadata = catalogTrack(track).metadata
  track.removed = true
  metadata.index_status = 'delete_pending'
  track.metadata = metadata
  library.put(track)
  try {
    await audioAI(`/index/tracks/${id}`, 'DELETE')
    metadata.index_status = 'pending'
    metadata.indexed_at = null
    library.put(track)
  } catch {
    // Repeating DELETE retries index cleanup. Preserve bytes for render snapshots.
  }
}
