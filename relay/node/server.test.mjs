import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { request } from 'node:http'
import { localServer } from './server.mjs'

test('bound port drives asset, host and origin checks and local relay', async t => {
  const get = globalThis.fetch
  let requests = 0
  t.mock.method(globalThis,'fetch',async () => {
    requests++
    return Response.json({value:'temporary-test-value',expires_at:Math.ceil(Date.now()/1000)+60})
  })
  const original = process.env.OPENAI_API_KEY
  process.env.OPENAI_API_KEY = 'offline-test-value'
  const server = localServer(0)
  if (original === undefined) delete process.env.OPENAI_API_KEY
  else process.env.OPENAI_API_KEY = original
  server.listen(0,'localhost')
  t.after(() => server.close())
  await once(server,'listening')
  const base = 'http://localhost:' + server.address().port
  const health = await get(base+'/api/health')
  assert.deepEqual(await health.json(),{ok:true,micCheck:true,providers:{openai:true,gemini:Boolean(process.env.GEMINI_API_KEY?.trim())}})
  for (const path of ['/','/index.html','/showcase/showcase.mjs','/browser/variant-a-pill/', ...['style.css','app.mjs','logic.mjs','session.mjs','voice.mjs','gemini.mjs','pcm.mjs','gate.mjs','lookahead.mjs'].map(n => '/browser/variant-a-pill/' + n)]) {
    const res = await get(base+path)
    assert.equal(res.status,200)
    assert.ok((await res.text()).length)
  }
  assert.equal((await get(base+'/server.mjs')).status,404)
  const req = request(base,{headers:{host:'wrong.invalid'}})
  req.end()
  const [res] = await once(req,'response')
  res.resume()
  assert.equal(res.statusCode,403)
  const post = origin => get(base+'/api/client_secrets',{method:'POST',body:'{}',
    headers:{origin,'content-type':'application/json; charset=utf-8'}})
  assert.equal((await post('https://wrong.invalid')).status,401)
  for (const status of [200,200,200,429]) assert.equal((await post(base)).status,status)
  assert.equal(requests,3)
})

test('local microphone check serves only its page and bundled assets with connections disabled', async t => {
  const server = localServer(0)
  server.listen(0, 'localhost')
  t.after(() => server.close())
  await once(server, 'listening')
  const base = 'http://localhost:' + server.address().port
  for (const [path, mime] of [['', 'text/html'], ['/style.css', 'text/css'], ['/check.mjs', 'text/javascript']]) {
    const reply = await fetch(base + '/mic-check' + path)
    assert.equal(reply.status, 200)
    assert.equal(reply.headers.get('content-type'), mime + '; charset=utf-8')
    const directives = reply.headers.get('content-security-policy').split('; ')
    for (const rule of ["default-src 'none'", "script-src 'self'", "frame-ancestors 'none'", "connect-src 'none'"]) {
      assert.ok(directives.includes(rule))
    }
    assert.equal(reply.headers.get('cache-control'), 'no-store')
    assert.ok((await reply.text()).length)
  }
  for (const path of ['/mic-check/', '/mic-check.html', '/mic-check?start', '/relay/node/mic-check-page.mjs',
    '/relay/node/mic-check.mjs', '/mic-check/check.mjs?extra', '/mic-check/anything.css']) {
    assert.equal((await fetch(base + path)).status, 404, path)
  }
  assert.equal((await fetch(base + '/mic-check', { method: 'POST' })).status, 404)
})
