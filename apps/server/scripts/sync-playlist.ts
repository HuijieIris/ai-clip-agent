import { rename, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { basename, join } from 'node:path'
import { downloadPlaylistTrack, isPlaylistEntry, seedPlaylistPath } from '../src/music/playlist'
import { library, musicAssetDir, restoreMusicAssets, saveMusicTrack } from '../src/music/library'

const playlistFile = Bun.file(join(musicAssetDir, 'curated-playlist.json'))
const playlist = await (await playlistFile.exists() ? playlistFile : Bun.file(seedPlaylistPath)).json()
if (!Array.isArray(playlist) || !playlist.length || !playlist.every(isPlaylistEntry))
  throw new Error('歌单字段无效')

restoreMusicAssets()
let imported = 0, analyzed = 0, next = 0
const replace = process.argv.includes('--replace')
let consecutiveSearchFailures = 0
await Promise.all(Array.from({ length: 2 }, async () => {
  while (next < playlist.length && consecutiveSearchFailures < 3) {
    const index = next++
    const song = playlist[index]
    try {
      const track = await downloadPlaylistTrack(song)
      consecutiveSearchFailures = 0
      imported++
      if (track.metadata.analysis_status === 'ready') analyzed++
      console.log(`已入库 ${song.title} · ${song.artist} · ${track.metadata.analysis_status}`)
    } catch (error) {
      if (/sign in to confirm|unable to download (?:API page|webpage)|HTTP Error 429/i.test(String(error))) consecutiveSearchFailures++
      console.error(`跳过 ${song.title} · ${error instanceof Error ? error.message : '同步失败'}`)
    }
  }
}))

if (replace && imported === playlist.length && analyzed === imported) {
  const archive = join(musicAssetDir, 'archive', 'openverse')
  await mkdir(archive, { recursive: true })
  for (const track of library.all()) {
    if (track.removed || track.metadata?.source !== 'builtin' || !track.origin ||
        ['curated-youtube', 'motiongit'].includes(track.origin.provider)) continue
    const name = basename(track.url)
    const from = join(musicAssetDir, 'builtin', name)
    if (existsSync(from)) await rename(from, join(archive, name))
    saveMusicTrack({ ...track, removed: true, archived: true })
  }
} else if (replace) {
  console.warn('歌单尚未全部入库并完成分析，保留现有曲库')
}
console.log(`入库 ${imported}/${playlist.length} 首，已分析 ${analyzed} 首`)
if (imported < playlist.length || analyzed < imported) process.exitCode = 1
