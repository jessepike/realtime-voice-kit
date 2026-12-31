import { createServer } from 'node:http'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { turns } from '../browser/variant-a-pill/logic.mjs'
import { createRelay } from '../relay/node/relay.mjs'

export function estimate({ input = 5000, output = 2000, inputRate = 30, outputRate = 60 } = {}) {
  if (![input, output, inputRate, outputRate].every(v => Number.isFinite(v) && v >= 0)) throw Error()
  return (input * inputRate + output * outputRate) / 1e6
}

// Loopback fixture replays the event channel, without codec or network timing.
export async function regression() {
  const call = id => ({ type:'function_call', call_id:id, name:'add_item', arguments:'{"text":"Map"}' })
  const done = (status, ...output) => ({ type:'response.done', response:{status,output} })
  const events = [
    {type:'response.created'}, {type:'output_audio_buffer.started'},
    {type:'input_audio_buffer.speech_started'}, {type:'output_audio_buffer.cleared'},
    done('cancelled',call('cancelled')), {type:'response.created'},
    {type:'response.function_call_arguments.done', call_id:'partial'},
    done('completed',call('a'),call('a'),call('b')),
    {type:'response.created'}, done('completed',call('b')),
    done('failed',call('failed')), done('incomplete',call('incomplete'))
  ]
  const server = createServer((req,res) => {
    if (req.url !== '/events') return res.writeHead(404).end()
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(events))
  })
  server.listen(0,'localhost')
  try {
    await once(server,'listening')
    const response = await fetch('http://localhost:' + server.address().port + '/events', { signal:AbortSignal.timeout(3000) })
    const sent = [], executed = []
    const flow = turns(event => sent.push(event), item => { executed.push(item.call_id); return {ok:true} })
    for (const message of await response.json()) await flow.event(message)
    assert.deepEqual(executed,['a','b'])
    assert.deepEqual(sent.map(e => e.type),['conversation.item.create','conversation.item.create','response.create'])
    assert.deepEqual(sent.slice(0,2).map(e => e.item.call_id),['a','b'])
    assert.equal(flow.active,false)
  } finally { server.close() }
}

export async function run(args) {
  if (!args.length) { await regression(); return 'Offline turn checks passed.' }
  if (args[0] === '--dry-run' && [1,5].includes(args.length)) {
    const [input,output,inputRate,outputRate] = args.slice(1).map(Number)
    return 'Illustrative audio only, USD ' + estimate({input,output,inputRate,outputRate}).toFixed(4)
  }
  if (args.length !== 3 || args[0] !== '--live' || args[1] !== '--key-file' ||
      !args[2] || /(^|[\\/])\.env/i.test(args[2])) throw Error()
  const key = (await readFile(args[2],'utf8')).trim()
  if (!/^\S{12,512}$/.test(key)) throw Error()
  const relay = createRelay({ key, authenticate: () => 'probe', claimStart: () => true })
  const result = await relay(new Request('https://example.invalid/api/client_secrets',
    { method:'POST', headers:{'content-type':'application/json'}, body:'{}' }))
  if (!result.ok) throw Error()
  await result.body.cancel()
  return 'Live credential exchange succeeded. No audio sent.'
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  run(process.argv.slice(2)).then(console.log).catch(() => {
    console.error('Check failed. Use no flags, --dry-run [input output inputRate outputRate], or --live --key-file FILE.')
    process.exitCode = 1
  })
}
