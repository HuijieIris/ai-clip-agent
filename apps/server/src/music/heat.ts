import { Store, transaction } from '../store'
import type { BgmSettings } from '../../../../packages/shared/music'
import { catalogTrack, library, restoreMusicAssets, saveMusicTrack } from './library'

const events = new Store<{ id: string; trackId: string }>('music_heat_events')

export function updateMusicHeat(trackId: string, delta: 2 | -1, eventId: string) {
  if (trackId.startsWith('original_')) return false
  restoreMusicAssets()
  try {
    return transaction(() => {
      if (events.get(eventId)) return false
      const track = library.get(trackId)
      if (!track || track.removed) return false
      const metadata = catalogTrack(track).metadata
      metadata.hot_score = Math.max(0, Math.min(100, metadata.hot_score + delta))
      saveMusicTrack({ ...track, metadata })
      events.put({ id: eventId, trackId })
      return true
    })
  } catch (error) {
    console.warn('[music] 热度写入失败', error)
    return false
  }
}

export function recordMusicUse(bgm: BgmSettings | undefined, eventId: string) {
  if (bgm?.enabled && bgm.volume > 0 && bgm.end > bgm.start)
    updateMusicHeat(bgm.trackId, 2, eventId)
}
