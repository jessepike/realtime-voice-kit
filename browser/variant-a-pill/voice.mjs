import { gate, expiry, turns } from './logic.mjs'

function outbound(ctx, stream, state) {
  const source = ctx.createMediaStreamSource(stream)
  const meter = ctx.createAnalyser()
  meter.fftSize = 2048
  const delay = ctx.createDelay(.2)
  delay.delayTime.value = .08
  const gain = ctx.createGain()
  gain.gain.value = 0
  const dest = ctx.createMediaStreamDestination()
  source.connect(meter)
  source.connect(delay).connect(gain).connect(dest)
  const samples = new Float32Array(meter.fftSize)
  const check = gate()
  let previous = false, playing = false
  state.tick = setInterval(() => {
    meter.getFloatTimeDomainData(samples)
    const rms = Math.sqrt(samples.reduce((sum, v) => sum + v * v, 0) / samples.length)
    if (state.speaking && !playing) check.reset()
    playing = state.speaking
    const open = check(rms, performance.now(), state.speaking, state.stopped, state.muted)
    if (open === previous) return
    previous = open
    gain.gain.setTargetAtTime(open ? 1 : 0, ctx.currentTime, open ? .01 : .03)
  }, 25)
  return dest.stream.getAudioTracks()[0]
}

export function connect({ audio, status, transcript, execute, ended, endpoint = '/api/calls' }) {
  const state = { speaking: false, muted: false, stopped: -Infinity }
  const started = Date.now()
  let activity = started, hidden = document.hidden ? started : null
  let pc, ctx, mic, track, channel, timer, watchdog, closed = false, thinking = false, ready = false
  const controller = new AbortController()
  const { signal } = controller
  let reconnect, responseId
  const tools = new Set()
  const flow = turns(event => {
    if (closed || channel?.readyState !== 'open') return
    try {
      channel.send(JSON.stringify(event))
      if (event.type === 'response.create') waitForReply()
    } catch { stop('Disconnected') }
  }, async call => {
    const deadline = setTimeout(() => stop('Tool timed out'), 15000)
    tools.add(deadline)
    try { return await execute(call, signal) }
    finally { clearTimeout(deadline); tools.delete(deadline) }
  })
  function render() {
    if (!closed) status(!ready ? 'Connecting' : state.muted ? 'Muted' : state.speaking ? 'Speaking'
      : flow.busy ? 'Checking' : thinking ? 'Thinking' : 'Listening')
  }
  function stop(reason = '') {
    if (closed) return
    closed = true
    flow.close()
    controller.abort()
    clearTimeout(timer)
    clearTimeout(watchdog)
    clearTimeout(reconnect)
    tools.forEach(clearTimeout)
    clearInterval(state.tick)
    clearInterval(clock)
    mic?.getTracks().forEach(t => t.stop())
    track?.stop()
    channel?.close()
    pc?.getReceivers().forEach(r => r.track?.stop())
    pc?.close()
    audio.pause()
    audio.srcObject = null
    ctx?.close().catch(() => {})
    ended(reason)
  }
  function check() {
    const reason = expiry(Date.now(), started, activity, hidden)
    if (reason) stop(reason)
  }
  const clock = setInterval(check, 1000)
  document.addEventListener('visibilitychange', () => {
    check()
    hidden = document.hidden ? Date.now() : null
  }, { signal })
  window.addEventListener('pagehide', () => stop(), { signal })
  function waitForReply() {
    thinking = true
    clearTimeout(timer)
    timer = setTimeout(() => {
      if (flow.active) stop('Reply timed out')
      else { thinking = false; render() }
    }, 15000)
  }
  async function receive(event) {
    if (closed) return
    const msg = JSON.parse(event.data)
    const type = msg.type
    if (type === 'error' && msg.error?.code === 'conversation_already_has_active_response') return
    if (type === 'error') return stop('Voice interrupted')
    if (type === 'input_audio_buffer.speech_started' || type === 'output_audio_buffer.cleared'
        || type === 'output_audio_buffer.stopped') {
      if (state.speaking) state.stopped = performance.now()
      state.speaking = false
      activity = Date.now()
    }
    if (type === 'response.created') responseId = msg.response?.id
    if (type === 'input_audio_buffer.speech_stopped' || type === 'response.created') {
      activity = Date.now()
      waitForReply()
    }
    if (type === 'output_audio_buffer.started') {
      state.speaking = true
      if (!msg.response_id || msg.response_id === responseId) {
        thinking = false
        clearTimeout(timer)
      }
    }
    if (type === 'response.output_audio_transcript.done') transcript('Assistant', msg.transcript)
    if (type === 'conversation.item.input_audio_transcription.completed') transcript('You', msg.transcript)
    if (type === 'response.done') {
      if (responseId && msg.response?.id && msg.response.id !== responseId) return
      responseId = undefined
      thinking = false
      clearTimeout(timer)
      if (msg.response?.status === 'failed') return stop('Reply failed')
      if (msg.response?.status === 'cancelled' && state.speaking) {
        state.speaking = false
        state.stopped = performance.now()
      }
    }
    const work = flow.event(msg)
    render()
    await work
    render()
  }
  async function start() {
    render()
    watchdog = setTimeout(() => stop('Connection timed out'), 30000)
    ctx = new AudioContext()
    await ctx.resume()
    if (closed) return
    mic = await navigator.mediaDevices.getUserMedia({ audio: {
      channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: false
    } })
    if (closed) { mic.getTracks().forEach(t => t.stop()); return }
    mic.getAudioTracks()[0].onended = () => stop('Microphone disconnected')
    track = outbound(ctx, mic, state)
    pc = new RTCPeerConnection()
    pc.addTrack(track)
    pc.ontrack = ({ track }) => {
      if (closed) return
      audio.srcObject = new MediaStream([track])
      audio.play().catch(() => stop('Playback blocked'))
    }
    pc.onconnectionstatechange = () => {
      if (closed) return
      clearTimeout(reconnect)
      if (pc.connectionState === 'disconnected') {
        reconnect = setTimeout(() => stop('Disconnected'), 5000)
      } else if (['failed', 'closed'].includes(pc.connectionState)) stop('Disconnected')
    }
    channel = pc.createDataChannel('oai-events')
    channel.onmessage = e => receive(e).catch(() => stop('Voice interrupted'))
    channel.onclose = channel.onerror = () => stop('Disconnected')
    channel.onopen = () => {
      if (closed) return
      clearTimeout(watchdog)
      ready = true
      render()
    }
    await pc.setLocalDescription(await pc.createOffer())
    if (closed) return
    const result = await fetch(endpoint, { method: 'POST', signal,
      headers: { 'Content-Type': 'application/sdp' }, body: pc.localDescription.sdp })
    if (!result.ok) return stop(result.status === 429 ? 'Daily start cap reached' : 'Voice unavailable')
    const sdp = await result.text()
    if (closed) return
    await pc.setRemoteDescription({ type: 'answer', sdp })
  }
  start().catch(error => stop(error.name === 'NotAllowedError' ? 'Microphone blocked' : 'Voice unavailable'))
  return {
    stop,
    brief(value) { if (ready && !closed) flow.update({ max_output_tokens: value ? 256 : 1024 }) },
    mute() {
      if (!ready || closed) return
      state.muted = !state.muted
      track.enabled = mic.getAudioTracks()[0].enabled = !state.muted
      render()
    }
  }
}
