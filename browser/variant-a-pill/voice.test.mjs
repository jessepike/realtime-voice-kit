import test from 'node:test'
import assert from 'node:assert/strict'
import { connect } from './voice.mjs'

async function setup(t, options = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const sent = [], reasons = [], states = [], gains = [], posted = [], modules = []
  const channel = { readyState: 'open', send: data => sent.push(JSON.parse(data)), close() {} }
  const track = { enabled: true, stop() {} }, outbound = { enabled: true, stop() {} }
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] }
  const node = { connect: () => node }
  const meter = { getFloatTimeDomainData: data => data.fill(.08) }
  class Context {
    audioWorklet = { addModule: async url => { modules.push(url.pathname.split('/').at(-1)) } }
    resume() {}
    async close() {}
    createMediaStreamSource() { return node }
    createAnalyser() { return meter }
    createGain() { return { ...node, gain: { setTargetAtTime: v => gains.push(v), cancelScheduledValues() {}, setValueAtTime: v => gains.push(v) } } }
    createDelay() { return { ...node, delayTime: {} } }
    createMediaStreamDestination() { return { stream: { getAudioTracks: () => [outbound] } } }
  }
  const peer = {
    addTrack() {}, getReceivers: () => [], close() {}, createDataChannel: () => channel,
    createOffer() {}, setLocalDescription() {}, localDescription: { sdp: 'offer' },
    setRemoteDescription() { this.installed = true; channel.onopen() }
  }
  let worklet
  class WorkletNode {
    constructor(ctx, name, settings) { worklet = this; Object.assign(this, { name, settings }) }
    port = { postMessage: data => { if (Object.keys(data).length) posted.push(data) } }
    connect() { return this }
    disconnect() { this.closed = true }
  }
  const tick = () => new Promise(resolve => setImmediate(resolve))
  let url
  const globals = {
    window: new EventTarget(), document: new EventTarget(), AudioContext: Context, AudioWorkletNode: WorkletNode,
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
  const audio = { muted: options.muted ?? false, paused: false, pause() { this.paused = true } }
  const client = connect({ audio, status: s => states.push(s), transcript() {},
    execute: () => options.tool ?? {}, ended: reason => reasons.push(reason), endpoint:'/custom',
    capture: options.capture })
  await tick()
  assert.equal(url,'/custom')
  const emit = (type,data = {}) => channel.onmessage({data:JSON.stringify({type,...data})})
  return { client, peer, channel, sent, reasons, states, emit, tick, meter, gains, posted, modules, outbound, track, worklet, audio }
}
const batch = {response:{status:'completed', output:[{type:'function_call',call_id:'one'}]}}
test('a hung tool reaches its own deadline', async t => {
  const h = await setup(t,{tool:new Promise(() => {})})
  h.emit('response.done',batch)
  t.mock.timers.tick(15000)
  assert.deepEqual(h.reasons,['Tool timed out'])
  assert.deepEqual(h.sent,[])
})
test('speech answers a pending tool as unchanged without a continuation', async t => {
  const h = await setup(t,{tool:new Promise(() => {})})
  const job = h.emit('response.done',batch)
  await h.emit('input_audio_buffer.speech_started')
  await job
  t.mock.timers.tick(15000)
  assert.deepEqual(h.sent.map(e => e.type),['conversation.item.create'])
  assert.equal(h.sent[0].item.output,'{"error":"Draft unchanged"}')
  assert.deepEqual(h.reasons,[])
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
  const h = await setup(t,{capture:'timer'})
  assert.deepEqual(h.modules,[])
  assert.equal(h.meter.fftSize,2048)
  t.mock.timers.tick(250)
  h.client.mute()
  t.mock.timers.tick(100)
  assert.deepEqual(h.gains,[1,0])
})
test('playback start drops the speech hold but still admits a loud interruption', async t => {
  const h = await setup(t,{capture:'timer'})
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
test('the worklet path opens the track only after the newest reset is confirmed', async t => {
  const h = await setup(t)
  assert.deepEqual([h.modules,h.worklet.name,h.worklet.settings.outputChannelCount],[['gate.mjs'],'gate',[1]])
  const confirm = epoch => h.worklet.port.onmessage({data:{epoch}})
  h.client.mute()
  assert.deepEqual([h.track.enabled,h.outbound.enabled],[false,false])
  h.client.mute()
  assert.deepEqual([h.track.enabled,h.outbound.enabled],[true,false])
  confirm(1)
  assert.equal(h.outbound.enabled,false)
  confirm(2)
  assert.equal(h.outbound.enabled,true)
  t.mock.timers.tick(2000)
  assert.deepEqual(h.reasons,[])
  assert.deepEqual(h.posted,[{epoch:1,mute:true,route:false},{epoch:2,mute:false,route:false}])
})
test('neither a cancelled reply nor the person speaking resets held audio', async t => {
  const h = await setup(t)
  const resets = () => h.posted.filter(m => m.epoch).length
  await h.emit('response.created',{response:{id:'a'}})
  await h.emit('output_audio_buffer.started',{response_id:'a'})
  await h.emit('input_audio_buffer.speech_started')
  await h.emit('output_audio_buffer.cleared',{response_id:'a'})
  await h.emit('response.done',{response:{id:'a',status:'cancelled'}})
  assert.equal(resets(),0)
  assert.deepEqual(h.posted.map(m => m.speaking).filter(x => x !== undefined).slice(0,2),[true,false])
  await h.emit('response.created',{response:{id:'b'}})
  await h.emit('response.done',{response:{id:'b',status:'cancelled'}})
  assert.equal(resets(),0)
  assert.deepEqual([h.client.session.generation,h.client.session.turn > 1],[0,true])
})
test('interrupting a playing element silences it immediately and only the matching end restores it', async t => {
  const { emit, audio, client } = await setup(t)
  const start = async id => {
    await emit('response.created', { response: { id } })
    await emit('output_audio_buffer.started', { response_id: id })
    assert.equal(audio.muted, false)
  }
  await start('one')
  const speech = emit('input_audio_buffer.speech_started')
  assert.equal(audio.muted, true)
  await speech
  await emit('input_audio_buffer.speech_started')
  await emit('output_audio_buffer.cleared', { response_id: 'one' })
  assert.equal(audio.muted, false)
  await start('two')
  const cancel = emit('response.done', { response: { id: 'two', status: 'cancelled' } })
  assert.equal(audio.muted, true)
  await cancel
  await emit('output_audio_buffer.stopped', { response_id: 'one' })
  assert.equal(audio.muted, true)
  await emit('output_audio_buffer.stopped', { response_id: 'two' })
  assert.equal(audio.muted, false)
  await start('three')
  await emit('input_audio_buffer.speech_started')
  await start('four')
  await emit('input_audio_buffer.speech_started')
  await emit('output_audio_buffer.cleared', { response_id: 'three' })
  assert.equal(audio.muted, true)
  client.stop()
  assert.equal(audio.paused, true)
  assert.equal(audio.muted, false)
})
test('a fresh reply and teardown respect an element already muted by its host', async t => {
  const { emit, audio, client } = await setup(t, { muted: true })
  await emit('output_audio_buffer.started', { response_id: 'old' })
  await emit('input_audio_buffer.speech_started')
  await emit('output_audio_buffer.started', { response_id: 'new' })
  await emit('output_audio_buffer.stopped', { response_id: 'old' })
  assert.equal(audio.muted, true)
  await emit('input_audio_buffer.speech_started')
  client.stop()
  assert.equal(audio.muted, true)
})
test('cancelling playout while a later reply is generating leaves the new reply intact', async t => {
  const { emit, audio, states } = await setup(t)
  await emit('output_audio_buffer.started', { response_id: 'old' })
  await emit('response.created', { response: { id: 'new' } })
  await emit('response.done', { response: { id: 'old', status: 'cancelled' } })
  assert.equal(audio.muted, true)
  assert.equal(states.at(-1), 'Thinking')
  await emit('output_audio_buffer.started', { response_id: 'new' })
  assert.equal(audio.muted, false)
  assert.equal(states.at(-1), 'Speaking')
})
test('an unconfirmed reset or a failed processor ends the session with a reason', async t => {
  const h = await setup(t)
  h.client.mute()
  t.mock.timers.tick(2000)
  assert.deepEqual(h.reasons,['Microphone processing stopped'])
  assert.ok(h.worklet.closed)
})
