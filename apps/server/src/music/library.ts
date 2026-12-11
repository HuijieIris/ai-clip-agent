import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, linkSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, extname, join, resolve } from 'node:path'
import type { MusicCatalogMetadata, MusicCatalogTrack, MusicTrack } from '../../../../packages/shared/music'
import { probe } from '../ffmpeg'
import { DATA_DIR, Store, UPLOAD_DIR, transaction, uid } from '../store'
import { audioAI } from './audio-ai'

interface StoredTrack extends MusicTrack {
  metadata?: MusicCatalogMetadata
  file_path?: string
  removed?: boolean
  archived?: boolean
  origin?: MusicOrigin
}

export interface MusicOrigin {
  provider: string
  source_url: string
  license_url: string
  attribution: string
  rights?: unknown
}

export const musicAssetDir = resolve(process.env.MUSIC_LIBRARY_DIR ||
  (process.env.APP_DATA_DIR ? join(DATA_DIR, 'music_library') : join(import.meta.dir, '../../../../data/music_library')))
const manifestPath = join(musicAssetDir, 'catalog.json')
type Asset = MusicCatalogTrack & { path: string; origin?: MusicOrigin; removed?: boolean }

function copyAsset(from: string, to: string) {
  if (existsSync(to)) return
  mkdirSync(resolve(to, '..'), { recursive: true })
  const temporary = to + '.' + uid('tmp_')
  try {
    try { linkSync(from, temporary) } catch { copyFileSync(from, temporary) }
    renameSync(temporary, to)
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary)
  }
}

export function saveMusicTrack(track: StoredTrack) {
  if (track.id.startsWith('original_')) return library.put(track)
  return transaction(() => {
    const stored = library.put(track)
    const assets: Asset[] = []
    for (const entry of library.all()) {
      if (entry.archived || !/^music_[a-f0-9]{64}$/.test(entry.id)) continue
      const name = basename(entry.url)
      if (!musicExtension.test(name) || !name.startsWith(entry.id + '.')) continue
      const item = catalogTrack(entry)
      const path = (item.metadata.source === 'builtin' ? 'builtin/' : 'user/') + name
      const destination = join(musicAssetDir, path)
      const source = join(UPLOAD_DIR, name)
      if (existsSync(source)) copyAsset(source, destination)
      if (existsSync(destination)) assets.push({ ...item, path, origin: entry.origin, removed: entry.removed })
    }
    mkdirSync(musicAssetDir, { recursive: true })
    const temporary = manifestPath + '.' + uid('tmp_')
    try {
      writeFileSync(temporary, JSON.stringify({ version: 1, tracks: assets }, null, 2) + '\n')
      renameSync(temporary, manifestPath)
    } finally {
      if (existsSync(temporary)) unlinkSync(temporary)
    }
    return stored
  })
}

let restoredSignature = ''
export function restoreMusicAssets() {
  if (!existsSync(manifestPath)) return
  try {
    const stat = statSync(manifestPath)
    const signature = `${stat.ino}:${stat.mtimeMs}:${stat.size}`
    if (signature === restoredSignature) return
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    if (manifest.version !== 1 || !Array.isArray(manifest.tracks)) throw new Error('曲库清单版本无效')
    transaction(() => {
      for (const asset of manifest.tracks as Asset[]) {
        if (!asset || !/^music_[a-f0-9]{64}$/.test(asset.id) ||
            typeof asset.path !== 'string' || !/^(builtin|user)\/music_[a-f0-9]{64}\.[a-z0-9]+$/.test(asset.path) ||
            !musicExtension.test(asset.path) || !basename(asset.path).startsWith(asset.id + '.') ||
            typeof asset.name !== 'string' || !finite(asset.duration) || asset.duration <= 0 ||
            !Array.isArray(asset.tags) || !Array.isArray(asset.metadata?.genre) || !Array.isArray(asset.metadata?.mood)) continue
        const bundled = join(musicAssetDir, asset.path)
        if (!existsSync(bundled)) continue
        const name = basename(asset.path), local = join(UPLOAD_DIR, name)
        copyAsset(bundled, local)
        if (library.get(asset.id)) continue
        const { path, ...track } = asset
        library.put({ ...track, file_path: local, url: `/files/uploads/${name}`,
          metadata: { ...track.metadata, index_status: 'pending', indexed_at: null } })
      }
    })
    restoredSignature = signature
  } catch (error) {
    console.warn('[music] 恢复资产包失败：', error instanceof Error ? error.message : '未知错误')
  }
}

export const library = new Store<StoredTrack>('music_library')
export const maxMusicBytes = 50 * 1024 * 1024
export const musicExtension = /\.(mp3|wav|m4a|aac|ogg|flac)$/i
const imports = new Map<string, Promise<MusicCatalogTrack>>()

export function catalogTrack(track: StoredTrack): MusicCatalogTrack {
  const { file_path, removed, archived, metadata, origin, ...publicTrack } = track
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

const combineLabels = (a: string[], b: string[]) => [...new Set([...a, ...b])].slice(0, 30)

function saveAnalysis(track: StoredTrack, metadata: MusicCatalogMetadata) {
  const latest = library.get(track.id)
  if (latest?.removed) return
  if (latest?.metadata) {
    metadata.hot_score = latest.metadata.hot_score
    metadata.trend_tags = latest.metadata.trend_tags
  }
  saveMusicTrack(track)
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
      metadata.mood = combineLabels(metadata.mood, labels(result.mood))
      metadata.genre = combineLabels(metadata.genre, labels(result.genre))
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
      track.tags = combineLabels(track.tags, metadata.genre)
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
  info: { title?: string; artist?: string; license?: string; tags?: string[]; mood?: string[]; genre?: string[]; origin?: MusicOrigin; signal?: AbortSignal; minDuration?: number; maxDuration?: number; skipAnalysis?: boolean; curated?: Pick<MusicCatalogMetadata, 'vocal_type' | 'scene' | 'hot_score'> } = {},
): Promise<MusicCatalogTrack> {
  if (!audio.length || audio.length > maxMusicBytes || !musicExtension.test(name))
    return Promise.reject(new Error('请导入 50MB 以内的有效音频文件'))
  const id = 'music_' + createHash('sha256').update(audio).digest('hex')
  const existing = imports.get(id)
  if (existing) return existing
  const task = (async () => {
    restoreMusicAssets()
    info.signal?.throwIfAborted()
    let track = library.get(id)
    if (track?.removed) throw new Error('该曲目已从曲库移除')
    const path = resolve(UPLOAD_DIR, track ? basename(track.url) : id + extname(name).toLowerCase())
    if (!track || !existsSync(path)) {
      const temporary = join(UPLOAD_DIR, uid('music_tmp_') + extname(name).toLowerCase())
      try {
        writeFileSync(temporary, audio)
        const media = await probe(temporary, !!info.origin)
        info.signal?.throwIfAborted()
        if (!media.hasAudio || !Number.isFinite(media.duration) || media.duration <= 0)
          throw new Error('无法读取音频文件')
        if (info.origin && (media.duration < (info.minDuration ?? 20_000) || media.duration > (info.maxDuration ?? 420_000)))
          throw new Error('音频时长不在导入范围内')
        renameSync(temporary, path)
        if (!track) {
          track = {
            id, name: info.title || basename(name), url: `/files/uploads/${basename(path)}`,
            duration: media.duration, bpm: 0, mood: info.mood?.[0] || '待分析', tags: info.tags ?? [],
            source: info.origin?.provider === 'motiongit' ? 'MotionGit' : source === 'builtin' ? '内置曲库' : '用户上传',
            license: info.license || '授权由导入者确认', file_path: path, origin: info.origin,
          }
          track.metadata = { ...catalogTrack(track).metadata, source, artist: info.artist || null,
            mood: info.mood ?? [], genre: info.genre ?? [] }
          saveMusicTrack(track)
        }
      } finally {
        if (existsSync(temporary)) unlinkSync(temporary)
      }
    }
    const metadata = track.metadata ??= catalogTrack(track).metadata
    if (info.curated) {
      Object.assign(metadata, info.curated, { hot_score: metadata.vocal_type ? metadata.hot_score : info.curated.hot_score, title: info.title || metadata.title, artist: info.artist || metadata.artist,
        mood: combineLabels(info.mood ?? [], metadata.mood), genre: combineLabels(info.genre ?? [], metadata.genre) })
      track = { ...track, metadata, name: metadata.title, tags: combineLabels(info.tags ?? [], track.tags),
        license: info.license || track.license, origin: info.origin ?? track.origin }
      saveMusicTrack(track)
    }
    if (!info.skipAnalysis) await enrich(track, metadata, path)
    return catalogTrack(library.get(id) ?? track)
  })().finally(() => imports.delete(id))
  imports.set(id, task)
  return task
}

export async function reindexTrack(id: string): Promise<MusicCatalogTrack> {
  restoreMusicAssets()
  const track = library.get(id)
  if (!track || track.removed) throw new Error('曲目不存在')
  const path = resolve(UPLOAD_DIR, basename(track.url))
  if (!existsSync(path)) throw new Error('曲目音频文件不存在')
  const metadata = track.metadata ??= catalogTrack(track).metadata
  track.file_path = path
  saveMusicTrack(track)
  await enrich(track, metadata, path)
  return catalogTrack(library.get(id) ?? track)
}

export async function removeTrack(id: string) {
  await imports.get(id)?.catch(() => {})
  restoreMusicAssets()
  const track = library.get(id)
  if (!track) return
  const metadata = catalogTrack(track).metadata
  track.removed = true
  metadata.index_status = 'delete_pending'
  track.metadata = metadata
  saveMusicTrack(track)
  try {
    await audioAI(`/index/tracks/${id}`, 'DELETE')
    metadata.index_status = 'pending'
    metadata.indexed_at = null
    saveMusicTrack(track)
  } catch {
    // Repeating DELETE retries index cleanup. Preserve bytes for render snapshots.
  }
}
