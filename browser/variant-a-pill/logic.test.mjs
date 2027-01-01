import test from 'node:test'
import assert from 'node:assert/strict'
import { gate, turns, draft, expiry, captions, holds } from './logic.mjs'

test('quiet frames, hangover and immediate mute', () => {
  const sample = gate()
  assert.equal(sample(.02, 0),false)
  assert.equal(sample(.02, 25),true)
  assert.equal(sample(0,975),true)
  assert.equal(sample(0,976),false)
  sample(.05,1000)
  assert.equal(sample(.05,1025),true)
  assert.equal(sample(.05,1050,false,0,true),false)
})
test('speaker threshold and 250 ms tail still admit deliberate speech', () => {
  const sample = gate()
  for (let t=0;t<350;t+=25) assert.equal(sample(.025,t,t<100,100),false)
  sample(.025,350,false,100)
  assert.equal(sample(.025,375,false,100),true)
  const loud = gate()
  assert.deepEqual([0,25,50].map(t => loud(.05,t,true)),[false,false,true])
})
test('rising noise floor raises the quiet threshold', () => {
  const sample = gate()
  for (let i=0;i<100;i++) sample(.012,i*25,false)
  assert.equal(sample(.018,2600,false),false)
  assert.equal(sample(.018,2625,false),false)
})
test('only bounded draft text is accepted', () => {
  const valid = { name: 'add_item', arguments: '{"text":" map "}' }
  assert.equal(draft(valid),'map')
  assert.equal(draft({ ...valid, name: 'seal' }),null)
  for (const args of ['null','{','{"text":" "}','{"text":"a","seal":true}',JSON.stringify({ text:'a'.repeat(141) })])
    assert.equal(draft({ ...valid, arguments:args }),null)
})
test('session and idle limits are independent', () => {
  assert.equal(expiry(300000,0,290000),'Session limit reached')
  assert.equal(expiry(180000,0,0),'Idle session ended')
  assert.equal(expiry(179999,0,0),undefined)
})
test('a failed local release and an unknown remote end hold different things', () => {
  const state = (localRelease, remoteTermination) => ({ localRelease, remoteTermination })
  assert.deepEqual(holds(undefined),{ local:false, remote:false, review:false, start:false })
  assert.deepEqual(holds(state('released','unknown')),{ local:false, remote:true, review:false, start:true })
  assert.equal(holds(state('released','unknown'),true).start,false)
  assert.deepEqual(holds(state('failed','unknown'),true),{ local:true, remote:false, review:true, start:true })
  assert.equal(holds(state('released','not-started')).start,false)
  assert.equal(holds(state('pending','open')).start,false)
})
const done = { type:'response.done',response:{status:'completed',output:[{ type:'function_call',call_id:'one' }]} }
test('coalesce updates across response and tool execution', async () => {
  const sent = [], task = Promise.withResolvers()
  const flow = turns(e => sent.push(e), () => task.promise)
  await flow.event({type:'response.created'})
  flow.update({max_output_tokens:128})
  const work = flow.event(done)
  flow.update({max_output_tokens:256})
  assert.equal(sent.length,0)
  task.resolve({ok:true})
  await work
  assert.deepEqual(sent.map(e => e.type),['conversation.item.create','session.update','response.create'])
  assert.equal(sent[1].session.max_output_tokens,256)
})
test('stop suppresses results from pending tool', async () => {
  const sent = []
  const flow = turns(e => sent.push(e),async () => true)
  const work = flow.event(done)
  flow.close()
  await work
  assert.deepEqual(sent,[])
})
test('barge-in while a tool runs suppresses stale continuation', async () => {
  const sent = []
  const flow = turns(e => sent.push(e),async () => true)
  const work = flow.event(done)
  await flow.event({type:'input_audio_buffer.speech_started'})
  await work
  assert.deepEqual(sent.map(e => e.type),['conversation.item.create'])
})
test('caption fragments join per speaker and keep the turn cap', () => {
  const log = { children: [], append(n) { n.remove = () => this.children.splice(this.children.indexOf(n),1); this.children.push(n) },
    get firstChild() { return this.children[0] } }
  const say = captions(log, () => ({}))
  say('You','Add a ',true)
  say('You','water break',true)
  say('Assistant','Added',true)
  say()
  say('Assistant','Next',true)
  assert.deepEqual(log.children.map(n => n.textContent),['You \u00b7 Add a water break','Assistant \u00b7 Added','Assistant \u00b7 Next'])
  say('You','One')
  say('You','Two')
  assert.equal(log.children.length,5)
  say()
  for (let i=0;i<100;i++) say('You','x',true)
  assert.equal(log.children.length,6)
  for (let i=0;i<30;i++) say('You','full turn')
  assert.equal(log.children.length,24)
})
test('interleaved and late fragments stay on their own speaker line', () => {
  const log = { children: [], append(n) { n.remove = () => this.children.splice(this.children.indexOf(n),1); this.children.push(n) },
    get firstChild() { return this.children[0] } }
  const say = captions(log, () => ({}), 3)
  const lines = () => log.children.map(n => n.textContent)
  say('You','Add a ',true)
  say('Assistant','Sure, ',true)
  say('You','water ',true)
  say('Assistant','adding it.',true)
  say('Assistant')
  say('You','break',true)
  assert.deepEqual(lines(),['You \u00b7 Add a water break','Assistant \u00b7 Sure, adding it.'])
  say('Assistant','Done',true)
  say('You')
  say('You','Next',true)
  assert.deepEqual(lines(),['Assistant \u00b7 Sure, adding it.','Assistant \u00b7 Done','You \u00b7 Next'])
  for (const word of ['a','b','c']) say('Other',word)
  say('You',' again',true)
  assert.equal(lines().at(-1),'You \u00b7  again')
})
