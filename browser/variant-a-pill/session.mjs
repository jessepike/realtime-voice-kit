import { expiry, unchanged } from './logic.mjs'

export const SESSION_VERSION = 1

const constraints = { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: false }
// Time for focus to come back to the page after a permission prompt closes.
const focusGrace = 3000

// Stop every track, then report any that is still open.
function stopTracks(stream) {
  let open = false
  for (const track of stream?.getTracks() ?? []) {
    try { track.stop() } catch { open = true }
    if (track.readyState === 'live') open = true
  }
  if (open) throw Error('Microphone still open')
}

// True when the microphone in use, or any speaker or headset, has gone.
// Browsers do not say which output is playing, so losing any output counts.
export function removed(before, after, active = {}) {
  const real = d => d.deviceId && !['default', 'communications'].includes(d.deviceId)
  const left = new Set(after.map(d => d.kind + ' ' + d.deviceId))
  return before.filter(real).some(d => !left.has(d.kind + ' ' + d.deviceId) && (d.kind === 'audiooutput' ||
    (d.kind === 'audioinput' && (d.deviceId === active.deviceId || (d.groupId && d.groupId === active.groupId)))))
}

// A new microphone or speaker can move the audio route without ending the session.
const added = (before, after) => {
  const known = new Set(before.map(d => d.kind + ' ' + d.deviceId + ' ' + d.groupId))
  return after.some(d => d.kind !== 'videoinput' && !known.has(d.kind + ' ' + d.deviceId + ' ' + d.groupId))
}

const messageOf = error => error?.name === 'NotAllowedError' ? 'Microphone blocked' : 'Voice unavailable'

// Headless session contract shared by the provider adapters (openai, gemini).
// The host owns the draft. Voice changes it only through the synchronous commit guard.
export function createVoiceSession({ adapter, execute = () => unchanged, revision = () => 0,
  status = () => {}, transcript = () => {}, ended = () => {}, onEvent, audio, endpoint, capture, toolTimeout = 15000 }) {
  if (capture && !adapter.capabilities.capture?.includes(capture)) throw Error('Unsupported capture path')
  const sessionId = crypto.randomUUID()
  const origin = performance.now()
  const controller = new AbortController()
  const listeners = new Set(onEvent ? [onEvent] : [])
  const pending = new Set()
  const state = { transport: 'idle', capture: 'off', playback: 'idle', muted: false,
    localRelease: 'pending', remoteTermination: 'not-started', endReason: null }
  let generation = 0, turn = 0, sequence = 0, time = 0, closed = false, begun = false, clock, transport
  let started, activity, mic, granted, armed = false, leftovers = []

  function emit(kind, data = {}) {
    time = Math.max(time, Math.round(performance.now() - origin))
    const event = { ...data, version: SESSION_VERSION, sessionId, generation, turn, sequence: ++sequence, time, kind }
    for (const listener of listeners) try { listener(event) } catch {}
  }
  function set(field, value, data) {
    if (state[field] === value) return
    state[field] = value
    emit(field, { ...data, value })
  }
  // Every earlier tool call loses write authority before either kind of change below returns.
  function withdraw(cause) {
    emit('revoked', { cause })
    transport?.revoke(cause)
  }
  // The session or its capture changed: mute, unmute, a new route or the end. Held audio is dropped too.
  function renew(cause) {
    generation++
    withdraw(cause)
  }
  // The conversation moved on. The input stream carries the person's current words, so it is left alone.
  function revokeTurn(cause) {
    turn++
    withdraw(cause)
  }

  function runTool(call, callSignal) {
    const signal = AbortSignal.any([controller.signal, ...(callSignal ? [callSignal] : [])])
    if (closed || signal.aborted) return unchanged
    const born = generation, bornTurn = turn, at = revision(), id = call.call_id
    let committed = false, used = false, settled = false, timer
    // One attempt per call, and none after the call has settled.
    const commit = apply => {
      if (used || settled || closed || signal.aborted || born !== generation || bornTurn !== turn || revision() !== at) return false
      used = true
      const value = apply()
      if (typeof value?.then === 'function') throw Error('Commit must be synchronous')
      if (value === false) return false
      committed = true
      emit('draft.committed', { id })
      return true
    }
    pending.add(id)
    emit('tool.pending', { id })
    const settle = value => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        pending.delete(id)
        emit('tool.settled', { id })
      }
      return value
    }
    // A change already made is never reported as unchanged.
    const failed = () => committed ? { committed: true } : { error: 'Tool failed' }
    let result
    try { result = execute(call, signal, commit) } catch { return settle(failed()) }
    if (typeof result?.then !== 'function') return settle(result)
    timer = setTimeout(() => stop('Tool timed out'), toolTimeout)
    return new Promise(resolve => {
      const abort = () => resolve(settle(committed ? { committed: true } : unchanged))
      const finish = value => {
        signal.removeEventListener('abort', abort)
        resolve(settle(value))
      }
      signal.addEventListener('abort', abort, { once: true })
      if (signal.aborted) abort()
      result.then(finish, () => finish(failed()))
    })
  }

  function result() {
    return { localRelease: state.localRelease, remoteTermination: state.remoteTermination }
  }
  function release(...steps) {
    for (const step of steps) try { step() } catch { leftovers.push(step) }
  }
  function settleRelease() {
    const failed = leftovers.length > 0
    set('capture', failed ? 'unknown' : 'released')
    set('localRelease', failed ? 'failed' : 'released')
  }
  function stop(reason = '', cause = 'stop') {
    if (closed) {
      // A failed release stays failed until a repeated Stop or Review finishes the remaining steps.
      if (leftovers.length) {
        release(...leftovers.splice(0))
        settleRelease()
      }
      return result()
    }
    closed = true
    renew(cause)
    controller.abort()
    clearInterval(clock)
    release(() => stopTracks(mic), () => transport?.close(release))
    state.endReason = reason
    set('transport', 'closed')
    set('playback', 'idle')
    settleRelease()
    // Closing our end, or seeing the connection close, does not prove the provider ended the session.
    if (state.remoteTermination === 'open') set('remoteTermination', 'unknown')
    emit('ended', { reason, cause })
    ended(reason)
    return result()
  }
  function check() {
    const reason = expiry(Date.now(), started, activity)
    if (reason) return stop(reason)
    arm()
    foreground()
  }
  // Permission prompts take focus, so focus counts only once the page has it back or the grace is over.
  function arm() {
    if (granted !== undefined && (document.hasFocus?.() !== false || Date.now() - granted >= focusGrace)) armed = true
  }
  function foreground(blurred = false) {
    if (document.hidden) stop('Tab inactive', 'hidden')
    else if (armed && (blurred ? !document.hasFocus?.() : document.hasFocus?.() === false)) stop('Page lost focus', 'focus')
  }
  async function watchDevices(active) {
    const media = navigator.mediaDevices
    if (!media.enumerateDevices) return
    let before = []
    media.addEventListener?.('devicechange', async () => {
      const after = await media.enumerateDevices().catch(() => null)
      if (!after) return
      if (closed) return
      if (removed(before, after, active)) return stop('Audio device disconnected', 'device')
      if (added(before, after)) {
        renew('route')
        transport?.routeChanged?.()
      }
      before = after
    }, { signal: controller.signal })
    before = await media.enumerateDevices().catch(() => [])
  }
  // Returns the live stream, or nothing if the session ended while permission was pending.
  async function microphone() {
    set('capture', 'requesting')
    const stream = await navigator.mediaDevices.getUserMedia({ audio: constraints })
    if (closed) {
      release(() => stopTracks(stream))
      settleRelease()
      return
    }
    mic = stream
    const track = mic.getAudioTracks()[0]
    track.onended = () => stop('Microphone disconnected', 'device')
    granted = Date.now()
    arm()
    set('capture', 'live')
    watchDevices(track.getSettings?.()).catch(() => {})
    return stream
  }

  const core = {
    signal: controller.signal, audio, endpoint, capture, emit, set, revokeTurn, runTool, stop, microphone,
    status(label) { if (!closed) status(label) },
    transcript(...args) { if (!closed) transcript(...args) },
    touch() { activity = Date.now() },
    get muted() { return state.muted },
    remoteStarted() { if (!closed) set('remoteTermination', 'open') },
    // The relay refused before contacting the provider.
    remoteRefused() { if (!closed) set('remoteTermination', 'not-started') }
  }

  return {
    id: sessionId,
    version: SESSION_VERSION,
    get capabilities() { return adapter.capabilities },
    get generation() { return generation },
    get turn() { return turn },
    get state() { return { ...state, sessionId, generation, turn, pendingTools: [...pending] } },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    start() {
      if (begun || closed) return
      begun = true
      started = activity = Date.now()
      if (document.hidden) queueMicrotask(foreground)
      clock = setInterval(check, 1000)
      document.addEventListener('visibilitychange', () => foreground(), { signal: controller.signal })
      window.addEventListener('focus', arm, { signal: controller.signal })
      window.addEventListener('blur', () => foreground(true), { signal: controller.signal })
      window.addEventListener('pagehide', () => stop(), { signal: controller.signal })
      set('transport', 'connecting')
      const failed = error => stop(messageOf(error))
      try {
        transport = adapter(core)
        transport.open().catch(failed)
      } catch (error) { failed(error) }
    },
    setMuted(value) {
      if (closed || state.transport !== 'connected') return
      const muted = Boolean(value)
      if (muted === state.muted) return
      state.muted = muted
      renew(muted ? 'mute' : 'unmute')
      set('capture', muted ? 'muted' : 'live')
      transport.setMuted(muted)
    },
    setShortReplies(value) {
      if (!closed && state.transport === 'connected' && adapter.capabilities.shortReplies) {
        transport.setShortReplies(Boolean(value))
      }
    },
    stop: reason => stop(reason),
    // Host only. No provider message can reach this.
    review: () => stop('', 'review')
  }
}

// Shape returned by the connect and connectGemini compatibility wrappers.
export function compatible(options, adapter) {
  const session = createVoiceSession({ ...options, adapter })
  session.start()
  return {
    session,
    stop: reason => session.stop(reason),
    review: () => session.review(),
    mute: () => session.setMuted(!session.state.muted),
    brief: value => session.setShortReplies(value)
  }
}
