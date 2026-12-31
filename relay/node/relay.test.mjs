import test from 'node:test'
import assert from 'node:assert/strict'
import { createRelay } from './relay.mjs'

const sdp = 'v=0\r\no=- 1 1 IN IP4 host\r\ns=-\r\nt=0 0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n'
const request = (body = sdp, path = 'calls', headers = {}) => new Request('https://example.invalid/api/' + path,
  { method: 'POST', headers: { 'content-type': path === 'client_secrets' ? 'application/json' : 'application/sdp', ...headers }, body })
const config = { key: 'dummy-test-only', authenticate: () => 'test', claimStart: () => true,
  upstream: async () => new Response(sdp) }

test('SDP uses fixed model, server auth and bounded audio session', async () => {
  let options, target
  const relay = createRelay({ ...config, upstream: async (url, init) => {
    target = url
    options = init
    return new Response(sdp)
  } })
  const result = await relay(request())
  assert.equal(await result.text(), sdp)
  assert.equal(target, 'https://api.openai.com/v1/realtime/calls')
  assert.equal(options.headers.Authorization, 'Bearer ' + config.key)
  assert.equal(options.body.get('sdp'), sdp)
  const sent = JSON.parse(options.body.get('session'))
  assert.equal(sent.truncation.retention_ratio, .8)
  assert.equal(sent.model, 'gpt-realtime-2.1')
  assert.equal(sent.audio.input.transcription.model, 'gpt-transcribe')
  assert.equal(sent.max_output_tokens, 1024)
  assert.match(result.headers.get('cache-control'), /no-store/)
})
test('token response projects only ephemeral value and expiry', async () => {
  const data = { value: 'temporary-demo-value', expires_at: Math.floor(Date.now()/1000)+60 }
  const result = await createRelay({ ...config, upstream: async () => Response.json({ ...data, extra: 1 }) })(request('{}','client_secrets'))
  assert.deepEqual(await result.json(), data)
})
test('reject malformed, oversized, compressed, extra and video input before claiming', async () => {
  let count = 0
  const relay = createRelay({ ...config, claimStart: () => ++count })
  for (const input of [request(''), request('v=0'), request(sdp+'m=video 9 RTP 1\n'),
    request(sdp+sdp), request(sdp+'a='+ 'a'.repeat(65536)), request(sdp,'calls?key=0'),
    request(sdp,'calls',{'content-length':'65537'}), request(sdp,'calls',{'content-encoding':'gzip'}),
    request(sdp,'calls',{'content-type':'text/plain'}), request('{"model":"other"}','client_secrets'),
    request(new Uint8Array([255]))]) assert.equal((await relay(input)).status,400)
  assert.equal(count,0)
})
test('missing configuration, invalid user and exhausted cap never reach provider', async () => {
  let calls = 0
  for (const [override, status] of [[{ key: '' },503],[{ authenticate: () => null },401],
    [{ claimStart: () => false },429],[{ claimStart: () => null },503],[{ claimStart: undefined },503]]) {
    const relay = createRelay({ ...config, upstream: () => calls++, ...override })
    assert.equal((await relay(request())).status,status)
  }
  assert.equal(calls,0)
})
test('failed attempts consume a slot and upstream errors stay private', async () => {
  let claims = 0
  for (const response of [new Response('private',{ status: 403 }), new Response(sdp+'a='+config.key),
    new Response('invalid'),new Response('x'.repeat(65537))]) {
    const relay = createRelay({ ...config, claimStart: () => { claims++; return true }, upstream: () => response })
    const result = await relay(request())
    assert.equal(result.status,503)
    assert.equal(await result.text(),'')
  }
  assert.equal(claims,4)
})
test('deadline cancels signaling', async () => {
  const relay = createRelay({ ...config, timeout: 5, upstream: (_, { signal }) => new Promise((resolve,reject) => {
    const timer = setTimeout(() => resolve(new Response(sdp)), 200)
    signal.addEventListener('abort', () => { clearTimeout(timer); reject(Error()) })
  }) })
  assert.equal((await relay(request())).status,503)
})
test('trusted session, UTF-8 media type and normalized credential', async () => {
  let sent
  const relay = createRelay({ ...config, key:'  dummy-test-only  ', session:{type:'realtime',model:'sample'},
    upstream: (_,opts) => { sent = opts; return new Response(sdp+'a=dummy-test-only\r\n') } })
  const result = await relay(request(sdp,'calls',{'content-type':'application/sdp; charset=UTF-8'}))
  assert.equal(sent.headers.Authorization,'Bearer dummy-test-only')
  assert.equal(JSON.parse(sent.body.get('session')).model,'sample')
  assert.equal(result.status,503)
  assert.equal((await relay(request(sdp,'calls',{'content-type':'application/sdp; charset=other'}))).status,400)
})
