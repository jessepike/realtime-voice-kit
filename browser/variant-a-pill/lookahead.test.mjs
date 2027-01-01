import test from 'node:test'
import assert from 'node:assert/strict'
import { lookahead } from './lookahead.mjs'

let loads = 0
// Loads a processor at a given rate the way an AudioWorklet does, and collects what it posts.
async function processor(file, rate) {
  let Type
  const posted = []
  globalThis.AudioWorkletProcessor = class { port = { postMessage: data => posted.push(data) } }
  globalThis.registerProcessor = (name, type) => { Type = type }
  await import(file + '?load=' + ++loads)
  delete globalThis.registerProcessor
  globalThis.sampleRate = rate
  const made = new Type()
  return { posted, send: data => made.port.onmessage({ data }),
    run(ms, level, silenceMs = 0) {
      const out = []
      const silent = Math.round(rate * silenceMs / 1000)
      for (let i = 0; i < Math.round(rate * ms / 1000 / 128); i++) {
        const block = new Float32Array(128)
        const input = new Float32Array(128).fill(level, Math.max(0, silent - i * 128))
        made.process([[input]], [[block]])
        out.push(...block)
      }
      return out
    } }
}

for (const rate of [16000, 44100, 48000]) {
  test('timing is the same at ' + rate + ' Hz', () => {
    const core = lookahead(rate), ms = rate / 1000
    // Each call feeds a steady level and returns when the gate changed, in milliseconds.
    const until = (level, limit = 2000) => {
      const before = core.open
      for (let i = 1; i <= limit * ms; i++) { core.process(level); if (core.open !== before) return Math.round(i / ms) }
    }
    assert.equal(until(.02), 40)
    assert.equal(until(0), 960)
    core.play(true)
    assert.equal(until(.025, 500), undefined)
    assert.equal(until(.05), 60)
    core.play(false)
    core.reset()
    // The tail still asks for loud speech, then ordinary speech is enough.
    const tail = until(.025)
    assert.ok(tail >= 280 && tail <= 300, String(tail))
  })
  test('audio leaves 80 ms after it arrived at ' + rate + ' Hz', () => {
    const core = lookahead(rate), held = Math.round(rate * .08)
    for (let i = 0; i < rate; i++) core.process(.1)
    const out = Array.from({ length: held + 1 }, (_, i) => core.process(i ? .1 : .5))
    assert.ok(Math.abs(out[held] - .5) < 1e-6)
    assert.ok(out.slice(0, held).every(x => Math.abs(x - .1) < 1e-6))
  })
}

test('a reset drops held audio, the partial frame and the next frame', () => {
  const core = lookahead(48000)
  for (let i = 0; i < 48500; i++) core.process(.5)
  core.reset({ mute: true })
  core.reset({ mute: false })
  // The first 20 ms may still be from before the change. Nothing from it may leave, or open the gate.
  for (let i = 0; i < 960; i++) assert.equal(core.process(.5), 0)
  assert.equal(core.settling, false)
  for (let i = 0; i < 9600; i++) assert.equal(core.process(0), 0)
})

test('a new route forgets the learned noise floor and a mute keeps it', () => {
  const opens = change => {
    const core = lookahead(16000)
    for (let i = 0; i < 16000 * 4; i++) core.process(.012)
    core.reset(change)
    for (let i = 0; i < 1600; i++) core.process(.02)
    return core.open
  }
  assert.equal(opens({}), false)
  assert.equal(opens({ route: true }), true)
})

for (const rate of [44100, 48000]) {
  test('the WebRTC processor keeps the device rate and confirms a reset after silence at ' + rate, async () => {
    const gate = await processor('./gate.mjs', rate)
    gate.send({})
    assert.ok(gate.run(40, .3).every(x => x === 0))
    for (let i = 0; i < 10; i++) { gate.send({}); gate.run(25, .3) }
    gate.send({})
    const out = gate.run(25, .3)
    assert.ok(out.every(x => Math.abs(x - .3) < 1e-6))
    gate.send({ epoch: 1, mute: true })
    gate.send({ epoch: 2, mute: false })
    assert.ok(gate.run(15, 0).every(x => x === 0))
    assert.deepEqual(gate.posted, [])
    gate.run(10, 0)
    assert.deepEqual(gate.posted, [{ epoch: 2 }])
  })
  test('a silent page raises the threshold until it answers at ' + rate, async () => {
    const gate = await processor('./gate.mjs', rate)
    gate.run(60, 0)
    assert.ok(gate.run(300, .025).every(x => x === 0))
    const output = []
    for (let i = 0; i < 10; i++) { gate.send({}); output.push(...gate.run(10, .025)) }
    assert.ok(output.some(x => x > 0))
  })
  test('a stall immediately after a beat rejects short-delay echo at every frame phase at ' + rate, async () => {
    const quantumMs = 128000 / rate
    // Offset the stall by render quanta across a full 20 ms detector frame.
    for (let phase = 0; phase * quantumMs < 20; phase++) {
      const gate = await processor('./gate.mjs', rate)
      gate.run(phase * quantumMs, 0)
      gate.send({})
      assert.ok(gate.run(200, .021, 5).every(x => x === 0), 'echo leaked at phase ' + phase)
      // Louder speech can still interrupt even though the page has not recovered.
      assert.ok(gate.run(200, .06).some(x => x > .05), 'speech lost at phase ' + phase)
    }
  })
  test('the PCM processor labels packets and drops everything held on reset at ' + rate, async () => {
    const capture = await processor('./pcm.mjs', rate)
    capture.run(500, .5)
    assert.ok(new Int16Array(capture.posted.at(-1).pcm).every(x => x === 16384))
    capture.posted.length = 0
    capture.run(7, .5)
    capture.send({ epoch: 1, mute: true })
    capture.send({ epoch: 2, mute: false })
    capture.posted.length = 0
    capture.run(400, 0)
    assert.ok(capture.posted.length >= 19)
    for (const { epoch, pcm } of capture.posted) {
      assert.equal(epoch, 2)
      assert.equal(pcm.byteLength, 640)
      assert.ok(new Int16Array(pcm).every(x => x === 0))
    }
  })
}
