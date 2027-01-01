const byId = id => document.getElementById(id)
const start = byId('start'), stop = byId('stop'), tone = byId('tone')
const status = byId('status'), guide = byId('guide'), meter = byId('meter')
const time = byId('time'), estimate = byId('estimate')
const duration = 10000, quiet = 2000
let current

function finish(run, reason = '') {
  if (!run || run !== current) return
  run.cancelled = true
  clearTimeout(run.timeout)
  cancelAnimationFrame(run.frame)
  run.events.abort()
  tone.disabled = true
  meter.value = meter.min
  time.textContent = ''
  if (run.probe) estimate.textContent = 'Tone check stopped early.'
  if (run.tone) run.tone.disconnect()
  if (run.ctx) {
    run.ctx.close().catch(() => {})
    run.ctx = null
  }
  if (run.pending) {
    stop.hidden = true
    status.textContent = 'Check cancelled'
    guide.textContent = 'Dismiss the permission request. Any late microphone access will be released immediately.'
    return
  }
  const tracks = run.stream?.getTracks() ?? []
  for (const track of tracks) {
    try { track.stop() } catch { /* Check every track below before reporting success. */ }
  }
  if (tracks.some(track => track.readyState !== 'ended')) {
    status.textContent = 'Microphone may still be on'
    guide.textContent = 'Try Stop again or close this tab.'
    stop.hidden = false
    stop.focus()
    return
  }
  current = null
  stop.hidden = true
  start.hidden = false
  status.textContent = tracks.length ? 'Microphone released' : 'Microphone off'
  guide.textContent = reason || 'Stay quiet for two seconds, then say a few words.'
  start.focus()
}

function read(run) {
  if (run !== current || run.cancelled) return
  const elapsed = performance.now() - run.began
  if (elapsed >= duration) return finish(run)
  time.textContent = Math.ceil((duration - elapsed) / 1000) + ' s left'
  run.analyser.getFloatTimeDomainData(run.samples)
  let power = 0, peak = 0
  for (const sample of run.samples) {
    power += sample * sample
    peak = Math.max(peak, Math.abs(sample))
  }
  const level = 10 * Math.log10(Math.max(1e-10, power / run.samples.length))
  meter.value = level
  if (peak >= .999) run.clipped = true
  byId('clip').textContent = run.clipped ? 'Detected' : 'None seen'
  if (elapsed < quiet) {
    run.room.push(level)
  } else {
    if (run.floor === undefined) {
      if (run.room.length < 5 || run.ctx.state !== 'running') {
        return finish(run, 'No reliable reading. Check your microphone and try again.')
      }
      run.room.sort((a, b) => a - b)
      run.floor = run.room[Math.floor(run.room.length / 2)]
      byId('floor').textContent = run.floor <= -100 ? '≤ −100 dBFS' : Math.round(run.floor) + ' dBFS'
      status.textContent = 'Speak now'
      guide.textContent = 'Say a few words. Press Stop or Escape to finish early.'
      tone.disabled = false
    }
    const rise = Math.max(0, Math.round(level - run.floor))
    if (run.probe) {
      if (elapsed < run.probe.until) {
        run.probe.rise = Math.max(rise, run.probe.rise)
      } else {
        estimate.textContent = run.probe.rise < 0 ? 'No tone reading.' :
          'Estimated leakage during the tone was ' + run.probe.rise + ' dB above the room floor. Other sounds can affect it.'
        run.probe = null
      }
    } else {
      run.voice = Math.max(rise, run.voice)
      byId('voice').textContent = '+' + run.voice + ' dB'
    }
    if (elapsed > duration - 800) tone.disabled = true
  }
  run.frame = requestAnimationFrame(() => read(run))
}

tone.onclick = event => {
  const run = current
  if (!event.isTrusted || !run || run.cancelled || tone.disabled || run.tone || document.hidden) return
  const elapsed = performance.now() - run.began
  if (elapsed > duration - 800 || run.ctx.state !== 'running') return
  tone.disabled = true
  stop.focus()
  const ctx = run.ctx, now = ctx.currentTime
  const source = run.tone = ctx.createOscillator(), volume = ctx.createGain()
  source.frequency.value = 660
  volume.gain.setValueAtTime(0, now)
  volume.gain.linearRampToValueAtTime(.018, now + .03)
  volume.gain.setValueAtTime(.018, now + .30)
  volume.gain.linearRampToValueAtTime(0, now + .34)
  // Only the optional tone reaches the speakers. The analyser is never connected to them.
  source.connect(volume).connect(ctx.destination)
  source.start(now)
  source.stop(now + .35)
  run.probe = { until: elapsed + 600, rise: -1 }
  estimate.textContent = 'Stay quiet while the tone plays.'
}

async function begin(event) {
  if (!event.isTrusted || current || start.disabled || document.hidden) return
  const run = current = { events: new AbortController(), room: [], voice: 0 }
  start.hidden = true
  stop.hidden = false
  stop.focus()
  status.textContent = 'Waiting for permission'
  guide.textContent = 'After you allow access, stay quiet for two seconds.'
  for (const id of ['floor', 'voice', 'clip']) byId(id).textContent = '—'
  estimate.textContent = ''
  try {
    run.ctx = new AudioContext()
    run.ctx.resume().catch(() => finish(run, 'The audio meter could not start.'))
    run.pending = true
    run.timeout = setTimeout(() => finish(run), duration)
    try {
      run.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, autoGainControl: false } })
    } finally {
      run.pending = false
      clearTimeout(run.timeout)
    }
    if (run.cancelled || document.hidden) return finish(run)
    run.began = performance.now()
    run.timeout = setTimeout(() => finish(run), duration)
    const options = { signal: run.events.signal }
    const lost = () => finish(run, 'Audio device changed. Check the connection before trying again.')
    for (const track of run.stream.getTracks()) {
      if (track.readyState !== 'live') return lost()
      track.addEventListener('ended', lost, options)
    }
    navigator.mediaDevices.addEventListener('devicechange', lost, options)
    run.analyser = run.ctx.createAnalyser()
    run.analyser.fftSize = 2048
    run.samples = new Float32Array(run.analyser.fftSize)
    run.ctx.createMediaStreamSource(run.stream).connect(run.analyser)
    status.textContent = 'Measuring the room'
    guide.textContent = 'Stay quiet for two seconds.'
    read(run)
  } catch (error) {
    finish(run, run.cancelled ? '' : error.name === 'NotAllowedError'
      ? 'Microphone access was blocked. You can still type or try a simulation in Voice kit.'
      : 'Could not start the microphone. Check your device and try again.')
  }
}

if (location.hostname === 'localhost' && location.pathname === '/mic-check' && window.top === window &&
    isSecureContext && navigator.mediaDevices?.getUserMedia && window.AudioContext) {
  start.disabled = false
  start.onclick = begin
  stop.onclick = () => finish(current)
  window.addEventListener('keydown', event => { if (event.key === 'Escape') finish(current) })
  window.addEventListener('pagehide', () => finish(current))
  document.addEventListener('visibilitychange', () => { if (document.hidden) finish(current) })
} else {
  guide.textContent = 'Use a browser with microphone support on the local demo server.'
}
