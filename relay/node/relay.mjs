import { mintGemini } from './gemini.mjs'
const limit = 65536
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }
const fail = status => new Response(null, { status, headers })

export const instructions = 'Help draft a meeting checklist. Use add_item only for requested draft items. Keep replies short. Never claim approval. Only manual review can seal a list.'
export function session() {
  return {
    type: 'realtime', model: 'gpt-realtime-2.1', instructions,
    output_modalities: ['audio'], max_output_tokens: 1024,
    truncation: { type: 'retention_ratio', retention_ratio: 0.8 },
    audio: {
      input: {
        transcription: { model: 'gpt-transcribe' },
        turn_detection: { type: 'semantic_vad', eagerness: 'low', interrupt_response: true, create_response: true }
      },
      output: { voice: 'marin' }
    },
    tools: [{
      type: 'function', name: 'add_item', description: 'Append one short draft checklist item.',
      parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false }
    }]
  }
}

async function read(message, signal) {
  const size = message.headers.get('content-length')
  if (!message.body || (size !== null && (!/^\d+$/.test(size) || +size > limit))) throw Error()
  const reader = message.body.getReader()
  const cancel = () => void reader.cancel().catch(() => {})
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const chunks = []
    let bytes = 0
    for (;;) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > limit) { cancel(); throw Error() }
      chunks.push(value)
    }
    signal.throwIfAborted()
    if (!message.headers.has('content-encoding') && size !== null && bytes !== +size) throw Error()
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
  } finally {
    signal.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
}

function validSDP(value) {
  const lines = value.replace(/\r?\n$/, '').split(/\r?\n/)
  const media = lines.filter(line => line.startsWith('m='))
  return lines[0] === 'v=0' && lines.every(line => /^[a-z]=[\x20-\x7e]+$/.test(line))
    && ['o=', 's=', 't=', 'v='].every(prefix => lines.filter(line => line.startsWith(prefix)).length === 1)
    && media.every(line => /^m=(audio|application) \d{1,5} \S+ .+/.test(line))
    && media.filter(line => line.startsWith('m=audio ')).length === 1 && media.length <= 2
}

// Host callbacks are trusted dependencies. No request field can override them.
export function createRelay({ authenticate, claimStart, key: rawKey = process.env.OPENAI_API_KEY, session: config = session(),
  geminiKey = process.env.GEMINI_API_KEY, upstream = fetch, timeout = 20000 } = {}) {
  return async request => {
    try {
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(timeout)])
      const url = new URL(request.url)
      const google = url.pathname === '/api/gemini/token'
      const key = (google ? geminiKey : rawKey)?.trim()
      const token = google || url.pathname === '/api/client_secrets'
      if (!token && url.pathname !== '/api/calls') return fail(404)
      if (request.method !== 'POST') return fail(405)
      const mime = token ? 'application/json' : 'application/sdp'
      const [media, ...params] = (request.headers.get('content-type') || '').toLowerCase().split(';')
      if (url.search || request.headers.has('content-encoding') ||
          media.trim() !== mime || params.length > 1 ||
          params.some(p => !/^charset\s*=\s*(utf-8|"utf-8")$/.test(p.trim()))) return fail(400)
      if (!key || !authenticate || !claimStart) return fail(503)
      const identity = await authenticate(request, signal)
      if (typeof identity !== 'string' || !identity) return fail(401)
      let raw
      try { raw = await read(request, signal) } catch { return fail(signal.aborted ? 503 : 400) }
      if (token ? !/^\{[ \t\r\n]*\}$/.test(raw) : !validSDP(raw)) return fail(400)
      const day = new Date().toISOString().slice(0, 10)
      signal.throwIfAborted()
      const reserved = await claimStart({ identity, day, signal })
      if (reserved !== true) return fail(reserved === false ? 429 : 503)
      signal.throwIfAborted()
      if (google) return Response.json(await mintGemini({ key, upstream, signal, read }), { headers })
      const auth = { Authorization: 'Bearer ' + key }
      let body
      if (token) {
        auth['Content-Type'] = mime
        body = JSON.stringify({ session: config, expires_after: { anchor: 'created_at', seconds: 60 } })
      } else {
        body = new FormData()
        body.set('sdp', raw)
        body.set('session', JSON.stringify(config))
      }
      const result = await upstream('https://api.openai.com/v1/realtime/' + (token ? 'client_secrets' : 'calls'),
        { method: 'POST', headers: auth, body, signal, redirect: 'error', cache: 'no-store' })
      if (!result.ok || result.redirected) { await result.body?.cancel(); return fail(503) }
      const answer = await read(result, signal)
      if (answer.includes(key)) return fail(503)
      if (!token) return validSDP(answer)
        ? new Response(answer, { headers: { ...headers, 'Content-Type': mime } }) : fail(503)
      const { value, expires_at } = JSON.parse(answer)
      if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{12,512}$/.test(value) ||
          !Number.isSafeInteger(expires_at) || expires_at <= Date.now() / 1000) return fail(503)
      return Response.json({ value, expires_at }, { headers })
    } catch { return fail(503) }
  }
}
