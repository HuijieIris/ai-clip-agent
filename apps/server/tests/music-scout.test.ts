import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { parseScoutSongs } from '../src/music/scout'

const song = { title: 'New Fixture', artist: 'Test Artist', query: 'Test Artist New Fixture official audio',
  vocal_type: 'instrumental', scene: '科技访谈', mood: ['克制'], genre: ['电子'], hot_score: 97 }

test('拒绝无效歌单、超出预算的条目和模型给出的直链', () => {
  expect(parseScoutSongs([song], 2)).toEqual([song])
  expect(() => parseScoutSongs([{ ...song, hot_score: 100 }], 2)).toThrow()
  expect(() => parseScoutSongs([{ ...song, query: 'https://example.com' }], 2)).toThrow()
  expect(() => parseScoutSongs([song, song], 1)).toThrow()
})

test('找歌去重，单曲失败容错，热度按事件去重并同步清单', async () => {
  const root = mkdtempSync(join(tmpdir(), 'music-scout-'))
  const src = join(import.meta.dir, '../src/music')
  const script = `
    const { scoutByContext, scoutTrending } = await import(${JSON.stringify(join(src, 'scout.ts'))});
    const { library, catalogTrack, saveMusicTrack, musicAssetDir } = await import(${JSON.stringify(join(src, 'library.ts'))});
    const { recordMusicUse, updateMusicHeat } = await import(${JSON.stringify(join(src, 'heat.ts'))});
    const { UPLOAD_DIR } = await import(${JSON.stringify(join(src, '../store.ts'))});
    const song = ${JSON.stringify(song)};
    const id = 'music_' + '0'.repeat(64);
    const file = id + '.mp3';
    await Bun.write(UPLOAD_DIR + '/' + file, 'fixture');
    const assert = (ok, msg) => { if (!ok) throw Error(msg); };
    const result = await scoutByContext('测试场景', ['已有歌'], 4, AbortSignal.timeout(2000), {
      suggest: async input => {
        assert(input.existing_titles.includes('已有歌'), '模型没有收到排重曲目');
        return [{ ...song, title: '已有歌' }, song, { ...song, title: 'New-Fixture' }, { ...song, title: '失败曲目' }];
      },
      download: async item => {
        if (item.title === '失败曲目') throw Error('模拟下载失败');
        assert(item.title === song.title, '重复歌曲被下载');
        const track = { id, name: song.title, url: '/files/uploads/' + file, duration: 65000,
          bpm: 100, mood: '', tags: [], source: 'builtin', license: 'test' };
        return catalogTrack(saveMusicTrack({ ...track, metadata: {
          ...catalogTrack(track).metadata, hot_score: 97, vocal_type: song.vocal_type,
        } }));
      },
    });
    assert(result.added.length === 1 && result.failed.length === 1, '部分失败后的结果无效');
    const playlist = await Bun.file(musicAssetDir + '/curated-playlist.json').json();
    assert(playlist.filter(x => x.title === song.title).length === 1, '歌单追加失败');
    const settings = { enabled: true, trackId: id, volume: .2, start: 0, end: 1000 };
    recordMusicUse(settings, 'save');
    recordMusicUse(settings, 'save');
    assert(library.get(id).metadata.hot_score === 99, '重复保存刷高热度');
    recordMusicUse({ ...settings, volume: 0 }, 'quiet');
    recordMusicUse(settings, 'export');
    assert(library.get(id).metadata.hot_score === 100, '导出加分或封顶无效');
    updateMusicHeat(id, -1, 'rerank');
    updateMusicHeat(id, -1, 'rerank');
    const catalog = await Bun.file(musicAssetDir + '/catalog.json').json();
    assert(catalog.tracks[0].metadata.hot_score === 99, '降权未同步资产清单');
    delete process.env.TAVILY_API_KEY;
    globalThis.fetch = async url => String(url).includes('/cn/')
      ? Response.json({ feed: { results: [{ name: '榜单歌曲', artistName: '榜单艺人' }] } })
      : new Response(null, { status: 503 });
    await scoutTrending(3, AbortSignal.timeout(2000), {
      suggest: async input => {
        assert(input.charts.length === 1 && input.charts[0].rank === 1, '单侧榜单失败时未使用另一侧');
        assert(input.catalog_mix.instrumental === 1, '未统计曲库缺口');
        return [];
      },
      download: async () => { throw Error('没有候选却调用下载'); },
    });
  `
  try {
    const child = Bun.spawn([process.execPath, '-e', script], {
      env: { ...process.env, APP_DATA_DIR: root, MUSIC_LIBRARY_DIR: join(root, 'assets') },
      stdout: 'pipe', stderr: 'pipe',
    })
    const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()])
    expect({ code, stderr }).toEqual({ code: 0, stderr: '' })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
