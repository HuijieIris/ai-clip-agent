import Ajv from 'ajv'

export interface MusicBrief {
  mood: string[]
  energy: number
  bpm_range: [number, number]
  genre: string[]
  vocal: 'none' | 'low' | 'ok'
  structure_hint: string
  need_beat_sync: boolean
  clap_query_en: string
  musicgen_prompt_en: string
  reason: string
}

export interface MusicChoice { id: string; reason: string }
export interface MusicBest extends MusicChoice {
  start_sec: number
  volume: number
  fade_in: number
  fade_out: number
}

interface RerankResult {
  best: MusicBest
  alternatives: MusicChoice[]
  fallback_to_generate: boolean
}

const ajv = new Ajv()
const text = { type: 'string', minLength: 1, maxLength: 500 }
const tags = { type: 'array', items: text, maxItems: 8 }
const number = (minimum: number, maximum: number) => ({ type: 'number', minimum, maximum })
const strict = (properties: Record<string, object>) => ({
  type: 'object', properties, required: Object.keys(properties), additionalProperties: false,
})
const boolean = { type: 'boolean' }
const choice = { id: text, reason: text }

const validBrief = ajv.compile<MusicBrief>(strict({
  mood: tags, energy: number(0, 1),
  bpm_range: { type: 'array', items: number(1, 300), minItems: 2, maxItems: 2 },
  genre: tags, vocal: { enum: ['none', 'low', 'ok'] },
  structure_hint: text, need_beat_sync: boolean, clap_query_en: text,
  musicgen_prompt_en: text, reason: text,
}))
const validRerank = ajv.compile<RerankResult>(strict({
  best: strict({ ...choice, start_sec: number(0, Number.MAX_SAFE_INTEGER), volume: number(.1, .5),
    fade_in: number(0, 10), fade_out: number(0, 10) }),
  alternatives: { type: 'array', items: strict(choice), maxItems: 2 },
  fallback_to_generate: boolean,
}))

export function parseBrief(value: unknown): MusicBrief {
  if (!validBrief(value)) throw new Error(ajv.errorsText(validBrief.errors))
  if (value.bpm_range[0] > value.bpm_range[1]) throw new Error('BPM 区间顺序错误')
  return value
}

export function parseRerank(value: unknown, durations: Map<string, number>, clipDuration: number): RerankResult {
  if (!validRerank(value)) throw new Error(ajv.errorsText(validRerank.errors))
  const ids = [value.best.id, ...value.alternatives.map(item => item.id)]
  if (ids.some(id => !durations.has(id)) || new Set(ids).size !== ids.length) throw new Error('曲目 ID 不在候选中或重复')
  if (Math.round(value.best.start_sec * 1000) >= durations.get(value.best.id)!) throw new Error('音乐入点超出曲目时长')
  if ((value.best.fade_in + value.best.fade_out) * 1000 > clipDuration) throw new Error('淡入淡出总时长超过片段')
  return value
}
