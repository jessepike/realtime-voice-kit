// Seeded synthetic signals. They test timing and level decisions, not intelligibility.
export function random(seed) {
  let a = seed >>> 0
  return () => {
    a = a + 0x6D2B79F5 >>> 0
    let t = Math.imul(a ^ a >>> 15, 1 | a)
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t
    return ((t ^ t >>> 14) >>> 0) / 4294967296
  }
}

export const rms = (data, from = 0, to = data.length) => {
  let sum = 0
  for (let i = from; i < to; i++) sum += data[i] * data[i]
  return Math.sqrt(sum / Math.max(1, to - from))
}

// Voiced harmonics with a four per second syllable shape. Level is the average strength. Attack shapes the opening.
export function voice(rate, ms, { level, pitch = 120, attackMs = 5, seed = 1 }) {
  const next = random(seed), phase = [next(), next(), next(), next(), next()]
  const out = new Float32Array(Math.round(rate * ms / 1000))
  for (let i = 0; i < out.length; i++) {
    const t = i / rate
    let x = 0
    for (let h = 1; h <= 5; h++) x += Math.sin(2 * Math.PI * (pitch * h * t + phase[h - 1])) / h
    out[i] = x * (.7 + .3 * Math.cos(2 * Math.PI * 4 * t))
  }
  const scale = level / rms(out)
  for (let i = 0; i < out.length; i++) out[i] *= scale * Math.min(1, i * 1000 / rate / attackMs, (out.length - i) * 1000 / rate / 5)
  return out
}

// Low-passed noise, like a fan. Level is the average strength.
export function fan(rate, length, level, seed) {
  const next = random(seed), out = new Float32Array(length), keep = Math.exp(-2 * Math.PI * 400 / rate)
  let last = 0
  for (let i = 0; i < length; i++) out[i] = last = keep * last + next() * 2 - 1
  const scale = level / rms(out)
  for (let i = 0; i < length; i++) out[i] *= scale
  return out
}
