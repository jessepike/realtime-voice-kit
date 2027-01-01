import { turns } from './logic.mjs'
import { compatible } from './session.mjs'

// Replies arrive faster than they play. Past this much unplayed audio the session ends instead of speaking late.
const longestQueue = 30

const socketURL = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained'

export function geminiTools(send, execute) {
  const cancelled = new Set(), running = new Map()
  let results = [], queue = Promise.resolve(), closed = false
  const flow = turns(event => {
    if (event.item) results.push(event.item)
  }, async (call, turnSignal) => {
    if (cancelled.has(call.call_id)) return {}
    const controller = new AbortController()
    running.set(call.call_id, controller)
    try { return await execute(call, AbortSignal.any([controller.signal, turnSignal])) }
    finally { running.delete(call.call_id) }
  })
  return {
    revoke: flow.revoke,
    close() {
      closed = true
      flow.close()
      for (const controller of running.values()) controller.abort()
    },
    cancel(ids) {
      for (const id of ids) { cancelled.add(id); running.get(id)?.abort() }
    },
    batch(calls) {
      // Calls queued before an interruption must not write after it.
      const since = flow.epoch
      queue = queue.then(async () => {
        if (closed) return
        results = []
        const output = calls.map(c => ({type:'function_call',call_id:c.id,name:c.name,arguments:JSON.stringify(c.args)}))
        await flow.event({type:'response.done',response:{status:'completed',output}}, since)
        const functionResponses = results.filter(r => !cancelled.has(r.call_id)).map(r => ({
          id:r.call_id, name:calls.find(c => c.id === r.call_id).name, response:JSON.parse(r.output)
        }))
        if (!closed && functionResponses.length) send({toolResponse:{functionResponses}})
      })
      return queue
    }
  }
}

export function gemini(core) {
  const { signal, endpoint = '/api/gemini/token' } = core
  let ctx, mic, capture, ws, deadline, keepalive, tail, ready = false, muted = false, cursor = 0, pending = 0, epoch = 0
  const playing = new Set()
  let speaking = false, waiting = false, generationOfSound = 0, heard = false, answered = false
  const send = value => {
    if (!signal.aborted && ws?.readyState === 1) ws.send(JSON.stringify(value))
  }
  const sendAudio = data => send({realtimeInput:{audio:{mimeType:'audio/pcm;rate=16000',
    data:btoa(String.fromCharCode(...new Uint8Array(data)))}}})
  const tools = geminiTools(send, core.runTool)
  function render() {
    if (signal.aborted) return
    core.status(!ready ? 'Connecting' : muted ? 'Muted' : speaking ? 'Speaking' :
      pending ? 'Checking' : waiting ? 'Thinking' : 'Listening')
  }
  function playback(value) {
    if (value !== speaking) capture?.port.postMessage({speaking:value})
    speaking = value
    core.set('playback', value ? 'playing' : 'idle')
  }
  // Packets already queued carry the old epoch, so they are dropped on arrival.
  function reset(change) {
    capture?.port.postMessage({...change, epoch:++epoch})
  }
  function silence() {
    generationOfSound++
    clearTimeout(tail)
    for (const source of playing) { source.onended = null; source.stop() }
    playing.clear()
    playback(false)
    cursor = 0
  }
  function play(data) {
    if (signal.aborted) return
    const bytes = new DataView(Uint8Array.from(atob(data),c => c.charCodeAt(0)).buffer)
    if (Math.max(0, cursor - ctx.currentTime) + bytes.byteLength / 48000 > longestQueue) {
      return core.stop('Reply audio fell too far behind')
    }
    const buffer = ctx.createBuffer(1,bytes.byteLength/2,24000)
    const samples = buffer.getChannelData(0)
    for (let i=0;i<samples.length;i++) samples[i] = bytes.getInt16(i*2,true)/32768
    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.connect(ctx.destination)
    playing.add(source)
    clearTimeout(tail)
    playback(true)
    const born = generationOfSound
    // Hold through short gaps between chunks so the echo gate is not reset mid-reply.
    source.onended = () => {
      if (born !== generationOfSound) return
      playing.delete(source)
      if (!playing.size) tail = setTimeout(() => { playback(false); render() },250)
    }
    cursor = Math.max(cursor,ctx.currentTime)
    source.start(cursor)
    cursor += buffer.duration
  }
  async function receive({data}) {
    if (signal.aborted) return
    const msg = JSON.parse(typeof data === 'string' ? data : new TextDecoder().decode(data))
    if (msg.error || msg.goAway) return core.stop('Voice interrupted')
    if (msg.setupComplete && !ready) {
      ready = true
      clearTimeout(deadline)
      core.set('transport', 'connected')
    }
    if (!ready) return
    tools.cancel(msg.toolCallCancellation?.ids || [])
    const content = msg.serverContent
    if (content) {
      core.touch()
      // Input transcription only signals new speech. Captions show the assistant.
      if (content.interrupted) core.revokeTurn('interrupted')
      else if (content.inputTranscription?.text) core.revokeTurn('speech')
      if (content.inputTranscription?.text) {
        // Fragments can trail the reply they prompted. Any other speech ends the sound already queued.
        if (!(heard && answered)) silence()
        waiting = heard = true
      }
      if (content.outputTranscription?.text) core.transcript('Assistant',content.outputTranscription.text,true)
      if (content.interrupted) silence()
      else for (const part of content.modelTurn?.parts || []) {
        if (part.inlineData?.mimeType?.startsWith('audio/pcm')) {
          answered = true
          play(part.inlineData.data)
        }
      }
      if (content.turnComplete || content.interrupted) {
        waiting = heard = answered = false
        core.transcript('Assistant')
      }
    }
    if (msg.toolCall) {
      pending++
      const work = tools.batch(msg.toolCall.functionCalls)
      render()
      try { await work } finally { pending-- }
    }
    render()
  }
  async function open() {
    render()
    deadline = setTimeout(() => core.stop('Connection timed out'),30000)
    // Device default rate: Firefox rejects a mic source in a forced-rate context,
    // and 24 kHz replies keep their detail. The worklet resamples capture to 16 kHz.
    ctx = new AudioContext()
    await ctx.resume()
    signal.throwIfAborted()
    await ctx.audioWorklet.addModule(new URL('./pcm.mjs',import.meta.url))
    signal.throwIfAborted()
    mic = await core.microphone()
    if (!mic || signal.aborted) return
    capture = new AudioWorkletNode(ctx,'capture')
    ctx.createMediaStreamSource(mic).connect(capture).connect(ctx.destination)
    capture.port.onmessage = ({data}) => {
      if (!ready || muted || signal.aborted || data.epoch !== epoch) return
      if (ws.bufferedAmount > 262144) return core.stop('Connection too slow')
      sendAudio(data.pcm)
    }
    capture.onprocessorerror = () => core.stop('Microphone processing stopped')
    const response = await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}',signal})
    if (!response.ok) return core.stop(response.status === 429 ? 'Daily start cap reached' : 'Voice unavailable')
    const {token,setup} = await response.json()
    signal.throwIfAborted()
    core.remoteStarted()
    ws = new WebSocket(socketURL + '?access_token=' + encodeURIComponent(token))
    ws.binaryType = 'arraybuffer'
    ws.onopen = () => send({setup})
    ws.onmessage = e => receive(e).catch(() => core.stop('Voice interrupted'))
    ws.onerror = () => core.stop('Disconnected')
    ws.onclose = () => core.stop('Disconnected')
  }
  return {
    open,
    revoke: tools.revoke,
    routeChanged() { reset({route:true}) },
    setMuted(value) {
      muted = value
      mic.getAudioTracks()[0].enabled = !muted
      reset({mute:muted})
      clearInterval(keepalive)
      if (muted) {
        send({realtimeInput:{audioStreamEnd:true}})
        // One silent 20 ms frame every 30 s, well inside the 120 s idle close.
        keepalive = setInterval(() => sendAudio(new ArrayBuffer(640)),30000)
      }
      render()
    },
    close(release) {
      tools.close()
      clearTimeout(deadline)
      clearInterval(keepalive)
      release(
        silence,
        () => capture?.disconnect(),
        () => ws?.close(),
        () => ctx?.close().catch(() => {}))
    }
  }
}

gemini.capabilities = Object.freeze({ captions: Object.freeze(['assistant']), shortReplies: false,
  interruption: 'provider', completion: 'turn', reconnect: false,
  capture: Object.freeze(['worklet']) })

export const connectGemini = options => compatible(options, gemini)
