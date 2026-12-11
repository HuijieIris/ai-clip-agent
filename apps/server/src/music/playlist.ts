import { mkdtemp, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import type { VocalType } from '../../../../packages/shared/music'
import { importTrack, library, maxMusicBytes } from './library'

export interface PlaylistEntry {
  title: string
  artist: string
  query: string
  vocal_type: VocalType
  scene: string
  mood: string[]
  genre: string[]
  hot_score: number
}

export const normalizeSong = (value: string) => value.normalize('NFKD').toLowerCase()
  .replaceAll('懸', '悬').replaceAll('風', '风').replaceAll('鮮', '鲜').replaceAll('無', '无')
  .replaceAll('記', '记').replaceAll('華', '华').replaceAll('陽', '阳')
  .replace(/[^\p{L}\p{N}]+/gu, '')

export const seedPlaylistPath = join(import.meta.dir, 'seed-playlist.json')

export function isPlaylistEntry(value: unknown): value is PlaylistEntry {
  if (!value || typeof value !== 'object') return false
  const entry = value as PlaylistEntry
  const label = (tag: unknown) => typeof tag === 'string' && !!tag.trim() && tag.length <= 300
  return [entry.title, entry.artist, entry.query, entry.scene].every(label) &&
    ['instrumental', 'foreign_or_hum', 'chinese_vocal'].includes(entry.vocal_type) &&
    [entry.genre, entry.mood].every(tags => Array.isArray(tags) && tags.length <= 8 && tags.every(label)) &&
    Number.isFinite(entry.hot_score) && entry.hot_score >= 85 && entry.hot_score <= 98
}

export async function downloadPlaylistTrack(song: PlaylistEntry, signal?: AbortSignal) {
  const temp = await mkdtemp(join(tmpdir(), 'ai-clip-playlist-'))
  try {
    const existing = library.all().find(t => !t.removed && t.origin?.provider === 'curated-youtube' &&
      t.name === song.title && t.metadata?.artist === song.artist)
    let file = existing?.file_path
    let source = existing?.origin?.source_url
    if (!file || !source || !existsSync(file)) {
      signal?.throwIfAborted()
      const output = join(temp, 'track')
      const child = Bun.spawn(['yt-dlp', '--no-config', '--no-playlist', '--socket-timeout', '8', '--retries', '1',
        '--max-filesize', '50M', '--match-filter', 'duration >= 60 & duration <= 420',
        '-f', 'bestaudio', '-x', '--audio-format', 'mp3', '--audio-quality', '192K',
        '--print', 'after_move:%()j', '--no-simulate', '-o', output + '.%(ext)s', 'ytsearch1:' + song.query],
        { stdout: 'pipe', stderr: 'pipe', timeout: 90_000, signal })
      const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
      ])
      file = output + '.mp3'
      if (code !== 0 || !(await Bun.file(file).exists())) {
        throw new Error(stderr.trim().split('\n').at(-1) || '无符合时长的可下载结果')
      }
      const result = JSON.parse(stdout.trim().split('\n').at(-1) ?? '{}')
      const resultTitle = typeof result.title === 'string' ? result.title : ''
      if (!normalizeSong(resultTitle).includes(normalizeSong(song.title)) ||
          /\b(cover|karaoke|sped up|live|instrumental)\b/i.test(resultTitle) && song.vocal_type !== 'instrumental')
        throw new Error('搜索结果标题或版本不匹配')
      if (!/^[\w-]{11}$/.test(result.id ?? '')) throw new Error('结果缺少有效视频 ID')
      source = 'https://www.youtube.com/watch?v=' + result.id
    }
    signal?.throwIfAborted()
    const audio = Bun.file(file)
    if (audio.size > maxMusicBytes) throw new Error('转码结果超过 50MB')
    const attribution = `"${song.title}" · ${song.artist} · 权利归原权利人 · ${source}`
    return await importTrack(basename(file), new Uint8Array(await audio.arrayBuffer()), 'builtin', {
      title: song.title, artist: song.artist, license: attribution, minDuration: 60_000, signal,
      tags: [...song.genre, ...song.mood, song.scene], genre: song.genre, mood: song.mood,
      curated: { vocal_type: song.vocal_type, scene: song.scene, hot_score: song.hot_score },
      origin: { provider: 'curated-youtube', source_url: source, attribution, license_url: '' },
    })
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}
