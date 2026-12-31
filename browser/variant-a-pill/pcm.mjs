import { gate } from './logic.mjs'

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

// 16 kHz frames. Hold four 20 ms frames behind the level detector.
export function encoder() {
  let detector = gate(), queue = [], speaking = false, stopped = -Infinity, time = 0
  return (frame, playback, muted) => {
    time += 20
    if (muted || (playback && !speaking)) {
      queue = []
      detector.reset()
    }
    if (!playback && speaking) stopped = time
    speaking = playback
    const rms = Math.sqrt(frame.reduce((s,x) => s + x*x,0) / frame.length)
    const open = detector(rms,time,speaking,stopped,muted)
    queue.push(muted ? new Float32Array(320) : frame)
    const delayed = queue.length > 4 ? queue.shift() : null
    const data = new DataView(new ArrayBuffer(640))
    if (open && delayed) delayed.forEach((x,i) => data.setInt16(i*2,Math.round(Math.max(-1,Math.min(1,x))*32767),true))
    return data.buffer
  }
}

if (typeof registerProcessor === 'function') {
  registerProcessor('capture', class extends AudioWorkletProcessor {
    constructor() {
      super()
      this.encode = encoder()
      this.frame = new Float32Array(320)
      this.offset = 0
      this.push = resampler(sampleRate, sample => this.add(sample))
      this.port.onmessage = ({data}) => {
        this.speaking = data.speaking
        this.muted = data.muted
        if (data.muted) this.offset = 0
      }
    }
    add(sample) {
      this.frame[this.offset++] = sample
      if (this.offset < 320) return
      const packet = this.encode(this.frame,this.speaking,this.muted)
      this.port.postMessage(packet,[packet])
      this.offset = 0
      this.frame = new Float32Array(320)
    }
    process(inputs) {
      for (const sample of inputs[0]?.[0] || []) this.push(sample)
      return true
    }
  })
}
