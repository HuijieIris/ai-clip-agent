import { afterEach, expect, test } from 'bun:test'
import type { MusicCatalogTrack } from '../../../packages/shared/music'
import { buildMusicRecommendation } from '../src/music/recommendation'

const context = { transcript: '介绍芯片', duration: 16000, speechRate: 120, cutRate: 2 }
const brief = { mood: ['calm'], energy: .4, bpm_range: [80, 110], genre: ['electronic'], vocal: 'none',
  structure_hint: '平稳', need_beat_sync: false, clap_query_en: 'calm electronic', musicgen_prompt_en: 'calm', reason: '适合口播' }
const track = (id: string, bpm = 95, indexed = false): MusicCatalogTrack => ({
  id, name: id, url: '', duration: 30000, bpm, mood: '', tags: [], source: 'builtin', license: 'fixture',
  metadata: { title: id, artist: null, source: 'builtin', duration: 30000, bpm, key: null, energy: .4,
    mood: [], genre: [], chorus_start: 3000, chorus_end: 10000, chorus_method: 'energy_peak',
    hot_score: 0, trend_tags: [], analysis_status: 'ready', index_status: indexed ? 'ready' : 'pending', indexed_at: null },
})
const best = (id: string) => ({ id, reason: '适合口播', start_sec: 3, volume: .2, fade_in: 1, fade_out: 1 })
const keys = ['MUSIC_API_KEY', 'MUSIC_BASE_URL', 'AUDIO_AI_URL', 'MUSIC_MIN_SCORE'] as const
const original = Object.fromEntries(keys.map(key => [key, process.env[key]]))
let server: ReturnType<typeof Bun.serve>
afterEach(() => {
  server?.stop(true)
  for (const key of keys) {
    if (original[key] === undefined) delete process.env[key]
    else process.env[key] = original[key]
  }
})

function mock(options: { malformed?: boolean; failure?: boolean; invalidRerank?: boolean; vectors?: boolean } = {}) {
  const seen: string[] = []
  const ranked: string[][] = []
  server = Bun.serve({ port: 0, hostname: '127.0.0.1', async fetch(req) {
    const path = new URL(req.url).pathname
    if (path === '/embed/text') return Response.json({ embedding: [1, 0], dimension: 2, model_id: 'test' })
    if (path === '/index/search') return options.vectors
      ? Response.json([{ id: 'b', similarity: .99 }, { id: 'a', similarity: .25 }, { id: 'deleted', similarity: 1 }])
      : new Response(null, { status: 503 })
    const { messages } = await req.json() as { messages: { content: string }[] }
    const { input } = JSON.parse(messages[1].content)
    const stage = input.candidates_json ? 'rerank' : 'brief'
    seen.push(stage)
    if (options.failure) return new Response(null, { status: 503 })
    if (stage === 'brief' && options.malformed && seen.length < 3)
      return Response.json({ choices: [{ message: { content: seen.length === 1 ? 'not json' : '{}' } }] })
    const candidates: { id: string }[] = input.candidates_json ?? []
    if (stage === 'rerank') ranked.push(candidates.map(item => item.id))
    const result = stage === 'brief' ? brief : {
      best: best(options.invalidRerank ? 'invented' : candidates[0].id),
      alternatives: candidates.slice(1, 3).map(item => ({ id: item.id, reason: '备选' })),
      fallback_to_generate: false,
    }
    return Response.json({ choices: [{ message: { content: JSON.stringify(result) } }] })
  } })
  process.env.MUSIC_API_KEY = 'mock'
  process.env.MUSIC_BASE_URL = server.url.origin
  process.env.AUDIO_AI_URL = server.url.origin
  process.env.MUSIC_MIN_SCORE = '.35'
  return { seen, ranked }
}

test('规则粗排取前五，空标签的 BPM 匹配曲目仍可排首位', async () => {
  const { ranked } = mock()
  const result = await buildMusicRecommendation(context, [track('slow', 35), track('fit'), ...Array.from({ length: 5 }, (_, i) => track('fast' + i, 170 + i))])
  expect(result.mode).toBe('rule')
  expect(result.best?.id).toBe('fit')
  expect(result.alternatives).toHaveLength(2)
  expect(ranked[0]).toHaveLength(5)
})

test('真歌不足或规则分偏低时，在线补充的曲目参与当前轮精选', async () => {
  const { ranked } = mock()
  const refill = async (input: typeof brief) => {
    expect(input.genre).toEqual(['electronic'])
    return [track('remote')]
  }
  const cold = await buildMusicRecommendation(context, [track('original_pulse')], undefined, refill)
  expect(cold.best?.id).toBe('remote')
  process.env.MUSIC_MIN_SCORE = '.9'
  const weak = Array.from({ length: 5 }, (_, i) => track(`slow${i}`, 20))
  await buildMusicRecommendation(context, weak, undefined, refill)
  expect(ranked).toEqual([['remote'], ['remote']])
})

test('中文口播只对中文歌词适度降权，并按人声类型约束混音音量', async () => {
  const { ranked } = mock()
  const chinese = track('a-chinese')
  chinese.metadata.vocal_type = 'chinese_vocal'
  const foreign = track('b-foreign')
  foreign.metadata.vocal_type = 'foreign_or_hum'
  const instrumental = track('c-instrumental')
  instrumental.metadata.vocal_type = 'instrumental'
  const tracks = [chinese, foreign, instrumental]
  const dense = await buildMusicRecommendation({ ...context, speechRate: 300 }, tracks)
  expect(ranked[0]).toEqual(['b-foreign', 'c-instrumental', 'a-chinese'])
  expect(dense.best?.volume).toBe(.18)
  const slow = await buildMusicRecommendation({ ...context, speechRate: 80 }, tracks)
  expect(slow.best?.id).toBe('a-chinese')
  expect(slow.best?.volume).toBe(.15)
})

test('坏 JSON 和坏 Schema 后第三次成功，只有一首时备选为空', async () => {
  const { seen } = mock({ malformed: true })
  const result = await buildMusicRecommendation(context, [track('only')])
  expect(seen).toEqual(['brief', 'brief', 'brief', 'rerank'])
  expect(result.best).toEqual(best('only'))
  expect(result.alternatives).toEqual([])
})

test('空曲库不调用模型，返回生成兜底标志', async () => {
  const { seen } = mock()
  const result = await buildMusicRecommendation(context, [])
  expect(seen).toEqual([])
  expect(result.best).toBeNull()
  expect(result.fallback_to_generate).toBe(true)
})

test('上游失败时使用规则第一名及默认混音参数', async () => {
  mock({ failure: true })
  const result = await buildMusicRecommendation(context, [track('slow', 30), track('fit')])
  expect(result.fallback_reason).toBe('brief_failed')
  expect(result.best).toMatchObject({ id: 'fit', start_sec: 3, volume: .2, fade_in: 1, fade_out: 1 })
})

test('CLAP 自动切换并滤掉已删除曲目，索引不可用时自动退回规则', async () => {
  const tracks = [track('a', 95, true), track('b', 95, true)]
  mock({ vectors: true })
  const result = await buildMusicRecommendation(context, tracks)
  expect(result.mode).toBe('clap')
  expect(result.best?.id).toBe('b')
  server.stop(true)
  mock()
  const degraded = await buildMusicRecommendation(context, tracks)
  expect(degraded.mode).toBe('rule')
  expect(degraded.best?.id).toBe('a')
})

test('精选三次校验失败后提交规则首位，即使向量候选排名不同', async () => {
  const { seen } = mock({ vectors: true, invalidRerank: true })
  const result = await buildMusicRecommendation(context, [track('a', 95, true), track('b', 95, true)])
  expect(seen).toEqual(['brief', 'rerank', 'rerank', 'rerank'])
  expect(result.mode).toBe('rule')
  expect(result.fallback_reason).toBe('rerank_failed')
  expect(result.best?.id).toBe('a')
})
