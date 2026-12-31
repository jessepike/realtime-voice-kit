import test from 'node:test'
import assert from 'node:assert/strict'
import { connect } from './voice.mjs'

async function setup(t, options = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const sent = [], reasons = [], states = [], gains = []
  const channel = { readyState: 'open', send: data => sent.push(JSON.parse(data)), close() {} }
  const track = { stop() {} }
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] }
  const node = { connect: () => node }
  const meter = { getFloatTimeDomainData: data => data.fill(.08) }
  class Context {
    resume() {}
    async close() {}
    createMediaStreamSource() { return node }
    createAnalyser() { return meter }
    createGain() { return { ...node, gain: { setTargetAtTime: v => gains.push(v) } } }
    createDelay() { return { ...node, delayTime: {} } }
    createMediaStreamDestination() { return { stream } }
  }
  const peer = {
    addTrack() {}, getReceivers: () => [], close() {}, createDataChannel: () => channel,
    createOffer() {}, setLocalDescription() {}, localDescription: { sdp: 'offer' },
    setRemoteDescription() { this.installed = true; channel.onopen() }
  }
  const tick = () => new Promise(resolve => setImmediate(resolve))
  let url
  const globals = {
    window: new EventTarget(), document: new EventTarget(), AudioContext: Context,
    navigator: { mediaDevices: { getUserMedia: async () => stream } },
    RTCPeerConnection: class { constructor() { return peer } },
    fetch: async target => { url = target; return { ok:true, text: () => options.answer ?? 'answer' } }
  }
  for (const [name,value] of Object.entries(globals)) {
    const before = Object.getOwnPropertyDescriptor(globalThis,name)
    Object.defineProperty(globalThis,name,{value, configurable:true})
    t.after(() => {
      if (before) Object.defineProperty(globalThis,name,before)
      else delete globalThis[name]
    })
  }
  const client = connect({ audio: { pause() {} }, status: s => states.push(s), transcript() {},
    execute: () => options.tool ?? {}, ended: reason => reasons.push(reason), endpoint:'/custom' })
  await tick()
  assert.equal(url,'/custom')
  const emit = (type,data = {}) => channel.onmessage({data:JSON.stringify({type,...data})})
  return { client, peer, channel, sent, reasons, states, emit, tick, meter, gains }
}
const batch = {response:{status:'completed', output:[{type:'function_call',call_id:'one'}]}}
test('speech and old playback cannot reset a pending tool deadline', async t => {
  const pending = Promise.withResolvers()
  const h = await setup(t,{tool:pending.promise})
  const job = h.emit('response.done',batch)
  t.mock.timers.tick(8000)
  await h.emit('input_audio_buffer.speech_started')
  await h.emit('output_audio_buffer.cleared')
  t.mock.timers.tick(7000)
  assert.deepEqual(h.reasons,['Tool timed out'])
  pending.resolve({})
  await job
  assert.deepEqual(h.sent,[])
})
test('continuation during playback has its own timeout', async t => {
  const h = await setup(t)
  await h.emit('output_audio_buffer.started')
  await h.emit('response.done',batch)
  assert.equal(h.sent.at(-1).type,'response.create')
  await h.emit('output_audio_buffer.stopped')
  assert.equal(h.states.at(-1),'Thinking')
  t.mock.timers.tick(15000)
  assert.deepEqual(h.reasons,['Reply timed out'])
})
test('barge-in collision and stale audio stop preserve newer response', async t => {
  const h = await setup(t)
  await h.emit('response.created',{response:{id:'new'}})
  await h.emit('error',{error:{code:'conversation_already_has_active_response'}})
  await h.emit('output_audio_buffer.stopped')
  assert.equal(h.states.at(-1),'Thinking')
  assert.deepEqual(h.reasons,[])
  t.mock.timers.tick(15000)
  assert.deepEqual(h.reasons,['Reply timed out'])
})
test('reconnect grace permits recovery and bounds prolonged loss', async t => {
  const {peer,reasons} = await setup(t)
  const change = state => { peer.connectionState = state; peer.onconnectionstatechange() }
  change('disconnected')
  t.mock.timers.tick(2000)
  change('connected')
  t.mock.timers.tick(5000)
  assert.deepEqual(reasons,[])
  change('disconnected')
  t.mock.timers.tick(5000)
  assert.deepEqual(reasons,['Disconnected'])
})
test('closed channel prevents toggle and tool sends', async t => {
  const h = await setup(t)
  h.channel.readyState = 'closed'
  h.client.brief(true)
  await h.emit('response.done',batch)
  assert.deepEqual(h.sent,[])
})
test('late SDP cannot install after stop', async t => {
  const pending = Promise.withResolvers()
  const h = await setup(t,{answer:pending.promise})
  h.client.stop()
  pending.resolve('late')
  await h.tick()
  assert.equal(h.peer.installed,undefined)
})
test('overlapping sample windows schedule one gain change per edge', async t => {
  const h = await setup(t)
  assert.equal(h.meter.fftSize,2048)
  t.mock.timers.tick(250)
  h.client.mute()
  t.mock.timers.tick(100)
  assert.deepEqual(h.gains,[1,0])
})
test('playback start drops the speech hold but still admits a loud interruption', async t => {
  const h = await setup(t)
  const level = value => { h.meter.getFloatTimeDomainData = data => data.fill(value) }
  level(.025)
  t.mock.timers.tick(100)
  level(.001)
  t.mock.timers.tick(25)
  assert.deepEqual(h.gains,[1])
  await h.emit('output_audio_buffer.started')
  t.mock.timers.tick(25)
  assert.deepEqual(h.gains,[1,0])
  level(.025)
  t.mock.timers.tick(200)
  assert.deepEqual(h.gains,[1,0])
  level(.08)
  t.mock.timers.tick(100)
  assert.deepEqual(h.gains,[1,0,1])
})
test('short replies and default replies set the raised token limits', async t => {
  const h = await setup(t)
  h.client.brief(true)
  h.client.brief(false)
  assert.deepEqual(h.sent.map(e => e.session.max_output_tokens),[256,1024])
})
