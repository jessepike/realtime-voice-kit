import { createServer } from 'node:http'
import { Readable } from 'node:stream'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { createRelay } from './relay.mjs'
import { micPage } from './mic-check-page.mjs'

// Vercel Web Handler. Supply host callbacks before deployment. Closed by default.
export default { fetch: createRelay() }

const folder = 'browser/variant-a-pill/'
const assets = new Map([['/', 'index.html'], ['/index.html', 'index.html'], ['/' + folder, folder + 'index.html']])
for (const file of ['showcase/showcase.css', 'showcase/showcase.mjs', 'showcase/walk.mjs',
  'browser/components/views.mjs', 'browser/components/views.css',
  ...['index.html','style.css','app.mjs','voice.mjs','session.mjs','logic.mjs','gemini.mjs','pcm.mjs','gate.mjs','lookahead.mjs'].map(name => folder + name)]) {
  assets.set('/' + file, file)
}

// Only the loopback server creates this page. There is no HTML asset for static hosts.
const checkAssets = new Map([
  ['/mic-check', null],
  ['/mic-check/style.css', 'mic-check.css'],
  ['/mic-check/check.mjs', 'mic-check.mjs']
])
const checkPolicy = "default-src 'none'; script-src 'self'; style-src 'self'; img-src data:; " +
  "connect-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
const loopback = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

export function localServer(port = 8787) {
  let date, starts = 0
  const providers = { openai: Boolean(process.env.OPENAI_API_KEY?.trim()), gemini: Boolean(process.env.GEMINI_API_KEY?.trim()) }
  const relay = createRelay({
    authenticate: request => request.headers.get('origin') === 'http://localhost:' + server.address().port ? 'demo' : null,
    claimStart: ({ day }) => {
      if (day !== date) { date = day; starts = 0 }
      return ++starts <= 3
    }
  })
  const server = createServer({ requestTimeout: 20000 }, async (req, res) => {
    try {
      const host = 'localhost:' + server.address().port
      const origin = 'http://' + host
      if (req.headers.host !== host || !req.url.startsWith('/') || req.url.startsWith('//')) {
        res.writeHead(403).end()
        return
      }
      const micCheck = loopback.has(req.socket.remoteAddress)
      if (req.method === 'GET' && req.url === '/api/health') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff' }).end(JSON.stringify({ ok: true, providers, micCheck }))
        return
      }
      if (req.method === 'GET' && micCheck && checkAssets.has(req.url)) {
        const file = checkAssets.get(req.url)
        const mime = !file ? 'text/html' : file.endsWith('.css') ? 'text/css' : 'text/javascript'
        const data = file ? await readFile(new URL(file, import.meta.url)) : micPage
        res.writeHead(200, { 'Content-Type': mime + '; charset=utf-8', 'Cache-Control': 'no-store',
          'Content-Security-Policy': checkPolicy, 'Permissions-Policy': 'microphone=(self), camera=()',
          'Referrer-Policy': 'no-referrer', 'Cross-Origin-Resource-Policy': 'same-origin',
          'X-Content-Type-Options': 'nosniff' }).end(data)
        return
      }
      if (req.method === 'GET' && assets.has(req.url)) {
        const name = assets.get(req.url)
        const mime = name.endsWith('.mjs') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : 'text/html'
        const data = await readFile(new URL('../../' + name, import.meta.url))
        res.writeHead(200, { 'Content-Type': mime + '; charset=utf-8', 'Cache-Control': 'no-store',
          'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; connect-src 'self' wss://generativelanguage.googleapis.com; frame-ancestors 'none'; base-uri 'none'; form-action 'self'" }).end(data)
        return
      }
      if (req.method !== 'POST' || !['/api/calls', '/api/client_secrets','/api/gemini/token'].includes(req.url)) {
        res.writeHead(404).end()
        return
      }
      const controller = new AbortController()
      res.on('close', () => controller.abort())
      const result = await relay(new Request(origin + req.url, { method: req.method, headers: req.headers,
        body: Readable.toWeb(req), duplex: 'half', signal: controller.signal }))
      res.writeHead(result.status, Object.fromEntries(result.headers)).end(Buffer.from(await result.arrayBuffer()))
    } catch { if (!res.headersSent) res.writeHead(503); res.end() }
  })
  return server
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  localServer().listen(8787, 'localhost', () => console.log('Open http://localhost:8787'))
}
