import test from 'node:test'
import assert from 'node:assert/strict'
import { encoder, resampler } from './pcm.mjs'
import { lookahead } from './lookahead.mjs'
import { geminiTools } from './gemini.mjs'

test('80 ms lookahead, signed little-endian PCM, speaker reset and mute',() => {
  const core = lookahead(16000), encode = encoder(core)
  const frame = new Float32Array(320).fill(-.5)
  const sample = () => new DataView(encode(frame)).getInt16(0,true)
  for(let i=0;i<4;i++) assert.equal(sample(),0)
  assert.equal(sample(),-16383)
  core.play(true)
  assert.equal(sample(),0)
  core.reset({mute:true})
  for(let i=0;i<8;i++) assert.equal(sample(),0)
})
test('batch deduplication and cancellation return one Gemini envelope',async () => {
  const sent = [], calls = []
  const tools = geminiTools(e=>sent.push(e),c=>{calls.push(c.call_id); return {added:true}})
  const a = {id:'a',name:'add_item',args:{text:'Walk'}}
  tools.cancel(['b'])
  await tools.batch([a,a,{...a,id:'b'}])
  await tools.batch([a])
  assert.deepEqual(calls,['a'])
  assert.deepEqual(sent,[{toolResponse:{functionResponses:[{id:'a',name:'add_item',response:{added:true}}]}}])
})
test('teardown suppresses late function results',async () => {
  const work = Promise.withResolvers(), sent = []
  const tools = geminiTools(e=>sent.push(e),()=>work.promise)
  const batch = tools.batch([{id:'a',name:'add_item',args:{text:'Walk'}}])
  await Promise.resolve()
  tools.close()
  work.resolve({})
  await batch
  assert.deepEqual(sent,[])
})

test('constrained socket waits for setup, handles interruption and stops before review',async t => {
  const sent = [], states = [], said = [], reasons = []
  let socket, source, port, released = false
  const track = {stop(){released = true}}
  const stream = {getTracks:()=>[track], getAudioTracks:()=>[track]}
  const globals = {
    document:new EventTarget(), window:new EventTarget(),
    fetch:async()=>Response.json({token:'auth_tokens/mock-credential',setup:{model:'demo'}}),
    navigator:{mediaDevices:{getUserMedia:async()=>stream}},
    AudioContext:class {
      audioWorklet = {addModule:async()=>{}}
      currentTime = 0
      async resume() {}
      async close() {}
      createMediaStreamSource(){return {connect:n=>n}}
      createBuffer(_,length,rate){return {duration:length/rate,getChannelData:()=>new Float32Array(length)}}
      createBufferSource(){return source = {connect(){},start(){},stop(){this.done=true}}}
    },
    AudioWorkletNode:class { port = port = {postMessage(){}}; connect(){} disconnect(){} },
    WebSocket:class {
      constructor(url){this.url=url;socket=this;this.readyState=1}
      send(data){sent.push(JSON.parse(data))}
      close(){this.readyState=3}
    }
  }
  for (const [name,value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis,name)
    Object.defineProperty(globalThis,name,{value,configurable:true})
    t.after(()=>{if(old) Object.defineProperty(globalThis,name,old); else delete globalThis[name]})
  }
  const {connectGemini} = await import('./gemini.mjs')
  t.mock.timers.enable({apis:['setTimeout','setInterval']})
  const client = connectGemini({status:s=>states.push(s),ended:r=>reasons.push(r),execute(){},transcript:(...a)=>said.push(a)})
  t.after(()=>client.stop())
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(socket.url,'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained?access_token=auth_tokens%2Fmock-credential')
  socket.onopen()
  port.onmessage({data:{epoch:0,pcm:new ArrayBuffer(640)}})
  assert.deepEqual(sent,[{setup:{model:'demo'}}])
  const emit = msg=>socket.onmessage({data:JSON.stringify(msg)})
  await emit({setupComplete:{}})
  port.onmessage({data:{epoch:0,pcm:new ArrayBuffer(640)}})
  assert.equal(sent[1].realtimeInput.audio.mimeType,'audio/pcm;rate=16000')
  await emit({serverContent:{modelTurn:{parts:[{inlineData:{mimeType:'audio/pcm;rate=24000',data:'AAA='}}]}}})
  assert.equal(states.at(-1),'Speaking')
  source.onended()
  t.mock.timers.tick(249)
  await emit({serverContent:{}})
  assert.equal(states.at(-1),'Speaking')
  t.mock.timers.tick(1)
  assert.equal(states.at(-1),'Listening')
  await emit({serverContent:{modelTurn:{parts:[{inlineData:{mimeType:'audio/pcm;rate=24000',data:'AAA='}}]}}})
  await emit({serverContent:{interrupted:true}})
  assert.ok(source.done)
  assert.equal(states.at(-1),'Listening')
  said.length = 0
  await emit({serverContent:{inputTranscription:{text:'heard'},turnComplete:true}})
  assert.deepEqual(said,[['Assistant']])
  client.mute()
  assert.equal(states.at(-1),'Muted')
  assert.deepEqual(sent.at(-1),{realtimeInput:{audioStreamEnd:true}})
  const before = sent.length
  t.mock.timers.tick(90000)
  assert.equal(sent.length,before+3)
  assert.equal(atob(sent.at(-1).realtimeInput.audio.data),'\0'.repeat(640))
  client.mute()
  t.mock.timers.tick(30000)
  assert.equal(sent.length,before+3)
  // Two toggles started two new epochs. Packets queued before them are dropped.
  for (const epoch of [0,1]) port.onmessage({data:{epoch,pcm:new ArrayBuffer(640)}})
  assert.equal(sent.length,before+3)
  port.onmessage({data:{epoch:2,pcm:new ArrayBuffer(640)}})
  assert.equal(sent.length,before+4)
  // Thirty seconds of unplayed reply is the limit. The chunk that crosses it ends the session.
  const second = Buffer.alloc(48000).toString('base64')
  const chunk = ()=>emit({serverContent:{modelTurn:{parts:[{inlineData:{mimeType:'audio/pcm;rate=24000',data:second}}]}}})
  for (let i=0;i<30;i++) await chunk()
  assert.deepEqual(reasons,[])
  // Later parts of the same message stay silent too.
  const part = {inlineData:{mimeType:'audio/pcm;rate=24000',data:second}}, last = source
  await emit({serverContent:{modelTurn:{parts:[part,part]}}})
  assert.deepEqual(reasons,['Reply audio fell too far behind'])
  assert.equal(source,last)
  assert.equal(client.session.state.playback,'idle')
  assert.ok(source.done)
  assert.equal(socket.readyState,3)
  assert.ok(released)
})
test('cancellation aborts the running tool before it can change the draft',async () => {
  const work = Promise.withResolvers(), sent = [], draft = []
  let seen
  const tools = geminiTools(e=>sent.push(e),async (call,signal)=>{
    seen = signal
    await work.promise
    if (!signal.aborted) draft.push(call.call_id)
    return {}
  })
  const batch = tools.batch([{id:'a',name:'add_item',args:{text:'Walk'}}])
  await new Promise(resolve=>setImmediate(resolve))
  tools.cancel(['a'])
  assert.ok(seen.aborted)
  work.resolve()
  await batch
  assert.deepEqual(draft,[])
  assert.deepEqual(sent,[])
})
test('device rates resample to 16 kHz without losing level',() => {
  for (const rate of [16000,24000,44100,48000]) {
    const out = []
    const push = resampler(rate,x=>out.push(x))
    for (let i=0;i<rate;i++) push(.5)
    assert.ok(Math.abs(out.length-16000) <= 1, rate + ':' + out.length)
    assert.ok(out.every(x=>Math.abs(x-.5) < 1e-6))
  }
})
