import { gate, timing } from './logic.mjs'

// The outbound gate both providers share, counted in samples at whatever rate it is given.
// It measures 20 ms frames and releases audio 80 ms after it arrived, from one fixed buffer.
export function lookahead(rate, detector = gate) {
  const samples = ms => Math.round(rate * ms / 1000)
  const ease = ms => 1 - Math.exp(-1000 / (rate * ms))
  const history = new Float32Array(samples(timing.lookahead)), frame = samples(timing.frame)
  const attack = ease(timing.attack), release = ease(timing.release)
  let detect = detector(), at = 0, count = 0, sum = 0, clock = 0, gain = 0, settle = 0
  let open = false, speaking = false, unsure = false, muted = false, stopped = -Infinity
  const now = () => clock * 1000 / rate
  function clear() {
    history.fill(0)
    at = count = sum = gain = 0
    open = false
    detect.reset()
  }
  const core = {
    get open() { return open },
    // True until one frame has been discarded after a reset.
    get settling() { return settle > 0 },
    // Playback starting drops earlier speech, so it cannot carry the reply back to the provider.
    play(value) {
      if (value === speaking) return
      if (value) clear()
      else stopped = now()
      speaking = value
    },
    // While the page cannot say whether a reply has started, ask for speech loud enough to interrupt one.
    doubt(value) { unsure = value },
    // Forget everything heard so far, including the next frame, which may still be from before the change.
    // A new route also forgets the learned noise floor.
    reset({ mute = muted, route = false } = {}) {
      muted = mute
      if (route) detect = detector()
      clear()
      settle = frame
    },
    meter(sample) {
      clock++
      if (settle) { settle--; return }
      sum += sample * sample
      if (++count < frame) return
      open = detect(Math.sqrt(sum / frame), now(), speaking || unsure, stopped, muted)
      count = sum = 0
    },
    shift(sample) {
      const held = history[at]
      history[at] = sample
      if (++at === history.length) at = 0
      const target = open ? 1 : 0
      gain += (target - gain) * (open ? attack : release)
      if (Math.abs(target - gain) < .005) gain = target
      return held * gain
    },
    process(sample) {
      const fresh = settle ? 0 : sample
      core.meter(sample)
      return core.shift(fresh)
    }
  }
  return core
}
