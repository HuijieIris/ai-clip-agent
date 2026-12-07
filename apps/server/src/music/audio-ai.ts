type JsonObject = Record<string, unknown>

export async function audioAI(path: string, method: string, body?: JsonObject): Promise<unknown> {
  const base = process.env.AUDIO_AI_URL
  if (!base) throw new Error('Audio AI service is not configured')
  const configuredTimeout = Number(process.env.AUDIO_AI_TIMEOUT_MS)
  const timeout = Number.isInteger(configuredTimeout) && configuredTimeout > 0 ? configuredTimeout : 60_000
  const response = await fetch(new URL(path, base), {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeout),
  })
  if (!response.ok) throw new Error(`Audio AI returned HTTP ${response.status}`)
  return response.status === 204 ? null : response.json()
}

export async function searchMusicVectors(text: string): Promise<Map<string, number>> {
  const { embedding, dimension, model_id } = await audioAI('/embed/text', 'POST', { text }) as JsonObject
  if (!Array.isArray(embedding) || !embedding.length || embedding.length > 4096 ||
      embedding.length !== dimension || !embedding.every(Number.isFinite) ||
      typeof model_id !== 'string' || !model_id) throw new Error('文本向量无效')
  const hits = await audioAI('/index/search', 'POST', { embedding, model_id, limit: 20 })
  if (!Array.isArray(hits) || hits.length > 20 || hits.some(hit =>
    typeof hit?.id !== 'string' || !Number.isFinite(hit.similarity) ||
    hit.similarity < -1.001 || hit.similarity > 1.001)) throw new Error('向量检索结果无效')
  return new Map(hits.map(hit => [hit.id, Math.min(1, Math.max(0, hit.similarity))]))
}
