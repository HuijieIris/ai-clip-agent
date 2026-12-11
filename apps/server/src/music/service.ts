import { Hono } from 'hono'
import { createHash } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Store, UPLOAD_DIR, projects } from '../store'
import { probe } from '../ffmpeg'
import { viewClip } from '../editing/service'
import { clipDuration } from '../../../../packages/shared/editing'
import { EditError } from '../editing/plan'
import { buildMusicRecommendation, catalogVersion, defaultMusicBest, musicModelConfig, musicSettings } from './recommendation'
import type { ClipMusicRecommendation, MusicContext, MusicInputs } from './recommendation'
import type { BgmSettings } from '../../../../packages/shared/music'
import { catalogTrack, importTrack, library, maxMusicBytes, musicExtension, removeTrack, restoreMusicAssets, saveMusicTrack } from './library'
import { mixRecommendations } from './mix-recommendations'
import { motionGitSource, prepareMotionGit, previewMotionGit, searchMotionGit } from './motiongit'
import { scoutByContext, scoutTrending } from './scout'
import type { ScoutResult } from './scout'
import { updateMusicHeat } from './heat'
import { fetchMusic, sceneForBrief, seedMusic } from './provider'
const automaticScoutAttempts = new Map<string, number>()
const recommendations = new Store<{
  id: string
  revision: number
  catalog_version: string
  fingerprint: string
  created_at: number
  result: ClipMusicRecommendation
}>('music_clip_recommendations')
/** Original, deterministic instrumental synthesis; no external copyrighted recordings. */
export function ensureMusicLibrary(){
 restoreMusicAssets()
 const real = library.all().filter(track => !track.removed && !track.id.startsWith('original_') &&
   existsSync(join(UPLOAD_DIR, track.url.split('/').pop()!)))
 if (real.length) return real.map(catalogTrack)
 const presets=[{id:'ambient',name:'本地合成 · 平稳科技',bpm:84,mood:'平稳',notes:[130.81,164.81,196,246.94]}, {id:'pulse',name:'本地合成 · 科技脉动',bpm:108,mood:'积极',notes:[146.83,174.61,220,261.63]}, {id:'reflect',name:'本地合成 · 深度观察',bpm:68,mood:'克制',notes:[110,130.81,164.81,196]}]
 for(const p of presets){const id=`original_${p.id}`,name=`music_${id}.wav`,path=join(UPLOAD_DIR,name)
  if(!existsSync(path)){
   const rate=22050,seconds=64,n=rate*seconds,buf=Buffer.alloc(44+n*2)
   buf.write('RIFF');buf.writeUInt32LE(36+n*2,4);buf.write('WAVEfmt ',8);buf.writeUInt32LE(16,16);buf.writeUInt16LE(1,20);buf.writeUInt16LE(1,22);buf.writeUInt32LE(rate,24);buf.writeUInt32LE(rate*2,28);buf.writeUInt16LE(2,32);buf.writeUInt16LE(16,34);buf.write('data',36);buf.writeUInt32LE(n*2,40)
   for(let i=0;i<n;i++){const t=i/rate,beat=t*p.bpm/60,f=p.notes[Math.floor(beat/4)%4],phase=beat%1,envelope=Math.exp(-phase*6),fade=Math.min(1,t/2,(seconds-t)/2)
    const value=(Math.sin(2*Math.PI*f*t)*.13+Math.sin(2*Math.PI*f*1.5*t)*.065+Math.sin(2*Math.PI*f*2*t)*.045*envelope)*fade
    buf.writeInt16LE(Math.round(value*32767),44+i*2)
   }writeFileSync(path,buf)
  }
  if(!library.get(id))library.put({id,name:p.name,url:`/files/uploads/${name}`,duration:64000,bpm:p.bpm,mood:p.mood,tags:['科技','AI','机器人','财经','无歌词'],source:'项目本地算法合成，无第三方录音',license:'项目内合成配乐；不代表第三方商业音乐授权'})
 }
 return process.env.MUSIC_LEGACY_FALLBACK === '1' ? library.all().filter(track => !track.removed && track.id.startsWith('original_')).map(catalogTrack) : []
}
export function scheduleMusicSeed() {
  setTimeout(() => {
    void Promise.resolve().then(() => {
      restoreMusicAssets()
      if (process.env.MUSIC_AUTO_SEED !== '1') return
      if (ensureMusicLibrary().filter(track => !track.id.startsWith('original_')).length < 10) return seedMusic()
    }).catch(error => console.warn('[music] 自动建库失败：', error instanceof Error ? error.message : '未知错误'))
  }, 0).unref()
}

const refillAttempts = new Map<string, number>()

async function refillMusic(brief: Parameters<typeof sceneForBrief>[0]) {
  if (process.env.MUSIC_AUTO_REFILL !== '1') return
  const scene = sceneForBrief(brief)
  const key = scene.genre[0]
  const now = Date.now()
  if ((refillAttempts.get(key) ?? 0) > now) return
  refillAttempts.set(key, now + 60_000)
  const signal = AbortSignal.timeout(8_000)
  let onTimeout: () => void = () => {}
  try {
    const timeout = new Promise<void>(resolve => {
      onTimeout = resolve
      signal.addEventListener('abort', onTimeout, { once: true })
    })
    await Promise.race([timeout, fetchMusic(scene, 3, signal).catch(error => {
      console.warn('[music] 在线补歌暂不可用：', error instanceof Error ? error.message : '未知错误')
    })])
    return ensureMusicLibrary()
  } finally {
    signal.removeEventListener('abort', onTimeout)
  }
}

export function resolveBgm(bgm:BgmSettings|undefined,duration:number){
 if(!bgm?.enabled)return undefined
 restoreMusicAssets()
 const track=library.get(bgm.trackId)
 if(!track)throw Error('音乐素材不存在，请重新选择')
 if(![bgm.volume,bgm.sourceIn,bgm.start,bgm.end,bgm.fadeIn,bgm.fadeOut].every(Number.isFinite)||bgm.volume<0||bgm.volume>1||bgm.sourceIn<0||bgm.sourceIn>=track.duration||bgm.start<0||bgm.end<=bgm.start||bgm.end>duration+1||bgm.fadeIn<0||bgm.fadeOut<0||bgm.fadeIn>10000||bgm.fadeOut>10000||typeof bgm.ducking!=='boolean')throw Error('音乐音量、裁剪或应用区间无效')
 const path=join(UPLOAD_DIR,track.url.split('/').pop()!)
 if(!existsSync(path))throw Error('音乐文件已丢失')
 return {...bgm,file:path}
}
export const musicRoutes=new Hono()
musicRoutes.get('/library', c => {
  const query = c.req.query('q')?.trim().toLowerCase()
  const source = c.req.query('source')
  const tag = c.req.query('tag')?.trim().toLowerCase()
  if (source && source !== 'builtin' && source !== 'user') return c.json({ error: '曲目来源无效' }, 400)
  return c.json(ensureMusicLibrary().filter(track => {
    const m = track.metadata
    const tags = [...track.tags, ...m.mood, ...m.genre, ...m.trend_tags]
    return (!source || m.source === source) &&
      (!tag || tags.some(value => value.toLowerCase() === tag)) &&
      (!query || [m.title, m.artist ?? '', ...tags].some(value => value.toLowerCase().includes(query)))
  }))
})
musicRoutes.get('/library/:id', c => {
  restoreMusicAssets()
  const track = library.get(c.req.param('id'))
  return track ? c.json(catalogTrack(track)) : c.json({ error: '曲目不存在' }, 404)
})
musicRoutes.post('/upload', async c => {
  const file = (await c.req.parseBody()).file
  if (!(file instanceof File) || file.size > maxMusicBytes || !musicExtension.test(file.name))
    return c.json({ error: '请上传50MB以内的音频文件' }, 400)
  try {
    return c.json(await importTrack(file.name, new Uint8Array(await file.arrayBuffer()), 'user'))
  } catch (error) {
    return c.json({ error: error instanceof Error && error.message === '该曲目已从曲库移除' ? error.message : '无法读取音频文件' }, 400)
  }
})
musicRoutes.patch('/library/:id', async c => {
  restoreMusicAssets()
  const track = library.get(c.req.param('id'))
  if (!track || track.removed) return c.json({ error: '曲目不存在' }, 404)
  const body = await c.req.json().catch(() => null)
  if (!body || Array.isArray(body) || typeof body !== 'object' ||
      !Object.keys(body).length || Object.keys(body).some(key => key !== 'hot_score' && key !== 'trend_tags'))
    return c.json({ error: '请提供 hot_score 或 trend_tags' }, 400)
  const { hot_score, trend_tags } = body
  if (('hot_score' in body && (!Number.isFinite(hot_score) || hot_score < 0 || hot_score > 100)) ||
      ('trend_tags' in body && (!Array.isArray(trend_tags) || trend_tags.length > 20 ||
        trend_tags.some(tag => typeof tag !== 'string' || !tag.trim() || tag.length > 50))))
    return c.json({ error: '热度应为 0–100，标签最多 20 个，每个不超过 50 字' }, 400)
  const latest = library.get(track.id)
  if (!latest || latest.removed) return c.json({ error: '曲目不存在' }, 404)
  const metadata = catalogTrack(latest).metadata
  if (hot_score !== undefined) metadata.hot_score = hot_score
  if (trend_tags !== undefined) metadata.trend_tags = [...new Set<string>(trend_tags.map((tag: string) => tag.trim()))]
  return c.json(catalogTrack(saveMusicTrack({ ...latest, metadata })))
})
musicRoutes.delete('/library/:id', async c => {
  await removeTrack(c.req.param('id'))
  return c.body(null, 204)
})
function getClip(pid: string, cid: string) {
  const project = projects.get(pid)
  const stored = project?.clips.find(item => item.id === cid)
  if (!project || !stored) throw new EditError('片段不存在', 404)
  return { project, clip: viewClip(project, stored) }
}

function optionalInputs(body: unknown, pid: string, duration: number): MusicInputs & { force?: boolean; discover?: boolean } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new EditError('推荐请求应为 JSON 对象')
  const { video_type, frames, scene_cuts_sec, force, discover } = body as MusicInputs & { force?: boolean; discover?: boolean }
  if (discover !== undefined && typeof discover !== 'boolean') throw new EditError('discover 必须为布尔值')
  if (force !== undefined && typeof force !== 'boolean') throw new EditError('force 必须为布尔值')
  if (video_type !== undefined && (typeof video_type !== 'string' || video_type.length > 100))
    throw new EditError('视频类型无效')
  const framePrefix = `/files/uploads/frames/${pid}_kf`
  if (frames !== undefined && (!Array.isArray(frames) || frames.length > 6 || frames.some(url =>
    typeof url !== 'string' || !url.startsWith(framePrefix) ||
    !/^\d+\.jpg$/.test(url.slice(framePrefix.length)) || !existsSync(join(UPLOAD_DIR, 'frames', url.split('/').pop()!)))))
    throw new EditError('关键帧必须属于当前项目，最多 6 帧')
  if (scene_cuts_sec !== undefined && (!Array.isArray(scene_cuts_sec) || scene_cuts_sec.length > 100 ||
    scene_cuts_sec.some(cut => !Number.isFinite(cut) || cut < 0 || cut > duration / 1000)))
    throw new EditError('镜头切点超出片段范围')
  return { video_type: video_type?.trim(), frames, scene_cuts_sec, force, discover }
}

export async function recommendMusic(pid: string, cid: string, body: unknown = {}, includeMotionGit = true) {
  const { project, clip } = getClip(pid, cid)
  const duration = clipDuration(clip)
  const revision = clip.editPlan?.revision ?? 0
  const transcript = clip.subtitles.map(cue => cue.text).join(' ')
  const spans = clip.editPlan?.spans ?? [{ sourceIn: clip.start, sourceOut: clip.end }]
  const spoken = project.transcript?.filter(cue =>
    spans.some(span => cue.start < span.sourceOut && cue.end > span.sourceIn),
  ).map(cue => cue.text).join(' ') || transcript
  const chineseCharacters = spoken.match(/[\u3400-\u9fff]/g)?.length ?? 0
  const englishWords = spoken.match(/[A-Za-z]+/g)?.length ?? 0
  const { force, discover, ...features } = optionalInputs(body, pid, duration)
  const context: MusicContext = {
    ...features, video_type: features.video_type || project.brand?.channelId || undefined,
    duration, transcript: transcript.slice(0, 24000),
    speechRate: Math.round((chineseCharacters + englishWords) / (duration / 60000)),
    chineseSpeech: chineseCharacters > englishWords,
    cutRate: Math.round((features.scene_cuts_sec?.length ?? Math.max(0, (clip.editPlan?.spans.length ?? 1) - 1)) / (duration / 60000)),
  }
  const localLibrary = () => ensureMusicLibrary().filter(track => track.source !== motionGitSource)
  let tracks = localLibrary()
  const config = musicModelConfig()
  const fingerprint = (version: string) => createHash('sha256').update(JSON.stringify([context, version, config.base, config.model, !!config.key, process.env.MUSIC_MIN_SCORE])).digest('hex')
  const id = `${pid}:${cid}`
  const remote = includeMotionGit ? searchMotionGit(context, id, clip.title) : Promise.resolve([])
  const mixed = async (result: ClipMusicRecommendation) => mixRecommendations(result, tracks, await remote, duration)
  const saved = recommendations.get(id)
  const needsRefill = process.env.MUSIC_AUTO_REFILL === '1' &&
    (tracks.filter(track => !track.id.startsWith('original_')).length < 5 || saved?.result.fallback_to_generate)
  if (!force && !discover && saved?.fingerprint === fingerprint(catalogVersion(tracks)) && saved.revision === revision &&
      (!needsRefill || Date.now() - saved.created_at < 60_000) &&
      !['brief_failed', 'rerank_failed'].includes(saved.result.fallback_reason ?? ''))
    return mixed(saved.result)
  const previousBestId = force ? saved?.result.best?.id : undefined
  let result = await buildMusicRecommendation(context, tracks, previousBestId, process.env.MUSIC_AUTO_REFILL === '1' ? async brief => {
    tracks = (await refillMusic(brief))?.filter(track => track.source !== motionGitSource) ?? tracks
    return tracks
  } : undefined)
  let discovery: ScoutResult | undefined
  const auto = process.env.MUSIC_AUTO_DISCOVER !== '0' && !!Bun.which('yt-dlp') && !!config.key &&
    Date.now() - (automaticScoutAttempts.get(id) ?? 0) >= 5 * 60_000
  if (discover || (auto && result.fallback_to_generate)) {
    if (automaticScoutAttempts.size >= 500) automaticScoutAttempts.delete(automaticScoutAttempts.keys().next().value!)
    automaticScoutAttempts.set(id, Date.now())
    const signal = AbortSignal.timeout(85_000)
    const deadline = discover ? signal : AbortSignal.timeout(12_000)
    let onTimeout = () => {}
    try {
      const timeout = new Promise<ScoutResult>(resolve => {
        onTimeout = () => resolve({ added: [], failed: [{ title: '', reason: discover
          ? '找歌超时，已保留本地推荐' : '已返回本地推荐，AI 正在后台找歌' }] })
        deadline.addEventListener('abort', onTimeout, { once: true })
      })
      discovery = await Promise.race([timeout, scoutByContext(
        result.brief ?? [context.video_type, clip.title].filter(Boolean).join(' · '), [], 2, signal,
      )])
    } catch (error) {
      discovery = { added: [], failed: [{ title: '', reason: error instanceof Error ? error.message : '找歌失败' }] }
    } finally {
      deadline.removeEventListener('abort', onTimeout)
    }
    if (discovery.added.length) {
      tracks = localLibrary()
      result = await buildMusicRecommendation(context, tracks, previousBestId).catch(() => result)
    }
  }
  let available = localLibrary()
  if (result.best?.id.startsWith('original_') && available.some(track => !track.id.startsWith('original_'))) {
    tracks = available
    result = await buildMusicRecommendation(context, tracks, previousBestId)
    available = localLibrary()
  }
  if ((getClip(pid, cid).clip.editPlan?.revision ?? 0) !== revision)
    throw new EditError('片段已更新，请重新推荐', 409)
  // Concurrent additions can invalidate the cache without invalidating usable picks.
  if (result.tracks.some(track => !available.some(item => item.id === track.id)))
    throw new EditError('推荐曲目已更新，请重新推荐', 409)
  if (previousBestId && result.best?.id && result.best.id !== previousBestId && saved &&
      updateMusicHeat(previousBestId, -1, `rerank:${id}:${saved.created_at}`)) {
    tracks = tracks.map(track => track.id === previousBestId ? catalogTrack(library.get(track.id)!) : track)
  }
  const catalog_version = catalogVersion(tracks)
  recommendations.put({ id, revision, catalog_version, fingerprint: fingerprint(catalog_version), created_at: Date.now(), result })
  const combined = await mixed(result)
  return discovery ? { ...combined, discovery } : combined
}

musicRoutes.get('/motiongit/:id/preview', c => previewMotionGit(c.req.param('id')))
musicRoutes.post('/recommend/:pid/:cid/prepare', async c => {
  const { pid, cid } = c.req.param()
  getClip(pid, cid)
  const body = await c.req.json().catch(() => null)
  if (!body || typeof body.trackId !== 'string') throw new EditError('请提供曲目 ID')
  return c.json(await prepareMotionGit(body.trackId, `${pid}:${cid}`))
})

musicRoutes.post('/discover', async c => {
  const raw = await c.req.text()
  let body: { topic?: unknown; count?: unknown }
  try { body = raw.trim() ? JSON.parse(raw) : {} }
  catch { throw new EditError('找歌请求 JSON 无效') }
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      (body.topic !== undefined && (typeof body.topic !== 'string' || body.topic.length > 300)) ||
      (body.count !== undefined && (typeof body.count !== 'number' || !Number.isInteger(body.count) || body.count < 1 || body.count > 5)))
    throw new EditError('主题最多 300 字，曲目数量为 1–5')
  const topic = typeof body.topic === 'string' ? body.topic.trim() : ''
  const count = typeof body.count === 'number' ? body.count : undefined
  try {
    return c.json(topic ? await scoutByContext(topic, [], count ?? 3) : await scoutTrending(count))
  } catch (error) {
    return c.json({ added: [], failed: [{ title: '', reason: error instanceof Error ? error.message : '找歌失败' }] }, 502)
  }
})

musicRoutes.post('/recommend/:pid/:cid', async c => {
  const raw = await c.req.text()
  let body: unknown = {}
  try {
    if (raw.trim()) body = JSON.parse(raw)
  } catch {
    throw new EditError('推荐请求 JSON 无效')
  }
  return c.json(await recommendMusic(c.req.param('pid'), c.req.param('cid'), body))
})

musicRoutes.get('/recommend/:pid/:cid', c => {
  const { pid, cid } = c.req.param()
  const { clip } = getClip(pid, cid)
  const saved = recommendations.get(`${pid}:${cid}`)
  if (!saved) return c.json(null)
  const { result, revision, catalog_version, created_at } = saved
  return c.json({ ...result, revision, catalog_version, created_at,
    stale: revision !== (clip.editPlan?.revision ?? 0) || catalog_version !== catalogVersion(ensureMusicLibrary()) })
})

musicRoutes.patch('/recommend/:pid/:cid/selection', async c => {
  const { pid, cid } = c.req.param()
  const body = await c.req.json().catch(() => null)
  if (!body || typeof body.trackId !== 'string' || !Number.isInteger(body.expectedRevision))
    throw new EditError('请提供 trackId 和 expectedRevision')
  const { clip } = getClip(pid, cid)
  if (!clip.packaging) throw new EditError('片段尚未准备包装', 409)
  if ((clip.editPlan?.revision ?? 0) !== body.expectedRevision) throw new EditError('片段已更新，请刷新后重试', 409)
  restoreMusicAssets()
  const id = body.trackId.startsWith('motiongit_')
    ? (await prepareMotionGit(body.trackId, `${pid}:${cid}`)).id : body.trackId
  const track = library.get(id)
  if (!track || track.removed) throw new EditError('曲目不可用', 404)
  const duration = clipDuration(clip)
  const saved = recommendations.get(`${pid}:${cid}`)
  const currentBest = saved && saved.revision === body.expectedRevision && saved.result.best?.id === track.id ? saved.result.best : null
  const best = currentBest ?? defaultMusicBest(catalogTrack(track), duration, '手动选择')
  const { editClip } = await import('../editing/service')
  const bgm = musicSettings(best, duration)
  resolveBgm(bgm, duration)
  const updated = editClip(pid, cid, { type: 'packaging', packaging: { ...clip.packaging, bgm }, expectedRevision: body.expectedRevision })
  return c.json({ bgm, revision: updated.editPlan?.revision ?? 0 })
})

export async function autoMusic(pid: string, cid: string) {
  const stored = projects.get(pid)?.clips.find(clip => clip.id === cid)
  if (!stored?.packaging || stored.packaging.bgm) return
  const revision = getClip(pid, cid).clip.editPlan?.revision ?? 0
  const recommendation = await recommendMusic(pid, cid, {}, false)
  if (!recommendation.best) return
  const { editClip } = await import('../editing/service')
  const { clip } = getClip(pid, cid)
  if (!clip.packaging || clip.packaging.bgm || (clip.editPlan?.revision ?? 0) !== revision) return
  const bgm = musicSettings(recommendation.best, clipDuration(clip), !recommendation.best.id.startsWith('original_') || recommendation.suitable)
  const updated = editClip(pid, cid, { type: 'packaging', packaging: { ...clip.packaging, bgm }, expectedRevision: revision })
  const id = `${pid}:${cid}`
  if (recommendations.get(id)?.revision === revision) recommendations.patch(id, { revision: updated.editPlan?.revision ?? revision })
}
