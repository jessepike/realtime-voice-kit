// Runs the golden session cases through both adapters with a simulated platform.
// Other platforms replay the same JSON with their own runner.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { createVoiceSession, removed } from '../browser/variant-a-pill/session.mjs'
import { openai } from '../browser/variant-a-pill/voice.mjs'
import { gemini } from '../browser/variant-a-pill/gemini.mjs'
import { platform, tick } from './platform.mjs'

const folder = new URL('./fixtures/', import.meta.url)
const cases = readdirSync(folder).filter(n => n.endsWith('.json')).map(n => JSON.parse(readFileSync(new URL(n, folder))))
async function play(t, fixture, provider, capture) {
  const clock = { now: 0 }
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] })
  t.mock.method(performance, 'now', () => clock.now)
  const world = platform(t, clock)
  const google = provider === 'gemini'
  const draft = [], held = new Map(), captions = [], reasons = [], events = []
  let revision = 0, status, hold = false
  const audio = { muted: false, paused: true,
    pause() { this.paused = true }, async play() { this.paused = false } }
  const session = createVoiceSession({
    adapter: google ? gemini : openai,
    audio,
    capture,
    revision: () => revision,
    status: s => { status = s },
    transcript: (who, words) => { if (words) captions.push(words) },
    ended: r => reasons.push(r),
    onEvent: e => events.push(e),
    execute(call, signal, commit) {
      const id = call.call_id
      const apply = () => commit(() => { draft.push(id); revision++ }) ? { added: true } : { error: 'Draft unchanged' }
      if (!hold) return apply()
      const work = Promise.withResolvers()
      held.set(id, work)
      return work.promise.then(apply)
    }
  })
  t.after(() => session.stop())
  const wire = async msg => {
    const data = JSON.stringify(msg)
    ;(google ? world.socket.onmessage : world.channel.onmessage)({ data })
    await tick()
  }
  let responses = 0
  const call = async (ids, status = 'completed') => {
    if (google) return wire({ toolCall: { functionCalls: ids.map(id => ({ id, name: 'add_item', args: { text: id } })) } })
    const id = 'r' + ++responses
    await wire({ type: 'response.created', response: { id } })
    await wire({ type: 'response.done', response: { id, status,
      output: ids.map(call_id => ({ type: 'function_call', call_id, name: 'add_item', arguments: '{}' })) } })
  }
  const speech = () => wire(google ? { serverContent: { inputTranscription: { text: 'wait' } } }
    : { type: 'input_audio_buffer.speech_started' })
  async function connect() {
    world.permission.resolve()
    await tick()
    if (google) await wire({ setupComplete: {} })
    else world.channel.onopen()
  }
  const sound = { mimeType: 'audio/pcm;rate=24000', data: 'AAA=' }
  const ended = new Map()
  session.start()
  await tick()
  let preMute = false
  for (const [at, kind, value] of fixture.events) {
    while (clock.now < at) {
      const step = Math.min(25, at - clock.now)
      clock.now += step
      t.mock.timers.tick(step)
    }
    if (kind === 'ready' || kind === 'connecting') {
      if (kind === 'ready') await connect()
      else { world.permission.resolve(); await tick() }
    } else if (kind === 'permission.pending' || kind === 'wait') await tick()
    else if (kind === 'permission.granted') { world.permission.resolve(); await tick() }
    else if (kind === 'tool.call') { hold = false; await call(value) }
    else if (kind === 'tool.pending') { hold = true; await call(value) }
    else if (kind === 'tool.incomplete') await call(value, 'incomplete')
    else if (kind === 'tool.resolve') { held.get(value)?.resolve(); await tick() }
    else if (kind === 'tool.cancel') await wire({ toolCallCancellation: { ids: value } })
    else if (kind === 'speech') await speech()
    else if (kind === 'speech.interrupting') await wire(google ? { serverContent: { interrupted: true } }
      : { type: 'input_audio_buffer.speech_started' })
    else if (kind === 'manual.edit') revision++
    else if (kind === 'capture.speech') { world.level = .08; clock.now += 25; t.mock.timers.tick(25) }
    else if (kind === 'mute') session.setMuted(true)
    else if (kind === 'unmute') {
      const before = world.sent.length
      session.setMuted(false)
      // Nothing held from before the mute may leave, even if it is already queued or the next readings open the gate.
      if (google) {
        for (const epoch of [0, 1]) world.port.onmessage({ data: { epoch, pcm: new Int16Array(320).fill(9000).buffer } })
        preMute = world.sent.length > before
      } else if (!capture) preMute = world.outbound.enabled
      else {
        for (let i = 0; i < 3; i++) { clock.now += 25; t.mock.timers.tick(25); preMute ||= world.gain === 1 }
      }
    }
    else if (kind === 'stop') session.stop()
    else if (kind === 'review') session.review()
    else if (kind === 'device.lost') world.mic.onended()
    else if (kind === 'focus.lost') { world.focused = false; world.window.dispatchEvent(new Event('blur')) }
    else if (kind === 'focus.returned') { world.focused = true; world.window.dispatchEvent(new Event('focus')) }
    else if (kind === 'output.lost') {
      world.devices = world.devices.filter(d => d.deviceId !== value)
      world.media.dispatchEvent(new Event('devicechange'))
      await tick()
    }
    else if (kind === 'hidden') {
      Object.defineProperty(world.document, 'hidden', { value: true, configurable: true })
      world.document.dispatchEvent(new Event('visibilitychange'))
    } else if (kind === 'transport.closed') world.socket.onclose()
    else if (kind === 'caption.late') await wire(google ? { serverContent: { outputTranscription: { text: 'late' } } }
      : { type: 'response.output_audio_transcript.done', transcript: 'late', response_id: value })
    else if (kind === 'reply.started') {
      if (google) {
        await wire({ serverContent: { modelTurn: { parts: [{ inlineData: sound }] } } })
        const source = world.sources.at(-1)
        ended.set(value, source.onended)
      } else {
        // Model a running remote media stream independently of the status label.
        await audio.play()
        await wire({ type: 'response.created', response: { id: value } })
        await wire({ type: 'output_audio_buffer.started', response_id: value })
      }
    } else if (kind === 'reply.late-start') await wire({ type: 'output_audio_buffer.started', response_id: value })
    else if (kind === 'reply.cancelled') await wire({ type: 'response.done', response: { id: value, status: 'cancelled' } })
    else if (kind === 'reply.stopped') {
      if (google) { ended.get(value)(); t.mock.timers.tick(250) }
      else await wire({ type: 'output_audio_buffer.stopped', response_id: value })
    } else throw Error('Unknown fixture event ' + kind)
  }
  await tick()

  const results = {}
  let continuations = 0, batches = 0
  for (const msg of world.sent) {
    if (msg.item) results[msg.item.call_id] = JSON.parse(msg.item.output)
    if (msg.type === 'response.create') continuations++
    if (msg.toolResponse) {
      batches++
      for (const r of msg.toolResponse.functionResponses) results[r.id] = r.response
    }
  }
  const actual = { draft, results, continuations, batches, preMuteAudioAfterUnmute: preMute,
    openTracks: world.openTracks, connections: world.connections, captions: captions.length,
    audible: google ? world.sources.some(s => !s.stopped) : !audio.paused && !audio.muted,
    ended: reasons[0] ?? null, status, playback: session.state.playback,
    localRelease: session.state.localRelease, remoteTermination: session.state.remoteTermination }
  for (const [name, expected] of Object.entries(fixture.expect)) {
    const perProvider = ['continuations', 'batches'].includes(name)
    if (perProvider && !(provider in expected)) continue
    assert.deepEqual(actual[name], perProvider ? expected[provider] : expected, name)
  }
  assert.ok(events.every((e, i) => e.version === 1 && e.sessionId === session.id && e.sequence === i + 1 &&
    (!i || (e.time >= events[i - 1].time && e.generation >= events[i - 1].generation && e.turn >= events[i - 1].turn))), 'event order')
}

for (const fixture of cases) {
  assert.equal(fixture.version, 1)
  for (const provider of fixture.providers) {
    test(fixture.case + ' · ' + provider, t => play(t, fixture, provider))
    // The previous OpenAI microphone path stays selectable, so it meets the same case.
    if (provider === 'openai' && fixture.case === 'mute-immediate-unmute') {
      test(fixture.case + ' · openai timer path', t => play(t, fixture, provider, 'timer'))
    }
  }
}

// A session over a bare adapter, for contract checks that need no provider messages.
function bare(t, execute, close = () => {}) {
  const world = platform(t, { now: 0 })
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })
  const h = { world, writes: 0, routes: 0 }
  const adapter = core => {
    h.run = core.runTool
    return { async open() { await core.microphone() }, revoke() {}, routeChanged() { h.routes++ }, close }
  }
  adapter.capabilities = {}
  h.session = createVoiceSession({ adapter, execute })
  h.session.start()
  return h
}

test('turn and generation boundaries each withdraw a pending write', async t => {
  let core, kept, routes = 0, writes = 0
  const world = platform(t, { now: 0 })
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })
  const adapter = given => {
    core = given
    return { async open() { await core.microphone(); core.set('transport', 'connected') },
      revoke() {}, setMuted() {}, routeChanged() { routes++ }, close() {} }
  }
  adapter.capabilities = {}
  const events = []
  const session = createVoiceSession({ adapter, onEvent: e => events.push(e),
    execute(call, signal, commit) { kept = commit; return new Promise(() => {}) } })
  session.start()
  world.permission.resolve()
  await tick()
  await tick()
  const route = async () => {
    world.devices = [...world.devices, { kind: 'audiooutput', deviceId: 'new', groupId: 'n' }]
    world.media.dispatchEvent(new Event('devicechange'))
    await tick()
  }
  const changes = [
    ['speech', 0, 1, () => core.revokeTurn('speech')], ['interrupted', 0, 1, () => core.revokeTurn('interrupted')],
    ['cancelled', 0, 1, () => core.revokeTurn('cancelled')], ['mute', 1, 0, () => session.setMuted(true)],
    ['unmute', 1, 0, () => session.setMuted(false)], ['route', 1, 0, route], ['review', 1, 0, () => session.review()]
  ]
  for (const [cause, generations, turnsBy, change] of changes) {
    core.runTool({ call_id: cause })
    const before = session.state
    await change()
    assert.equal(kept(() => { writes++ }), false, cause)
    assert.deepEqual([session.state.generation - before.generation, session.state.turn - before.turn],
      [generations, turnsBy], cause)
    const revoked = events.findLast(e => e.kind === 'revoked')
    assert.deepEqual([revoked.cause, revoked.generation, revoked.turn], [cause, session.generation, session.turn])
  }
  assert.equal(routes, 1)
  assert.equal(writes, 0)
})

for (const provider of ['openai', 'gemini']) {
  test('only capture changes drop held audio, with a tool pending · ' + provider, async t => {
    const world = platform(t, { now: 0 })
    t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })
    const google = provider === 'gemini', signals = []
    const session = createVoiceSession({ adapter: google ? gemini : openai, audio: { pause() {}, play: async () => {} },
      execute(call, signal) { signals.push(signal); return new Promise(() => {}) } })
    t.after(() => session.stop())
    const wire = async msg => {
      ;(google ? world.socket.onmessage : world.channel.onmessage)({ data: JSON.stringify(msg) })
      await tick()
    }
    session.start()
    await tick()
    world.permission.resolve()
    await tick()
    if (google) await wire({ setupComplete: {} })
    else world.channel.onopen()
    await tick()
    let flushes = 0, calls = 0
    const post = world.port.postMessage
    world.port.postMessage = data => { if (data.epoch) flushes++; post(data) }
    const pend = async () => {
      const id = 'c' + ++calls
      if (google) return wire({ toolCall: { functionCalls: [{ id, name: 'add_item', args: {} }] } })
      await wire({ type: 'response.created', response: { id } })
      await wire({ type: 'response.done', response: { id, status: 'completed',
        output: [{ type: 'function_call', call_id: id, name: 'add_item', arguments: '{}' }] } })
    }
    const check = async (change, dropped) => {
      await pend()
      assert.equal(signals.length, calls)
      const before = flushes
      await change()
      await tick()
      assert.ok(signals.at(-1).aborted)
      assert.equal(flushes - before, dropped)
    }
    await check(() => wire(google ? { serverContent: { inputTranscription: { text: 'wait' } } }
      : { type: 'input_audio_buffer.speech_started' }), 0)
    await check(() => wire(google ? { serverContent: { interrupted: true } }
      : { type: 'output_audio_buffer.cleared' }), 0)
    await check(() => session.setMuted(true), 1)
    await check(() => session.setMuted(false), 1)
    await check(() => {
      world.devices = [...world.devices, { kind: 'audiooutput', deviceId: 'new', groupId: 'n' }]
      world.media.dispatchEvent(new Event('devicechange'))
    }, 1)
    assert.equal(session.generation, 3)
  })
}

test('commit refuses asynchronous writes', async t => {
  let refused
  const h = bare(t, (call, signal, commit) => {
    try { commit(async () => {}) } catch { refused = true }
    return {}
  })
  h.run({ call_id: 'a' })
  assert.ok(refused)
})

test('commit works once and expires when its call settles', async t => {
  let writes = 0, kept, mode
  const write = () => { writes++ }
  const h = bare(t, (call, signal, commit) => {
    kept = commit
    if (mode === 'twice') return [commit(write), commit(write)]
    if (mode === 'nested') return commit(() => { writes++; commit(write) })
    if (mode === 'refused') return [commit(() => false), commit(write)]
    if (mode === 'async') return Promise.resolve({})
    return {}
  })
  h.run({ call_id: 'sync' })
  assert.equal(kept(write), false)
  mode = 'async'
  await h.run({ call_id: 'async' })
  assert.equal(kept(write), false)
  assert.equal(writes, 0)
  mode = 'twice'
  assert.deepEqual(h.run({ call_id: 'twice' }), [true, false])
  mode = 'nested'
  assert.equal(h.run({ call_id: 'nested' }), true)
  mode = 'refused'
  assert.deepEqual(h.run({ call_id: 'refused' }), [false, false])
  assert.equal(writes, 2)
})

test('a failed release stays failed until a repeated Stop or Review completes it', async t => {
  const h = bare(t, () => {})
  h.world.permission.resolve()
  await tick()
  h.world.stuck = true
  assert.equal(h.session.stop().localRelease, 'failed')
  assert.equal(h.session.review().localRelease, 'failed')
  assert.equal(h.session.state.capture, 'unknown')
  h.world.stuck = false
  assert.equal(h.session.review().localRelease, 'released')
  assert.equal(h.world.openTracks, 0)
})

test('a microphone granted after Stop that will not close reports a failed release', async t => {
  const h = bare(t, () => {})
  h.world.stuck = true
  assert.equal(h.session.stop().localRelease, 'released')
  h.world.permission.resolve()
  await tick()
  assert.equal(h.session.state.localRelease, 'failed')
})

test('a new audio device resets held audio and a camera does not', async t => {
  const h = bare(t, () => {})
  h.world.permission.resolve()
  await tick()
  await tick()
  const plug = async device => {
    h.world.devices = [...h.world.devices, device]
    h.world.media.dispatchEvent(new Event('devicechange'))
    await tick()
  }
  await plug({ kind: 'videoinput', deviceId: 'camera', groupId: 'g4' })
  assert.equal(h.routes, 0)
  await plug({ kind: 'audiooutput', deviceId: 'new', groupId: 'g5' })
  assert.equal(h.routes, 1)
  assert.equal(h.session.state.transport, 'connecting')
})

test('an unknown capture path is refused before anything opens', () => {
  for (const [adapter, capture] of [[openai, 'other'], [gemini, 'timer']]) {
    assert.throws(() => createVoiceSession({ adapter, capture }), /Unsupported capture path/)
  }
})

test('only losing the microphone in use or an output counts as removal', () => {
  const device = (kind, deviceId, groupId) => ({ kind, deviceId, groupId })
  const before = [device('audioinput', 'default', 'a'), device('audioinput', 'mic', 'a'), device('audioinput', 'other', 'b'),
    device('audiooutput', 'speaker', 'c'), device('videoinput', 'camera', 'd')]
  const without = id => before.filter(d => d.deviceId !== id)
  const active = { deviceId: 'mic', groupId: 'a' }
  assert.equal(removed(before, without('mic'), active), true)
  assert.equal(removed(before, without('mic'), { deviceId: 'default', groupId: 'a' }), true)
  assert.equal(removed(before, without('speaker'), active), true)
  for (const id of ['other', 'camera', 'default']) assert.equal(removed(before, without(id), active), false)
  assert.equal(removed(before, [...before, device('audiooutput', 'headset', 'e')], active), false)
})
