import { turns, expiry } from './logic.mjs'

const socketURL = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained'

export function geminiTools(send, execute) {
  const cancelled = new Set(), running = new Map()
  let results = [], queue = Promise.resolve(), closed = false
  const flow = turns(event => {
    if (event.item) results.push(event.item)
  }, async call => {
    if (cancelled.has(call.call_id)) return {}
    const controller = new AbortController()
    running.set(call.call_id, controller)
    try { return await execute(call, controller.signal) }
    finally { running.delete(call.call_id) }
  })
  return {
    close() {
      closed = true
      flow.close()
      for (const controller of running.values()) controller.abort()
    },
    cancel(ids) {
      for (const id of ids) { cancelled.add(id); running.get(id)?.abort() }
    },
    batch(calls) {
      queue = queue.then(async () => {
        if (closed) return
        results = []
        const output = calls.map(c => ({type:'function_call',call_id:c.id,name:c.name,arguments:JSON.stringify(c.args)}))
        await flow.event({type:'response.done',response:{status:'completed',output}})
        const functionResponses = results.filter(r => !cancelled.has(r.call_id)).map(r => ({
          id:r.call_id, name:calls.find(c => c.id === r.call_id).name, response:JSON.parse(r.output)
        }))
        if (!closed && functionResponses.length) send({toolResponse:{functionResponses}})
      })
      return queue
    }
  }
}

export function connectGemini({ status, transcript, execute, ended, endpoint = '/api/gemini/token' }) {
  const controller = new AbortController()
  const { signal } = controller
  let ctx, mic, capture, ws, ready = false, muted = false, cursor = 0, pending = 0
  const playing = new Set()
  let speaking = false, tail, keepalive, boundary, interrupted = false
  const started = Date.now()
  let activity = started, hidden = document.hidden ? started : null, waiting = false
  const send = value => {
    if (!signal.aborted && ws?.readyState === 1) ws.send(JSON.stringify(value))
  }
  const sendAudio = data => send({realtimeInput:{audio:{mimeType:'audio/pcm;rate=16000',
    data:btoa(String.fromCharCode(...new Uint8Array(data)))}}})
  const tools = geminiTools(send, (call,callSignal) => execute(call,AbortSignal.any([signal,callSignal])))
  function render() {
    if (signal.aborted) return
    capture?.port.postMessage({speaking, muted})
    status(!ready ? 'Connecting' : muted ? 'Muted' : speaking ? 'Speaking' :
      pending ? 'Checking' : waiting ? 'Thinking' : 'Listening')
  }
  function silence() {
    for (const source of playing) { source.onended = null; source.stop() }
    playing.clear()
    clearTimeout(tail)
    speaking = false
    cursor = 0
  }
  function stop(reason = '') {
    if (signal.aborted) return
    controller.abort()
    tools.close()
    clearInterval(clock)
    clearTimeout(deadline)
    clearInterval(keepalive)
    clearTimeout(boundary)
    silence()
    mic?.getTracks().forEach(t => t.stop())
    capture?.disconnect()
    ws?.close()
    ctx?.close().catch(() => {})
    ended(reason)
  }
  const deadline = setTimeout(() => stop('Connection timed out'),30000)
  function check() {
    const reason = expiry(Date.now(),started,activity,hidden)
    if (reason) stop(reason)
  }
  const clock = setInterval(check,1000)
  document.addEventListener('visibilitychange', () => {
    check()
    hidden = document.hidden ? Date.now() : null
  },{signal})
  window.addEventListener('pagehide',() => stop(),{signal})
  function play(data) {
    const bytes = new DataView(Uint8Array.from(atob(data),c => c.charCodeAt(0)).buffer)
    const buffer = ctx.createBuffer(1,bytes.byteLength/2,24000)
    const samples = buffer.getChannelData(0)
    for (let i=0;i<samples.length;i++) samples[i] = bytes.getInt16(i*2,true)/32768
    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.connect(ctx.destination)
    playing.add(source)
    clearTimeout(tail)
    speaking = true
    // Hold through short gaps between chunks so the echo gate is not reset mid-reply.
    source.onended = () => {
      playing.delete(source)
      if (!playing.size) tail = setTimeout(() => { speaking = false; render() },250)
    }
    cursor = Math.max(cursor,ctx.currentTime)
    source.start(cursor)
    cursor += buffer.duration
  }
  async function receive({data}) {
    if (signal.aborted) return
    const msg = JSON.parse(typeof data === 'string' ? data : new TextDecoder().decode(data))
    if (msg.error || msg.goAway) return stop('Voice interrupted')
    if (msg.setupComplete) { ready = true; clearTimeout(deadline) }
    if (!ready) return
    tools.cancel(msg.toolCallCancellation?.ids || [])
    const content = msg.serverContent
    if (content) {
      activity = Date.now()
      // A new reply means any earlier interruption is settled.
      if (content.modelTurn && !content.interrupted) interrupted = false
      if (content.inputTranscription?.text) { transcript('You',content.inputTranscription.text,true); waiting = true }
      if (content.outputTranscription?.text) transcript('Assistant',content.outputTranscription.text,true)
      if (content.interrupted) silence()
      else for (const part of content.modelTurn?.parts || []) {
        if (part.inlineData?.mimeType?.startsWith('audio/pcm')) play(part.inlineData.data)
      }
      if (content.turnComplete || content.interrupted) waiting = false
      if (content.interrupted) {
        // The user is mid-sentence: close only the cut-off reply.
        interrupted = true
        transcript('Assistant')
      }
      if (content.turnComplete) {
        transcript('Assistant')
        clearTimeout(boundary)
        // Input transcription can trail the turn, so the user's line stays open briefly.
        if (!interrupted) boundary = setTimeout(() => transcript('You'),1000)
        interrupted = false
      }
    }
    if (msg.toolCall) {
      pending++
      render()
      const timer = setTimeout(() => stop('Tool timed out'),15000)
      try { await tools.batch(msg.toolCall.functionCalls) }
      finally { clearTimeout(timer); pending-- }
    }
    render()
  }
  async function start() {
    render()
    // Device default rate: Firefox rejects a mic source in a forced-rate context,
    // and 24 kHz replies keep their detail. The worklet resamples capture to 16 kHz.
    ctx = new AudioContext()
    await ctx.resume()
    signal.throwIfAborted()
    await ctx.audioWorklet.addModule(new URL('./pcm.mjs',import.meta.url))
    signal.throwIfAborted()
    mic = await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true,autoGainControl:false}})
    if (signal.aborted) return mic.getTracks().forEach(t => t.stop())
    mic.getAudioTracks()[0].onended = () => stop('Microphone disconnected')
    capture = new AudioWorkletNode(ctx,'capture')
    ctx.createMediaStreamSource(mic).connect(capture).connect(ctx.destination)
    capture.port.onmessage = ({data}) => {
      if (!ready || muted || signal.aborted) return
      if (ws.bufferedAmount > 262144) return stop('Connection too slow')
      sendAudio(data)
    }
    const response = await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}',signal})
    if (!response.ok) return stop(response.status === 429 ? 'Daily start cap reached' : 'Voice unavailable')
    const {token,setup} = await response.json()
    signal.throwIfAborted()
    ws = new WebSocket(socketURL + '?access_token=' + encodeURIComponent(token))
    ws.binaryType = 'arraybuffer'
    ws.onopen = () => send({setup})
    ws.onmessage = e => receive(e).catch(() => stop('Voice interrupted'))
    ws.onclose = ws.onerror = () => stop('Disconnected')
  }
  start().catch(e => stop(e.name === 'NotAllowedError' ? 'Microphone blocked' : 'Voice unavailable'))
  return {stop, mute() {
    if (!ready || signal.aborted) return
    muted = !muted
    mic.getAudioTracks()[0].enabled = !muted
    clearInterval(keepalive)
    if (muted) {
      send({realtimeInput:{audioStreamEnd:true}})
      // One silent 20 ms frame every 30 s, well inside the 120 s idle close.
      keepalive = setInterval(() => sendAudio(new ArrayBuffer(640)),30000)
    }
    render()
  }}
}
