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
  assert.deepEqual(await health.json(),{ok:true,providers:{openai:true,gemini:Boolean(process.env.GEMINI_API_KEY?.trim())}})
  for (const path of ['/','/index.html','/showcase/showcase.mjs','/browser/variant-a-pill/', ...['style.css','app.mjs','logic.mjs','voice.mjs','gemini.mjs','pcm.mjs'].map(n => '/browser/variant-a-pill/' + n)]) {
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
