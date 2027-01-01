// Runs a real provider adapter and its real AudioWorklet processors on a virtual clock.
// The microphone mix, speaker, network and provider are simulated. Nothing opens hardware or a network.
import { random, rms, voice, fan } from './signals.mjs'

const quantum = 128
const flush = (immediate => () => new Promise(resolve => immediate(resolve)))(setImmediate)
const samplesOf = (rate, ms) => Math.round(rate * ms / 1000)

// Ordered by due time, then by arrival. Person-initiated events run before queued messages, as browsers allow.
function queue() {
  let tasks = [], order = 0
  return {
    now: 0, busyUntil: 0,
    add(at, run, { every, user = false } = {}) {
      tasks.push({ at, run, every, user, id: ++order, order })
      return order
    },
    remove(id) { tasks = tasks.filter(t => t.id !== id) },
    get repeating() { return tasks.filter(t => t.every).length },
    take() {
      if (this.now < this.busyUntil) return
      let best
      for (const t of tasks) {
        if (t.at > this.now) continue
        if (!best || (t.user !== best.user ? t.user : t.at !== best.at ? t.at < best.at : t.order < best.order)) best = t
      }
      if (!best) return
      if (best.every) Object.assign(best, { at: this.now + best.every, order: ++order })
      else this.remove(best.id)
      return best.run
    }
  }
}

const loaded = new Map()
async function load(source) {
  if (loaded.has(source)) return loaded.get(source)
  const at = name => new URL('browser/variant-a-pill/' + name, source).href
  const processors = new Map()
  globalThis.AudioWorkletProcessor = class { port = globalThis.nextPort }
  globalThis.registerProcessor = (name, type) => processors.set(name, type)
  await import(at('pcm.mjs') + '?worklet')
  try { await import(at('gate.mjs') + '?worklet') } catch (error) { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error }
  delete globalThis.registerProcessor
  const shared = await import(at('lookahead.mjs')).catch(() => ({}))
  const kit = { processors, lookahead: shared.lookahead, session: await import(at('session.mjs')),
    openai: (await import(at('voice.mjs'))).openai, gemini: (await import(at('gemini.mjs'))).gemini }
  loaded.set(source, kit)
  return kit
}

const expand = list => (list ?? []).flatMap(item => Array.from({ length: item.repeat ?? 1 },
  (_, i) => ({ ...item, at: item.at + i * (item.every ?? 0), index: i })))

// Negative controls replace only the decision. Buffers, messages and graph stay real.
const controls = {
  open: () => Object.assign(() => true, { reset() {} }),
  closed: () => Object.assign(() => false, { reset() {} })
}

export async function simulate({ source, fixture, settings, provider, rate, capture, control, seed = 7 }) {
  const kit = await load(source), google = provider === 'gemini'
  const remote = { ...settings.provider, ...fixture.provider }
  const jitter = random(seed), main = queue(), server = queue(), toAudio = []
  const total = Math.ceil(samplesOf(rate, fixture.durationMs) / quantum) * quantum
  const near = expand(fixture.near).map((n, i) => ({ ...n, end: n.at + n.ms, n: i }))
  const clean = new Float32Array(total), mic = new Float32Array(total), speaker = new Float32Array(total)
  for (const n of near) clean.set(voice(rate, n.ms, { ...n, seed: 100 + n.n }).subarray(0, Math.max(0, total - samplesOf(rate, n.at))), samplesOf(rate, n.at))
  const bed = fan(rate, total, settings.room.noise, 3)
  const blower = fixture.fan ? fan(rate, total, fixture.fan, 4) : null
  const echoGain = (fixture.echo ?? 0) / .1, echoDelay = samplesOf(rate, settings.room.echoDelayMs)
  const outRate = google ? 16000 : rate
  const out = new Float32Array(samplesOf(outRate, fixture.durationMs) + outRate)
  const log = { replies: [], onsets: [], loud: [], ended: null, drafts: 0, late: 0 }
  const now = () => main.now

  // Simulated provider: energy detection on what the client actually sent, then fixed delays plus seeded jitter.
  let loud = 0, quiet = 0, talking = false, hop = [], arrival = 0, active, waiting
  const deliver = (message, at = server.now + remote.networkMs + jitter() * remote.jitterMs, reply) => {
    arrival = Math.max(arrival, at)
    main.add(arrival, () => world.receive(message, reply))
    return arrival
  }
  function startReply(ms, scripted) {
    const index = log.replies.length
    const reply = active = { id: 'r' + index, ms, scripted, first: null, last: null }
    log.replies.push(reply)
    const data = voice(google ? 24000 : rate, ms, { level: .1, pitch: 210, seed: 500 + index })
    if (google) {
      const size = 2400
      reply.arrives = null
      for (let i = 0; i * size < data.length; i++) {
        server.add(server.now + i * 100 / remote.replySpeed, () => {
          if (reply.cutAt !== undefined) return
          const part = data.subarray(i * size, (i + 1) * size), bytes = new DataView(new ArrayBuffer(part.length * 2))
          part.forEach((x, k) => bytes.setInt16(k * 2, Math.round(x * 32767), true))
          const at = deliver({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000',
            data: Buffer.from(bytes.buffer).toString('base64') } }] } } }, undefined, reply)
          reply.arrives ??= at
          if ((i + 1) * size >= data.length) deliver({ serverContent: { turnComplete: true } })
        })
      }
    } else {
      reply.arrives = server.now + remote.networkMs
      reply.data = data
      deliver({ type: 'response.created', response: { id: reply.id } })
      deliver({ type: 'output_audio_buffer.started', response_id: reply.id })
      server.add(server.now + 300, () => {
        if (reply.cutAt === undefined) deliver({ type: 'response.done', response: { id: reply.id, status: 'completed', output: [] } })
      })
    }
    server.add(server.now + ms, () => {
      if (active === reply) active = undefined
      if (!google && reply.cutAt === undefined) deliver({ type: 'output_audio_buffer.stopped', response_id: reply.id })
    })
  }
  function speechStarted(heard) {
    log.onsets.push(heard)
    server.remove(waiting)
    if (!remote.bargeIn) return
    if (!google) deliver({ type: 'input_audio_buffer.speech_started' })
    const reply = active
    active = undefined
    if (!reply) return
    reply.heardCut = heard
    if (google) reply.cutAt = deliver({ serverContent: { interrupted: true } })
    else {
      reply.cutAt = server.now + remote.networkMs
      deliver({ type: 'output_audio_buffer.cleared', response_id: reply.id })
      deliver({ type: 'response.done', response: { id: reply.id, status: 'cancelled' } })
    }
  }
  function hear(x) {
    hop.push(x)
    if (hop.length < outRate / 50) return
    const level = rms(hop)
    hop = []
    if (level >= remote.vadLevel) {
      quiet = 0
      log.loud.push(now())
      if (++loud === remote.vadMs / 20 && !talking) {
        talking = true
        const heard = now()
        server.add(now() + remote.networkMs, () => speechStarted(heard))
      }
      return
    }
    loud = 0
    quiet += 20
    if (talking && quiet >= remote.endSilenceMs) {
      talking = false
      server.add(now() + remote.networkMs, () => {
        if (!google && remote.bargeIn) deliver({ type: 'input_audio_buffer.speech_stopped' })
        if (remote.autoReply) waiting = server.add(server.now + remote.thinkMs, () => startReply(remote.replyMs))
      })
    }
  }

  // Minimal Web Audio graph. Each node renders one 128-sample block per quantum.
  const nodes = [], tracks = []
  let position = 0, packetTime, outCursor = 0, playingReply
  const blank = new Float32Array(quantum)
  const node = (render, extra = {}) => {
    const n = { inputs: [], out: new Float32Array(quantum), at: -1, ...extra,
      connect(next) { next.inputs.push(n); return next },
      disconnect() { for (const other of nodes) other.inputs = other.inputs.filter(x => x !== n) },
      pull() {
        if (n.at === position) return n.out
        n.at = position
        let input = blank
        if (n.inputs.length) {
          input = new Float32Array(quantum)
          for (const from of n.inputs) { const block = from.pull(); for (let i = 0; i < quantum; i++) input[i] += block[i] }
        }
        render(input, n.out, n)
        return n.out
      } }
    nodes.push(n)
    return n
  }
  const track = kind => {
    const t = { kind, enabled: true, readyState: 'live', stop() { this.readyState = 'ended' },
      getSettings: () => ({ deviceId: 'mic', groupId: 'g1' }) }
    tracks.push(t)
    return t
  }
  const streamOf = t => ({ getTracks: () => [t], getAudioTracks: () => [t] })
  const micTrack = track('mic')
  const contexts = []
  class Context {
    constructor() { contexts.push(this) }
    sampleRate = rate
    state = 'running'
    destination = node((input, output) => output.set(input))
    audioWorklet = { addModule: async () => {} }
    get currentTime() { return position / rate }
    async resume() {}
    async close() { this.state = 'closed' }
    createMediaStreamSource() {
      return node((_, output) => {
        if (micTrack.enabled && micTrack.readyState === 'live') output.set(mic.subarray(position, position + quantum))
        else output.fill(0)
      })
    }
    createAnalyser() {
      let ring = new Float32Array(32768), at = 0
      return Object.assign(node((input, output) => {
        for (const x of input) { ring[at] = x; at = (at + 1) % ring.length }
        output.set(input)
      }), { fftSize: 2048, getFloatTimeDomainData(data) {
        for (let i = 0; i < data.length; i++) data[i] = ring[(at - data.length + i + ring.length) % ring.length]
      } })
    }
    createDelay() {
      const ring = new Float32Array(rate)
      let at = 0
      const n = node((input, output) => {
        const held = Math.round(n.delayTime.value * rate)
        for (let i = 0; i < quantum; i++) { ring[at] = input[i]; output[i] = ring[(at - held + rate) % rate]; at = (at + 1) % rate }
      }, { delayTime: { value: 0 } })
      return n
    }
    createGain() {
      let target, ease = 0
      const n = node((input, output) => {
        for (let i = 0; i < quantum; i++) {
          if (target !== undefined) n.gain.value += (target - n.gain.value) * ease
          output[i] = input[i] * n.gain.value
        }
      }, { gain: { value: 1, setTargetAtTime(value, _, seconds) { target = value; ease = 1 - Math.exp(-1 / (rate * seconds)) },
        cancelScheduledValues() { target = undefined }, setValueAtTime(value) { this.value = value } } })
      return n
    }
    createMediaStreamDestination() {
      const t = track('outbound')
      return Object.assign(node((input, output) => output.set(input)), { stream: streamOf(t), track: t })
    }
    createBuffer(_, length, bufferRate) {
      const data = new Float32Array(length)
      return { length, duration: length / bufferRate, rate: bufferRate, getChannelData: () => data }
    }
    createBufferSource() {
      let when, over = false
      const reply = playingReply
      const n = node((_, output) => {
        output.fill(0)
        if (when === undefined || over) return
        const data = n.buffer.getChannelData(0)
        for (let i = 0; i < quantum; i++) {
          const p = ((position + i) / rate - when) * n.buffer.rate, k = Math.floor(p)
          if (k < 0) continue
          if (k >= data.length) { finish(); break }
          output[i] = data[k] + ((data[k + 1] ?? data[k]) - data[k]) * (p - k)
        }
        if (reply) audible(reply, output)
      }, { start(at) { when = at }, stop() { finish() } })
      function finish() {
        if (over) return
        over = true
        main.add(now(), () => n.onended?.())
        server.add(now(), () => { n.disconnect(); nodes.splice(nodes.indexOf(n), 1) })
      }
      return n
    }
  }
  function audible(reply, block) {
    for (let i = 0; i < quantum; i++) {
      if (Math.abs(block[i]) < .001) continue
      const at = (position + i) * 1000 / rate
      reply.first ??= at
      reply.last = at
      if (log.stoppedAt !== undefined && at > log.stoppedAt + 3) log.late++
    }
  }
  class WorkletNode {
    constructor(ctx, name) {
      const Processor = kit.processors.get(name)
      const inner = { postMessage: data => {
        const at = now()
        main.add(at, () => { packetTime = at; try { port.onmessage?.({ data }) } finally { packetTime = undefined } })
      } }
      const port = { postMessage: data => toAudio.push(() => inner.onmessage?.({ data: structuredClone(data) })) }
      globalThis.sampleRate = ctx.sampleRate
      globalThis.nextPort = inner
      const processor = new Processor()
      if (control) {
        processor.core = kit.lookahead(name === 'gate' ? ctx.sampleRate : 16000, controls[control])
        processor.restart?.()
      }
      return node((input, output) => { output.fill(0); processor.process([[input]], [[output]]) }, { port })
    }
  }

  const element = { muted: false, srcObject: null, paused: true, pause() { this.paused = true }, async play() { this.paused = false } }
  const count = () => { if (log.stoppedAt !== undefined) log.late++ }
  const world = {}
  const channel = { readyState: 'connecting', close() { this.readyState = 'closed' }, send: count }
  let sender
  class Peer {
    addTrack(t) { sender = t }
    getReceivers() { return [] }
    close() { sender = undefined }
    createDataChannel() { return channel }
    createOffer() {}
    setLocalDescription() { this.localDescription = { sdp: 'offer' } }
    setRemoteDescription() {
      main.add(now(), () => {
        this.ontrack({ track: track('reply') })
        channel.readyState = 'open'
        channel.onopen()
      })
    }
  }
  class Socket {
    readyState = 1
    bufferedAmount = 0
    constructor() {
      world.socket = this
      main.add(now(), () => { this.onopen(); this.onmessage({ data: '{"setupComplete":{}}' }) })
    }
    close() { this.readyState = 3 }
    send(text) {
      count()
      const audio = JSON.parse(text).realtimeInput?.audio
      if (!audio) return
      const pcm = Buffer.from(audio.data, 'base64')
      // A packet leaves the audio thread as soon as its last sample arrives.
      const start = Math.round(((packetTime ?? now()) - 20) * 16)
      if (Math.abs(start - outCursor) > 80) outCursor = Math.max(outCursor, start)
      for (let i = 0; i < pcm.length; i += 2) {
        const x = pcm.readInt16LE(i) / 32767
        if (outCursor >= 0 && outCursor < out.length) out[outCursor] = x
        outCursor++
        if (x && log.freshAt !== undefined) log.leaked = Math.max(log.leaked ?? 0, Math.abs(x))
        hear(x)
      }
    }
  }
  world.receive = (message, reply) => {
    playingReply = reply
    try { (google ? world.socket.onmessage : channel.onmessage)?.({ data: JSON.stringify(message) }) } finally { playingReply = undefined }
  }
  const media = Object.assign(new EventTarget(), { list: [{ kind: 'audioinput', deviceId: 'mic', groupId: 'g1' },
    { kind: 'audiooutput', deviceId: 'speaker', groupId: 'g1' }],
    getUserMedia: async () => streamOf(micTrack), async enumerateDevices() { return [...this.list] } })
  const document = Object.assign(new EventTarget(), { hasFocus: () => true, hidden: false })
  const fakes = { AudioContext: Context, AudioWorkletNode: WorkletNode, RTCPeerConnection: Peer, WebSocket: Socket, document,
    window: new EventTarget(), navigator: { mediaDevices: media },
    MediaStream: class { constructor(list) { Object.assign(this, streamOf(list[0])) } },
    fetch: async () => google ? Response.json({ token: 'auth_tokens/simulated', setup: {} }) : { ok: true, text: async () => 'answer' },
    setTimeout: (run, ms = 0) => main.add(now() + ms, run), clearTimeout: id => main.remove(id),
    setInterval: (run, ms) => main.add(now() + ms, run, { every: ms }), clearInterval: id => main.remove(id) }
  const before = Object.keys(fakes).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)])
  const clocks = [[performance, 'now', performance.now], [Date, 'now', Date.now]]
  for (const [name, value] of Object.entries(fakes)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  performance.now = now
  Date.now = () => 1.7e12 + now()

  const tool = Promise.withResolvers()
  let session
  const actions = {
    mute: () => session.setMuted(true),
    unmute() { session.setMuted(false); log.freshAt = now() },
    'device.added'() {
      media.list = [...media.list, { kind: 'audiooutput', deviceId: 'new' + now(), groupId: 'g2' }]
      media.dispatchEvent(new Event('devicechange'))
      // Devices are listed asynchronously, so the reset follows in the same turn of the event loop.
      queueMicrotask(() => queueMicrotask(() => { log.freshAt = now() }))
    },
    // The labeled speech that follows is new, so leak detection ends here.
    speech() { log.freshAt = undefined },
    tool: () => world.receive(google ? { toolCall: { functionCalls: [{ id: 'late', name: 'add_item', args: {} }] } }
      : { type: 'response.done', response: { id: 'tool', status: 'completed',
        output: [{ type: 'function_call', call_id: 'late', name: 'add_item', arguments: '{}' }] } }),
    'tool.resolve': () => tool.resolve(),
    stop() {
      const begun = now()
      log.release = session.stop()
      log.stoppedAt = begun
      log.releaseMs = now() - begun
      log.openTracks = tracks.filter(t => t.kind !== 'reply' && t.readyState === 'live').length
      log.openContexts = contexts.filter(c => c.state !== 'closed').length
      log.repeatingTimers = main.repeating
    }
  }
  try {
    session = kit.session.createVoiceSession({ adapter: google ? kit.gemini : kit.openai, audio: element, capture,
      status: count, transcript: count, ended: reason => { log.ended = reason; log.endedAt = now() },
      execute: (call, signal, commit) => tool.promise.then(() => commit(() => { log.drafts++; count() })) })
    session.start()
    for (const e of expand(fixture.events)) main.add(e.at, actions[e.do], { user: true })
    for (const s of expand(fixture.stalls)) server.add(s.at, () => { main.busyUntil = s.at + s.ms })
    for (const r of expand(fixture.replies)) server.add(r.at, () => startReply(r.ms, true))
    for (; position < total; position += quantum) {
      main.now = server.now = position * 1000 / rate
      for (let run; run = server.take();) run()
      for (let run; run = main.take();) { run(); await flush() }
      if (!position) for (let i = 0; i < 20; i++) { await flush(); for (let run; run = main.take();) { run(); await flush() } }
      for (const message of toAudio.splice(0)) message()
      for (let i = position; i < position + quantum; i++) {
        mic[i] = clean[i] + bed[i] + (blower ? blower[i] : 0) + (i >= echoDelay ? speaker[i - echoDelay] * echoGain : 0)
      }
      const sounding = contexts.some(c => c.state !== 'closed')
      if (sounding) for (const n of [...nodes]) n.pull()
      if (google) { if (sounding) speaker.set(contexts[0].destination.out, position) }
      else {
        const block = new Float32Array(quantum)
        for (const reply of log.replies) {
          const from = Math.round(position - reply.arrives * rate / 1000)
          if (from <= -quantum || from >= reply.data.length || element.muted || element.paused || !element.srcObject) continue
          const limit = reply.cutAt === undefined ? Infinity : (reply.cutAt - reply.arrives) * rate / 1000
          const own = new Float32Array(quantum)
          for (let i = 0; i < quantum; i++) if (from + i >= 0 && from + i < limit) own[i] = reply.data[from + i] ?? 0
          audible(reply, own)
          for (let i = 0; i < quantum; i++) block[i] += own[i]
        }
        speaker.set(block, position)
        const sent = nodes.find(n => n.track && n.track === sender)
        const on = sounding && sent && sender.enabled && sender.readyState === 'live'
        for (let i = 0; i < quantum; i++) {
          const x = on ? sent.out[i] : 0
          out[position + i] = x
          if (x && log.freshAt !== undefined) log.leaked = Math.max(log.leaked ?? 0, Math.abs(x))
          if (x && log.stoppedAt !== undefined) log.late++
          hear(x)
        }
      }
    }
  } finally {
    if (log.ended === null) session?.stop()
    for (const [name, old] of before) old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name]
    for (const [object, name, value] of clocks) object[name] = value
  }
  return { ...log, near, mic, out, outRate, rate }
}
