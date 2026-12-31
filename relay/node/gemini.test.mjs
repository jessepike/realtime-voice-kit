import test from 'node:test'
import assert from 'node:assert/strict'
import { createRelay } from './relay.mjs'

const request = (body='{}') => new Request('https://example.invalid/api/gemini/token',{
  method:'POST',headers:{'content-type':'application/json'},body
})
const config = {geminiKey:'  fake-material  ',authenticate:()=> 'demo',claimStart:()=>true}
test('single-use constrained setup, trimmed key and filtered response',async () => {
  let sent
  const relay = createRelay({...config,upstream:async (url,options) => {
    sent = {url,...options}
    return Response.json({name:'auth_tokens/mock-credential',extra:'ignored'})
  }})
  const result = await (await relay(request())).json()
  assert.equal(sent.url,'https://generativelanguage.googleapis.com/v1beta/auth_tokens')
  assert.equal(sent.headers['x-goog-api-key'],'fake-material')
  const body = JSON.parse(sent.body)
  assert.equal(body.uses,1)
  assert.deepEqual(result.setup,body.bidiGenerateContentSetup)
  assert.equal(result.extra,undefined)
  assert.equal(result.token,'auth_tokens/mock-credential')
})
test('reject malformed and capped requests before mint',async () => {
  let count = 0
  const relay = createRelay({...config,claimStart:()=>false,upstream:()=>count++})
  for (const body of ['{"model":"x"}','[]',' '.repeat(65537)]) assert.equal((await relay(request(body))).status,400)
  assert.equal((await relay(request())).status,429)
  assert.equal(count,0)
})
test('reject malformed or reflected credential',async () => {
  for (const name of ['auth_tokens/fake-material','bad',null]) {
    const relay = createRelay({...config,upstream:async()=>Response.json({name})})
    const result = await relay(request())
    assert.equal(result.status,503)
    assert.equal(await result.text(),'')
  }
})
