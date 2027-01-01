import { gate, turns } from './logic.mjs'
import { compatible } from './session.mjs'

// Previous capture path, kept selectable with capture: 'timer'. The page's timer decides every 25 ms.
function timerCapture(ctx, mic) {
  const source = ctx.createMediaStreamSource(mic)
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
  const state = { speaking: false, muted: false, stopped: -Infinity }
  let check = gate()
  let previous = false, playing = false, drained
  const track = dest.stream.getAudioTracks()[0]
  const tick = setInterval(() => {
    // After a change, stay off until the audio clock shows the delay line and analyser hold only newer sound.
    if (drained !== undefined) {
      if (ctx.currentTime < drained) return
      drained = undefined
      check.reset()
      track.enabled = !state.muted
    }
    meter.getFloatTimeDomainData(samples)
    const rms = Math.sqrt(samples.reduce((sum, v) => sum + v * v, 0) / samples.length)
    if (state.speaking && !playing) check.reset()
    playing = state.speaking
    const now = performance.now()
    const open = check(rms, now, state.speaking, state.stopped, state.muted)
    if (open === previous) return
    previous = open
    gain.gain.setTargetAtTime(open ? 1 : 0, ctx.currentTime, open ? .01 : .03)
  }, 25)
  return {
    track,
    play(speaking) {
      if (state.speaking && !speaking) state.stopped = performance.now()
      state.speaking = speaking
    },
    // Silence at once: no ramp, and no earlier gain change left scheduled.
    reset({ mute = state.muted, route = false } = {}) {
      state.muted = mute
      if (route) check = gate()
      check.reset()
      track.enabled = false
      gain.gain.cancelScheduledValues(0)
      gain.gain.value = 0
      gain.gain.setValueAtTime(0, ctx.currentTime)
      previous = false
      // 80 ms of delay plus 20 ms that may have been captured before the change.
      drained = ctx.currentTime + .1
    },
    close() { clearInterval(tick) }
  }
}

// The audio thread measures, holds and gates the microphone by sample count, so a busy page cannot delay it.
function workletCapture(ctx, mic, fail) {
  const node = new AudioWorkletNode(ctx, 'gate', { numberOfInputs: 1, numberOfOutputs: 1,
    outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit' })
  const dest = ctx.createMediaStreamDestination()
  ctx.createMediaStreamSource(mic).connect(node).connect(dest)
  const track = dest.stream.getAudioTracks()[0]
  let epoch = 0, muted = false, timer
  // The track stays off until the audio thread confirms that it has dropped everything held before the change.
  node.port.onmessage = ({ data }) => {
    if (data.epoch !== epoch) return
    clearTimeout(timer)
    track.enabled = !muted
  }
  node.onprocessorerror = fail
  const beat = setInterval(() => node.port.postMessage({}), 10)
  return {
    track,
    play(speaking) { node.port.postMessage({ speaking }) },
    reset({ mute = muted, route = false } = {}) {
      muted = mute
      track.enabled = false
      node.port.postMessage({ epoch: ++epoch, mute, route })
      clearTimeout(timer)
      timer = setTimeout(fail, 2000)
    },
    close() {
      clearTimeout(timer)
      clearInterval(beat)
      node.port.onmessage = null
      node.disconnect()
    }
  }
}

export function openai(core) {
  const { audio, signal, endpoint = '/api/calls', capture = 'worklet' } = core
  let pc, ctx, mic, outbound, speaking = false, muted = false, channel, timer, watchdog, reconnect, responseId, playingId
  let thinking = false, ready = false, hushed = false, hushedId, wasMuted
  // Replies that may still speak, and replies an interruption has ended.
  const live = new Set(), retired = new Set()
  const flow = turns(event => {
    if (signal.aborted || channel?.readyState !== 'open') return
    try {
      channel.send(JSON.stringify(event))
      if (event.type === 'response.create') waitForReply()
    } catch { core.stop('Disconnected') }
  }, core.runTool)
  function render() {
    core.status(!ready ? 'Connecting' : muted ? 'Muted' : speaking ? 'Speaking'
      : flow.busy ? 'Checking' : thinking ? 'Thinking' : 'Listening')
  }
  function playback(value) {
    speaking = value
    outbound?.play(value)
    core.set('playback', speaking ? 'playing' : 'idle', { outputId: playingId })
  }
  function retire(...ids) {
    for (const id of ids) if (id) { live.delete(id); retired.add(id) }
  }
  // Silence the element while an ended reply is still arriving.
  function hush(value, id) {
    if (value === hushed) return
    hushed = value
    hushedId = id
    if (value) wasMuted = audio.muted
    audio.muted = value || wasMuted
  }
  function cutPlayback(id) {
    if (!speaking) return
    hush(true, playingId ?? id)
    playback(false)
  }
  function waitForReply() {
    thinking = true
    clearTimeout(timer)
    timer = setTimeout(() => {
      if (flow.active) core.stop('Reply timed out')
      else { thinking = false; render() }
    }, 15000)
  }
  async function receive(event) {
    if (signal.aborted) return
    const msg = JSON.parse(event.data)
    const type = msg.type
    if (type === 'error' && msg.error?.code === 'conversation_already_has_active_response') return
    if (type === 'error') return core.stop('Voice interrupted')
    const id = msg.response_id ?? msg.response?.id
    const stale = retired.has(id)
    const ending = type === 'output_audio_buffer.cleared' || type === 'output_audio_buffer.stopped'
    // Only the interrupted buffer's end can restore its mute setting. A new
    // buffer also restores it when it starts, even if no end notice came.
    if (ending && hushed && (!id || id === hushedId)) {
      hush(false)
      return
    }
    if (stale) {
      if (type === 'response.output_audio_transcript.done') return
      if (type === 'output_audio_buffer.started') {
        if (!speaking) hush(true, id)
        return
      }
      if (ending) return
    }
    // A late notice about an older reply must not silence or revoke the current one.
    if (ending && id && playingId && id !== playingId) return
    if (type === 'input_audio_buffer.speech_started') {
      retire(...live, playingId)
      cutPlayback()
      core.revokeTurn('speech')
    } else if (type === 'output_audio_buffer.cleared') {
      retire(id ?? playingId)
      core.revokeTurn('interrupted')
    }
    if (type === 'input_audio_buffer.speech_started' || ending) {
      if (speaking) playback(false)
      core.touch()
    }
    if (type === 'response.created') {
      responseId = id
      if (id) live.add(id)
    }
    if (type === 'input_audio_buffer.speech_stopped' || type === 'response.created') {
      core.touch()
      waitForReply()
    }
    if (type === 'output_audio_buffer.started') {
      playingId = id || responseId
      hush(false)
      playback(true)
      if (!id || id === responseId) {
        thinking = false
        clearTimeout(timer)
      }
    }
    if (type === 'response.output_audio_transcript.done') core.transcript('Assistant', msg.transcript)
    if (type === 'response.done') {
      const cancelled = msg.response?.status === 'cancelled'
      // The next response may already be generating while the last one plays.
      if (cancelled && (!id || id === playingId || (!playingId && id === responseId))) cutPlayback(id)
      if (id && id !== responseId && (responseId || stale)) {
        if (cancelled) retire(id)
        if (cancelled && id === playingId) render()
        return
      }
      responseId = undefined
      thinking = false
      clearTimeout(timer)
      if (msg.response?.status === 'failed') return core.stop('Reply failed')
      if (cancelled) {
        if (!stale) {
          retire(id)
          core.revokeTurn('cancelled')
        }
      }
    }
    const work = flow.event(msg)
    render()
    await work
    render()
  }
  async function open() {
    render()
    watchdog = setTimeout(() => core.stop('Connection timed out'), 30000)
    ctx = new AudioContext()
    await ctx.resume()
    if (signal.aborted) return
    if (capture === 'worklet') {
      await ctx.audioWorklet.addModule(new URL('./gate.mjs', import.meta.url))
      if (signal.aborted) return
    }
    mic = await core.microphone()
    if (!mic || signal.aborted) return
    outbound = capture === 'worklet'
      ? workletCapture(ctx, mic, () => core.stop('Microphone processing stopped')) : timerCapture(ctx, mic)
    pc = new RTCPeerConnection()
    pc.addTrack(outbound.track)
    pc.ontrack = ({ track }) => {
      if (signal.aborted) return track.stop?.()
      audio.srcObject = new MediaStream([track])
      audio.play().catch(() => core.stop('Playback blocked'))
    }
    pc.onconnectionstatechange = () => {
      if (signal.aborted) return
      clearTimeout(reconnect)
      if (pc.connectionState === 'disconnected') {
        reconnect = setTimeout(() => core.stop('Disconnected'), 5000)
      } else if (['failed', 'closed'].includes(pc.connectionState)) core.stop('Disconnected')
    }
    channel = pc.createDataChannel('oai-events')
    channel.onmessage = e => receive(e).catch(() => core.stop('Voice interrupted'))
    channel.onclose = channel.onerror = () => core.stop('Disconnected')
    channel.onopen = () => {
      if (signal.aborted) return
      clearTimeout(watchdog)
      ready = true
      core.set('transport', 'connected')
      render()
    }
    await pc.setLocalDescription(await pc.createOffer())
    if (signal.aborted) return
    core.remoteStarted()
    const result = await fetch(endpoint, { method: 'POST', signal,
      headers: { 'Content-Type': 'application/sdp' }, body: pc.localDescription.sdp })
    if (!result.ok && result.status < 500) core.remoteRefused()
    if (!result.ok) return core.stop(result.status === 429 ? 'Daily start cap reached' : 'Voice unavailable')
    const sdp = await result.text()
    if (signal.aborted) return
    await pc.setRemoteDescription({ type: 'answer', sdp })
  }
  return {
    open,
    revoke: flow.revoke,
    routeChanged() { outbound?.reset({ route: true }) },
    setMuted(value) {
      muted = value
      mic.getAudioTracks()[0].enabled = !muted
      outbound.reset({ mute: muted })
      render()
    },
    setShortReplies(value) { flow.update({ max_output_tokens: value ? 256 : 1024 }) },
    close(release) {
      flow.close()
      clearTimeout(timer)
      clearTimeout(watchdog)
      clearTimeout(reconnect)
      release(
        () => outbound?.close(),
        () => outbound?.track.stop(),
        () => channel?.close(),
        () => pc?.getReceivers().forEach(r => r.track?.stop()),
        () => pc?.close(),
        () => { audio.pause(); audio.srcObject = null; hush(false) },
        () => ctx?.close().catch(() => {}))
    }
  }
}

openai.capabilities = Object.freeze({ captions: Object.freeze(['assistant']), shortReplies: true,
  interruption: 'provider', completion: 'response', reconnect: false,
  capture: Object.freeze(['worklet', 'timer']) })

export const connect = options => compatible(options, openai)
