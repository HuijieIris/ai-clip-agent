import { setTimeout as delay } from 'node:timers/promises'
import { Store, transaction, uid } from '../store'
import { importTrack, library, maxMusicBytes, restoreMusicAssets } from './library'
import type { MusicOrigin } from './library'
import type { MusicCatalogTrack } from '../../../../packages/shared/music'
import type { MusicBrief } from './recommendation-schema'

export const musicScenes = [
  { queries: ['synthwave', 'ambient', 'tech'], genre: ['synthwave', 'ambient', 'electronic', '科技'], mood: ['neutral', 'focused', '平稳', '克制'] },
  { queries: ['electronic', 'beat', 'phonk'], genre: ['electronic', 'beat', 'phonk', '卡点'], mood: ['energetic', '积极', '紧张'] },
  { queries: ['lofi', 'chill'], genre: ['lofi', 'chill', 'vlog', '日常'], mood: ['relaxed', 'calm', '轻松'] },
  { queries: ['cinematic', 'documentary'], genre: ['cinematic', 'documentary', '纪实', '叙事'], mood: ['reflective', 'serious', '沉稳', '庄重'] },
  { queries: ['quirky', 'acoustic'], genre: ['quirky', 'acoustic', '幽默'], mood: ['playful', 'funny', '俏皮', '幽默'] },
  { queries: ['gentle piano', 'piano'], genre: ['piano', '钢琴', '情感'], mood: ['warm', 'gentle', '温暖', '温柔', '感动'] },
]

type Scene = typeof musicScenes[number]
type RecordData = Record<string, unknown>
interface RemoteTrack {
  url: URL
  ext: string
  title: string
  artist: string
  tags: string[]
  genre: string[]
  priority: number
  origin: MusicOrigin
}

const userAgent = 'AI-ZhiQie/1.0 (+https://github.com/HuijieIris/ai-clip-agent)'
const text = (x: unknown) => typeof x === 'string' ? x.trim().slice(0, 500) : ''
const records = (x: unknown): RecordData[] =>
  Array.isArray(x) ? x.filter((item): item is RecordData => !!item && typeof item === 'object') : []
const labels = (x: unknown) => Array.isArray(x) ? x.map(text).filter(Boolean).slice(0, 20) : []
const unique = (x: string[]) => [...new Set(x)].slice(0, 30)

function httpsUrl(value: unknown) {
  try {
    const url = new URL(text(value))
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port) return url
  } catch { /* Ignore unusable provider URLs. */ }
}

function mediaUrl(value: unknown) {
  const url = httpsUrl(value)
  // Fixed media origins keep provider-controlled URLs and redirects off private services.
  return url && /^(?:(?:prod-\d+\.storage|storage|mp3d|mp3l)\.jamendo\.com|(?:www\.)?archive\.org|ia\d+\.us\.archive\.org|upload\.wikimedia\.org|cdn\.freesound\.org)$/.test(url.hostname)
    ? url : undefined
}

function licenseUrl(value: unknown) {
  const url = httpsUrl(text(value).replace(/^http:\/\//, 'https://'))
  if (url?.hostname !== 'creativecommons.org') return
  const match = url.pathname.match(/^\/(?:licenses\/(by)\/(1\.0|2\.0|2\.5|3\.0|4\.0)|publicdomain\/(zero)\/(1\.0))\/(?:(?:deed|legalcode)(?:\.[\w-]+)?)?$/)
  if (!match) return
  const code = match[1] ? 'CC BY ' + match[2] : 'CC0 1.0'
  return { code, url: 'https://creativecommons.org/' + (match[1] ? `licenses/by/${match[2]}/` : 'publicdomain/zero/1.0/') }
}

function normalize(row: RecordData, jamendo: boolean): RemoteTrack | undefined {
  const duration = Number(row.duration) * (jamendo ? 1000 : 1)
  if (duration && (duration < 20_000 || duration > 420_000)) return
  if (jamendo && row.audiodownload_allowed !== true) return
  const license = licenseUrl(jamendo ? row.license_ccurl : row.license_url)
  const artist = text(jamendo ? row.artist_name : row.creator)
  const title = text(jamendo ? row.name : row.title)
  const landing = httpsUrl(jamendo ? row.shareurl : row.foreign_landing_url)
  if (!license || !title || !landing || (!artist && license.code.startsWith('CC BY'))) return
  const files = jamendo ? [{ url: row.audiodownload, filetype: 'mp3' }] :
    [...records(row.alt_files), { url: row.url, filetype: row.filetype, filesize: row.filesize }]
  for (const file of files) {
    const url = mediaUrl(file.url)
    if (!url || Number(file.filesize) > maxMusicBytes) continue
    const hint = text(file.filetype).toLowerCase() || url.pathname.split('.').at(-1)?.toLowerCase()
    const ext = hint === 'mp32' ? 'mp3' : hint
    if (ext !== 'mp3' && ext !== 'ogg' && ext !== 'wav') continue
    const info = (row.musicinfo ?? {}) as RecordData
    const jamTags = (info.tags ?? {}) as RecordData
    const tags = jamendo ? [...labels(jamTags.vartags), 'instrumental'] : records(row.tags).map(tag => text(tag.name)).filter(Boolean)
    const genre = labels(jamendo ? jamTags.genres : row.genres)
    const instrumental = jamendo || /\b(instrumental|no vocals|no lyrics)\b/i.test([title, ...tags].join(' '))
    return {
      url, ext, title, artist, tags, genre,
      priority: (instrumental ? 4 : 0) + (row.source === 'jamendo' || jamendo ? 2 : 0) + (files.length > 1 ? 1 : 0),
      origin: { provider: jamendo ? 'jamendo' : text(row.source) || 'openverse', source_url: landing.href,
        license_url: license.url, attribution: `"${title}" · ${artist || '作者未提供'} · ${license.code} · ${license.url} · ${landing.href}` },
    }
  }
}

const cooldowns = new Map<string, number>()

async function fetchWithBackoff(url: URL, signal: AbortSignal) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const wait = (cooldowns.get(url.origin) ?? 0) - Date.now()
    if (wait > 30_000) break
    if (wait > 0) await delay(wait, undefined, { signal })
    let res: Response
    try {
      res = await fetch(url, { signal, redirect: 'manual', headers: { 'User-Agent': userAgent } })
    } catch (error) {
      if (attempt > 0 || signal.aborted) throw error
      await delay(500, undefined, { signal })
      continue
    }
    if (res.status !== 429) return res
    await res.body?.cancel()
    const header = res.headers.get('Retry-After')
    const retry = header && !Number.isNaN(Number(header)) ? Number(header) * 1000 : Date.parse(header ?? '') - Date.now()
    cooldowns.set(url.origin, Date.now() + Math.max(1000 * 2 ** attempt, Number.isFinite(retry) ? retry : 0))
    if ((cooldowns.get(url.origin) ?? 0) - Date.now() > 30_000) break
  }
  throw new Error('开放曲库暂时限流')
}

async function query(keyword: string, signal: AbortSignal, page: number, clientId?: string) {
  const jamendo = !!clientId
  const url = new URL(jamendo ? 'https://api.jamendo.com/v3.0/tracks/' : 'https://api.openverse.org/v1/audio/')
  url.search = new URLSearchParams(clientId
    ? { client_id: clientId, format: 'json', vocalinstrumental: 'instrumental', order: 'popularity_total',
      tags: keyword, limit: '40', offset: String((page - 1) * 40), include: 'musicinfo', audioformat: 'mp32' }
    : { q: keyword, category: 'music', license_type: 'commercial', license: 'by,cc0',
      page_size: '20', page: String(page) }).toString()
  const res = await fetchWithBackoff(url, AbortSignal.any([signal, AbortSignal.timeout(15_000)]))
  if (!res.ok) throw new Error(`开放曲库返回 HTTP ${res.status}`)
  const data = await res.json()
  if (jamendo && data.headers?.status !== 'success') throw new Error('Jamendo 查询失败')
  return records(data.results).flatMap(row => {
    const track = normalize(row, jamendo)
    return track ? [track] : []
  }).sort((a, b) => b.priority - a.priority)
}

let active = 0
const waiting: (() => void)[] = []
async function downloadSlot<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  if (active >= 2) await new Promise<void>(resolve => waiting.push(resolve))
  else active++
  try {
    signal.throwIfAborted()
    return await work()
  } finally {
    const next = waiting.shift()
    if (next) next()
    else active--
  }
}

async function download(track: RemoteTrack, parent: AbortSignal) {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(60_000)])
  let url = track.url
  for (let redirects = 0; redirects < 4; redirects++) {
    const res = await fetchWithBackoff(url, signal)
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      await res.body?.cancel()
      const next = mediaUrl(new URL(res.headers.get('Location') ?? '', url).href)
      if (!next || next.href === url.href) throw new Error('音频重定向无效')
      url = next
      continue
    }
    if (!res.ok || !res.body || Number(res.headers.get('Content-Length')) > maxMusicBytes) {
      await res.body?.cancel()
      throw new Error('音频下载不可用或超过 50MB')
    }
    const reader = res.body.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done) return Buffer.concat(chunks, size)
        size += value.byteLength
        if (size > maxMusicBytes) throw new Error('音频超过 50MB')
        chunks.push(value)
      }
    } finally {
      await reader.cancel().catch(() => {})
    }
  }
  throw new Error('音频重定向次数过多')
}

export function sceneForBrief(brief: MusicBrief): Scene {
  const description = [...brief.genre, ...brief.mood].join(' ').toLowerCase()
  const ranked = musicScenes.map(scene => ({ scene, matches: [...scene.genre, ...scene.mood]
    .filter(tag => description.includes(tag.toLowerCase())).length })).sort((a, b) => b.matches - a.matches)
  const scene = ranked[0].scene
  const english = [...brief.genre, ...brief.mood].map(tag => tag.toLowerCase().trim())
    .filter(tag => /^[a-z][a-z -]{1,28}$/.test(tag))
  // Send only known public search terms, never free-text transcript-derived content.
  const known = new Set(musicScenes.flatMap(item => [...item.queries, ...item.genre, ...item.mood]))
  return { ...scene, queries: unique([...english.filter(tag => known.has(tag)), ...scene.queries]) }
}

export async function fetchMusic(scene: Scene, target: number, signal: AbortSignal, rounds = 1): Promise<MusicCatalogTrack[]> {
  restoreMusicAssets()
  const downloaded: MusicCatalogTrack[] = []
  const before = library.all()
  const origins = new Set(before.map(track => track.origin?.source_url))
  const ids = new Set(before.map(track => track.id))
  let searchError: unknown
  let queried = false
  const clientId = process.env.JAMENDO_CLIENT_ID?.trim()
  const importBatch = async (candidates: RemoteTrack[]) => {
    const pending = candidates.filter(track => {
      if (origins.has(track.origin.source_url)) return false
      origins.add(track.origin.source_url)
      return true
    })
    for (let i = 0; i < pending.length && downloaded.length < target && !signal.aborted;) {
      const batch = pending.slice(i, i + Math.min(2, target - downloaded.length))
      i += batch.length
      await Promise.all(batch.map(async track => {
        try {
          const imported = await downloadSlot(signal, async () => importTrack(
            `track.${track.ext}`, await download(track, signal), 'builtin', {
              title: track.title, artist: track.artist, license: track.origin.attribution, origin: track.origin, signal,
              tags: unique([...track.tags, ...track.genre, ...scene.queries, ...scene.genre, ...scene.mood]),
              genre: unique([...track.genre, ...scene.genre]), mood: unique([...scene.mood]),
            },
          ))
          if (!ids.has(imported.id)) {
            ids.add(imported.id)
            downloaded.push(imported)
          }
        } catch (error) {
          if (!signal.aborted) console.warn('[music] 跳过曲目：', track.title, error instanceof Error ? error.message : '下载失败')
        }
      }))
    }
  }
  for (let page = 1; page <= rounds && !signal.aborted && downloaded.length < target; page++) {
    for (const keyword of scene.queries) {
      for (const provider of clientId ? [clientId, undefined] : [undefined]) {
        if (signal.aborted || downloaded.length >= target) return downloaded
        try {
          const candidates = await query(keyword, signal, page, provider)
          queried = true
          await importBatch(candidates)
        } catch (error) {
          searchError = error
        }
      }
    }
  }
  if (!queried && searchError && !signal.aborted) throw searchError
  return downloaded
}

const seedLease = new Store<{ id: string; token: string; expires: number }>('music_seed_runs')
const seedTimeout = 15 * 60_000
let seeding: Promise<number> | undefined

export function seedMusic(target = 30) {
  if (seeding) return seeding
  restoreMusicAssets()
  const token = uid('seed_')
  const claimed = transaction(() => {
    if ((seedLease.get('seed')?.expires ?? 0) > Date.now()) return false
    seedLease.put({ id: 'seed', token, expires: Date.now() + seedTimeout + 3 * 60_000 })
    return true
  })
  if (!claimed) return Promise.resolve(0)
  seeding = (async () => {
    const existing = library.all().filter(track => !track.removed && track.origin).length
    const needed = Math.max(0, target - existing)
    let added = 0
    const signal = AbortSignal.timeout(seedTimeout)
    for (const [index, scene] of musicScenes.entries()) {
      if (signal.aborted || added >= needed) break
      const quota = Math.ceil((needed - added) / (musicScenes.length - index))
      try {
        const tracks = await fetchMusic(scene, quota, signal, 2)
        added += tracks.length
        console.log(`[music] ${scene.queries.join(' / ')}：新增 ${tracks.length} 首`)
      } catch (error) {
        console.warn('[music] 建库未完成：', error instanceof Error ? error.message : '开放曲库不可用')
      }
    }
    return added
  })().finally(() => {
    seeding = undefined
    transaction(() => {
      if (seedLease.get('seed')?.token === token) seedLease.remove('seed')
    })
  })
  return seeding
}
