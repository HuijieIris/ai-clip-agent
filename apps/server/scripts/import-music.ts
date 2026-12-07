import { readdir, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { importTrack, maxMusicBytes, musicExtension, reindexTrack } from '../src/music/library'

const supplied = process.argv[2]
const reindexExisting = supplied === '--reindex-existing'
const root = resolve(supplied ?? process.env.MUSIC_BUILTIN_DIR ?? join(import.meta.dir, '../../../data/music_library/builtin'))
const source = supplied ? 'user' : 'builtin'
const manifest = Bun.file(join(root, 'manifest.json'))
const metadata: Record<string, { title?: string; artist?: string; license?: string }> =
  !reindexExisting && await manifest.exists() ? await manifest.json() : {}

async function scan(directory: string): Promise<void> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      await scan(path)
    } else if (entry.isFile() && musicExtension.test(entry.name)) {
      try {
        if ((await stat(path)).size > maxMusicBytes) throw new Error('音频超过 50MB')
        const details = metadata[path.slice(root.length + 1)]
        const audio = new Uint8Array(await Bun.file(path).arrayBuffer())
        const track = await importTrack(entry.name, audio, source, details)
        console.log(`${path}: ${track.id} · 分析 ${track.metadata.analysis_status} · 索引 ${track.metadata.index_status}`)
      } catch (error) {
        console.error(`${path}: ${error instanceof Error ? error.message : '导入失败'}`)
        process.exitCode = 1
      }
    }
  }
}

if (reindexExisting) {
  const { ensureMusicLibrary } = await import('../src/music/service')
  for (const { id } of ensureMusicLibrary()) {
    try {
      const track = await reindexTrack(id)
      console.log(`${track.name}: 分析 ${track.metadata.analysis_status} · 索引 ${track.metadata.index_status}`)
      if (track.metadata.index_status !== 'ready' || !track.metadata.mood.length || !track.metadata.genre.length)
        process.exitCode = 1
    } catch (error) {
      console.error(`${id}: ${error instanceof Error ? error.message : '补索引失败'}`)
      process.exitCode = 1
    }
  }
} else {
  await scan(root)
}
