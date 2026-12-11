import { expect, test } from 'bun:test'
import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('开放配乐去重、音频校验、清单恢复与合成音隐藏', async () => {
  const root = mkdtempSync(join(tmpdir(), 'music-provider-'))
  const src = join(import.meta.dir, '../src')
  const env = { ...process.env, APP_DATA_DIR: join(root, 'a'), MUSIC_LIBRARY_DIR: join(root, 'assets'),
    MUSIC_AUTO_SEED: '0', MUSIC_AUTO_REFILL: '0', MUSIC_LEGACY_FALLBACK: '1', AUDIO_AI_URL: '', JAMENDO_CLIENT_ID: '' }
  const run = async (script: string, directory = env.APP_DATA_DIR, assets = env.MUSIC_LIBRARY_DIR) => {
    const child = Bun.spawn([process.execPath, '-e', script], {
      env: { ...env, APP_DATA_DIR: directory, MUSIC_LIBRARY_DIR: assets }, stdout: 'pipe', stderr: 'pipe',
    })
    const [out, error, code] = await Promise.all([new Response(child.stdout).text(),
      new Response(child.stderr).text(), child.exited])
    if (code !== 0) throw Error(out + error)
    return out.trim()
  }
  try {
    const created = await run(`
      const { fetchMusic, musicScenes } = await import(${JSON.stringify(join(src, 'music/provider.ts'))})
      const { ensureMusicLibrary, musicRoutes } = await import(${JSON.stringify(join(src, 'music/service.ts'))})
      const { musicAssetDir } = await import(${JSON.stringify(join(src, 'music/library.ts'))})
      delete process.env.AUDIO_AI_URL
      delete process.env.JAMENDO_CLIENT_ID
      const assert = (v, m) => { if (!v) throw Error(m) }
      const wav = (seconds) => {
        const buffer = Buffer.alloc(44 + seconds * 16000)
        buffer.write('RIFF'); buffer.writeUInt32LE(buffer.length - 8, 4); buffer.write('WAVEfmt ', 8)
        buffer.writeUInt32LE(16, 16); buffer.writeUInt16LE(1, 20); buffer.writeUInt16LE(1, 22)
        buffer.writeUInt32LE(8000, 24); buffer.writeUInt32LE(16000, 28)
        buffer.writeUInt16LE(2, 32); buffer.writeUInt16LE(16, 34)
        buffer.write('data', 36); buffer.writeUInt32LE(buffer.length - 44, 40)
        return buffer
      }
      assert(ensureMusicLibrary().length === 3, '没有本地兜底')
      const attempted = new Set()
      let firstQuery = true
      globalThis.fetch = async (input, options) => {
        const url = new URL(input)
        if (url.host === 'api.openverse.org') {
          assert(url.searchParams.get('category') === 'music' && url.searchParams.get('license_type') === 'commercial', '查询未限制类别和授权')
          assert(new Headers(options.headers).get('User-Agent')?.includes('AI-ZhiQie'), '缺少客户端标识')
          if (firstQuery) {
            firstQuery = false
            return new Response(null, { status: 429, headers: { 'Retry-After': '1' } })
          }
          const rows = ['tune', 'duplicate', 'short', 'bad', 'nd'].map(name => ({
            title: name, creator: 'Artist', duration: 25_000, source: 'jamendo',
            foreign_landing_url: 'https://jamendo.com/track/' + name,
            license_url: 'https://creativecommons.org/licenses/' + (name === 'nd' ? 'by-nd' : 'by') + '/4.0/',
            tags: [{ name: 'instrumental' }], genres: ['electronic'],
            alt_files: [{ url: 'https://prod-1.storage.jamendo.com/' + name + '.wav', filetype: 'wav' }],
          }))
          return Response.json({ results: rows })
        }
        const name = url.pathname.split('/').pop().split('.')[0]
        attempted.add(name)
        return new Response(name === 'bad' ? 'invalid' : wav(name === 'short' ? 3 : 25))
      }
      const tracks = await fetchMusic(musicScenes[0], 3, AbortSignal.timeout(6000))
      assert(tracks.length === 1 && attempted.has('short') && attempted.has('bad') && !attempted.has('nd'), '校验、许可或哈希去重失败')
      assert(tracks[0].tags.includes('instrumental') && tracks[0].metadata.mood.includes('平稳'), '缺少来源与场景标签')
      assert(ensureMusicLibrary().length === 1 && !ensureMusicLibrary()[0].id.startsWith('original_'), '合成音仍在候选中')
      assert((await musicRoutes.request('/library/original_pulse')).ok, '旧片段无法读取合成音')
      const response = await musicRoutes.request('/library/' + tracks[0].id, { method: 'PATCH', body: JSON.stringify({ hot_score: 68 }) })
      assert(response.ok, '热度更新失败')
      const manifest = await Bun.file(musicAssetDir + '/catalog.json').json()
      const [asset] = manifest.tracks
      assert(manifest.tracks.length === 1 && asset.path.startsWith('builtin/') &&
        asset.origin.license_url.endsWith('/by/4.0/') && asset.metadata.hot_score === 68 &&
        await Bun.file(musicAssetDir + '/' + asset.path).exists(), '清单或音频文件缺失')
      console.log(asset.id)
    `)
    const id = created.split('\n').at(-1)
    const copy = join(root, 'copied-assets')
    cpSync(env.MUSIC_LIBRARY_DIR, copy, { recursive: true })
    const restored = await run(`
      const { ensureMusicLibrary, resolveBgm } = await import(${JSON.stringify(join(src, 'music/service.ts'))})
      globalThis.fetch = async () => { throw Error('恢复不应联网') }
      const [track] = ensureMusicLibrary()
      if (track?.id !== ${JSON.stringify(id)} || track.metadata.hot_score !== 68 || track.metadata.artist !== 'Artist')
        throw Error('离线恢复丢失曲目或元数据')
      const mix = resolveBgm({ enabled: true, trackId: track.id, volume: .2, sourceIn: 0,
        start: 0, end: 2000, fadeIn: 0, fadeOut: 0, ducking: true }, 2000)
      console.log(await Bun.file(mix.file).exists() ? 'restored' : 'missing')
    `, join(root, 'b'), copy)
    expect(restored).toBe('restored')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 15_000)
