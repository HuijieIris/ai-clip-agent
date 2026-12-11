import type { MusicCatalogTrack } from '../../../../packages/shared/music'
import type { ClipMusicRecommendation } from './recommendation'
import { defaultMusicBest, rank } from './recommendation'
import type { MotionGitOffer } from './motiongit'

const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

export function mixRecommendations(result: ClipMusicRecommendation, local: MusicCatalogTrack[], remote: MotionGitOffer[], duration: number) {
  const ranked = result.brief ? rank(local, result.brief) : []
  const known = new Set<string>()
  const localPicks: ClipMusicRecommendation['tracks'] = []
  for (const track of [...result.tracks, ...ranked.map(item => item.track), ...local]) {
    const title = normalize(('metadata' in track ? (track as MusicCatalogTrack).metadata.title : track.name) || track.name)
    if (!title || known.has(title)) continue
    known.add(title)
    localPicks.push({ ...track, reason: 'reason' in track ? track.reason as string : '按片段匹配度补足' })
  }
  const localTitles = new Set(local.flatMap(track => [track.name, track.metadata.title]).map(normalize))
  const offer = remote.find(item => !localTitles.has(normalize(item.track.name)) &&
    !localTitles.has(normalize(item.track.metadata.title)) && !local.some(track => track.id === 'music_' + item.digest))
  const tracks = localPicks.slice(0, offer && localPicks.length >= 2 ? 2 : 3)
  if (offer && tracks.length >= 2) {
    const item = { ...offer.track, reason: 'MotionGit 授权素材匹配' }
    const lead = ranked.find(candidate => candidate.track.id === tracks[0].id)
    const runnerUp = ranked.find(candidate => candidate.track.id === tracks[1].id)
    const leadThreshold = Math.max(lead?.score ?? .7, runnerUp?.score ?? .5) + .08
    tracks.splice(offer.score > leadThreshold ? 0 : offer.score > (runnerUp?.score ?? .5) ? 1 : 2, 0, item)
  }
  const lead = tracks[0]
  const best = lead?.id === result.best?.id ? result.best
    : lead ? defaultMusicBest((lead.id === offer?.track.id ? offer.track : local.find(track => track.id === lead.id))!, duration, lead.reason) : null
  return { ...result, best, alternatives: tracks.slice(1).map(({ id, reason }) => ({ id, reason })), tracks }
}
