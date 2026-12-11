export interface MusicTrack { id:string; name:string; url:string; duration:number; bpm:number; mood:string; tags:string[]; source:string; license:string }
export interface BgmSettings { enabled:boolean; trackId:string; volume:number; sourceIn:number; start:number; end:number; fadeIn:number; fadeOut:number; ducking:boolean }
export interface MusicRecommendation { tracks:(MusicTrack & {reason:string})[]; suitable:boolean; summary:string; mood:string; speechRate:number; cutRate:number }

export type VocalType = 'instrumental' | 'foreign_or_hum' | 'chinese_vocal'

export interface MusicCatalogMetadata {
  vocal_type?: VocalType
  scene?: string
  title: string
  artist: string | null
  source: 'builtin' | 'user'
  duration: number
  bpm: number | null
  key: string | null
  energy: number | null
  mood: string[]
  genre: string[]
  chorus_start: number | null
  chorus_end: number | null
  chorus_method: 'pychorus' | 'energy_peak' | null
  hot_score: number
  trend_tags: string[]
  analysis_status: 'pending' | 'ready'
  index_status: 'pending' | 'ready' | 'delete_pending'
  indexed_at: string | null
}

export interface MusicCatalogTrack extends MusicTrack {
  metadata: MusicCatalogMetadata
}
