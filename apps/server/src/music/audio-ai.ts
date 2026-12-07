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
