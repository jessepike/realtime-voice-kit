import { lookahead } from './lookahead.mjs'

// Box-filter resampler from the device rate to 16 kHz, continuous across blocks.
export function resampler(rate, emit) {
  const ratio = rate / 16000
  let sum = 0, weight = 0
  return sample => {
    let left = 1
    while (weight + left >= ratio - 1e-9) {
      const take = ratio - weight
      emit((sum + sample * take) / ratio)
      left -= take
      sum = 0
      weight = 0
    }
    if (left > 1e-9) { sum += sample * left; weight += left }
  }
}

// Turns 20 ms frames at 16 kHz into gated PCM16 packets. Each frame is measured before older audio is released.
export function encoder(core = lookahead(16000)) {
  return frame => {
    const settling = core.settling
    for (const sample of frame) core.meter(sample)
    const data = new DataView(new ArrayBuffer(frame.length * 2))
    frame.forEach((sample, i) => {
      const out = core.shift(settling ? 0 : sample)
      data.setInt16(i * 2, Math.round(Math.max(-1, Math.min(1, out)) * 32767), true)
    })
    return data.buffer
  }
}

if (typeof registerProcessor === 'function') {
  registerProcessor('capture', class extends AudioWorkletProcessor {
    constructor() {
      super()
      this.core = lookahead(16000)
      this.frame = new Float32Array(320)
      this.epoch = 0
      this.restart()
      this.port.onmessage = ({ data }) => {
        if ('speaking' in data) this.core.play(data.speaking)
        if ('epoch' in data) {
          this.epoch = data.epoch
          this.core.reset(data)
          this.restart()
        }
      }
    }
    // Drop the partial frame and the part-sample held by the resampler.
    restart() {
      this.offset = 0
      this.encode = encoder(this.core)
      this.push = resampler(sampleRate, sample => this.add(sample))
    }
    add(sample) {
      this.frame[this.offset++] = sample
      if (this.offset < 320) return
      this.offset = 0
      const pcm = this.encode(this.frame)
      this.port.postMessage({ epoch: this.epoch, pcm }, [pcm])
    }
    process([input]) {
      for (const sample of input[0] || []) this.push(sample)
      return true
    }
  })
}
