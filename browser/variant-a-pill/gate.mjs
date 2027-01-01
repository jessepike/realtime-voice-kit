import { lookahead } from './lookahead.mjs'
import { timing } from './logic.mjs'

// The page sends a beat every 10 ms. The first quiet-mode reading can
// straddle a stall. Require a fresh beat by the next reading one frame later.
const patience = timing.frame / 1000

// Microphone gate for WebRTC. Output stays at the device rate.
if (typeof registerProcessor === 'function') {
  registerProcessor('gate', class extends AudioWorkletProcessor {
    constructor() {
      super()
      this.core = lookahead(sampleRate)
      this.waited = 0
      this.port.onmessage = ({ data }) => {
        this.waited = 0
        if ('speaking' in data) this.core.play(data.speaking)
        if ('epoch' in data) {
          this.epoch = data.epoch
          this.core.reset(data)
        }
      }
    }
    process([input], [output]) {
      const from = input[0], to = output[0]
      this.core.doubt((this.waited += to.length) >= patience * sampleRate)
      for (let i = 0; i < to.length; i++) to[i] = this.core.process(from ? from[i] : 0)
      // Confirm a reset only once silence has replaced the held audio.
      if (this.epoch !== undefined && !this.core.settling) {
        this.port.postMessage({ epoch: this.epoch })
        this.epoch = undefined
      }
      return true
    }
  })
}
