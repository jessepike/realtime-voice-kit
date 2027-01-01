// node calibration/audio/run.mjs [--write] [--source CHECKOUT --label NAME]
// Without --source it measures this checkout. With it, the same fixtures run against another one, such as the baseline.
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { availableParallelism } from 'node:os'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { simulate } from './simulator.mjs'
import { measure, failures, budgets } from './score.mjs'

export const settings = JSON.parse(readFileSync(new URL('./fixtures.json', import.meta.url)))
export const here = new URL('../../', import.meta.url).href
const files = ['logic', 'lookahead', 'gate', 'pcm', 'session', 'voice', 'gemini'].map(n => 'browser/variant-a-pill/' + n + '.mjs')
const digest = urls => {
  const hash = createHash('sha256')
  for (const url of urls) if (existsSync(url)) hash.update(readFileSync(url))
  return hash.digest('hex').slice(0, 16)
}
// Ties a result to the exact audio code, and to the exact fixtures and harness.
export const codeOf = source => digest(files.map(f => new URL(f, source)))
export const harness = () => digest(['fixtures.json', 'signals.mjs', 'simulator.mjs', 'score.mjs'].map(f => new URL(f, import.meta.url)))

export async function runPath({ source = here, provider, rate, capture, control, only }) {
  const cases = {}
  for (const fixture of settings.cases) {
    if ((fixture.providers && !fixture.providers.includes(provider)) || (only && !only.includes(fixture.case))) continue
    cases[fixture.case] = measure(await simulate({ source, fixture, settings, provider, rate, capture, control }), fixture, settings)
  }
  const failed = failures(cases, settings, provider, only)
  return { path: control ? 'control-' + control : capture ?? 'default', provider, rate, pass: !failed.length, failed, cases }
}

// Each path replaces browser globals, so each gets its own worker.
const inWorker = job => new Promise((resolve, reject) => {
  const worker = new Worker(new URL(import.meta.url), { workerData: { job } })
  worker.once('message', resolve)
  worker.once('error', reject)
})
async function runAll(jobs) {
  const results = [], waiting = jobs.map((job, i) => async () => { results[i] = await inWorker(job) })
  const lane = async () => { while (waiting.length) await waiting.shift()() }
  await Promise.all(Array.from({ length: Math.min(4, availableParallelism()) }, lane))
  return results
}

export const controlCases = ['turns', 'speaker-high', 'overlap', 'silence']
export async function report({ source = here, label = 'candidate', paths, controls = true, rates = [44100, 48000] } = {}) {
  const jobs = []
  for (const rate of rates) for (const [provider, capture] of paths) jobs.push({ source, provider, rate, capture })
  if (controls) for (const control of ['open', 'closed']) for (const provider of ['openai', 'gemini']) {
    jobs.push({ source, provider, rate: 48000, control, only: controlCases })
  }
  const runs = await runAll(jobs)
  return { version: 1, kind: 'synthetic', label, code: codeOf(source), fixtures: settings.version, harness: harness(), budgets, runs,
    unknown: ['acoustic echo cancellation', 'real microphones, speakers and Bluetooth', 'browser scheduling and glitches',
      'provider turn detection, delay and interruption', 'intelligibility'] }
}

if (!isMainThread && workerData?.job) parentPort.postMessage(await runPath(workerData.job))
else if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const args = process.argv.slice(2), value = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined
  const other = value('--source')
  const result = await report(other
    ? { source: pathToFileURL(resolve(other) + '/').href, label: value('--label') ?? 'baseline', controls: false, paths: [['openai'], ['gemini']] }
    : { paths: [['openai', 'worklet'], ['openai', 'timer'], ['gemini', 'worklet']] })
  for (const run of result.runs) console.log([run.path, run.provider, run.rate, run.pass ? 'pass' : 'FAIL · ' + run.failed.join(', ')].join(' · '))
  if (args.includes('--write')) {
    writeFileSync(new URL('./results/' + (other ? 'baseline' : 'candidate') + '.json', import.meta.url), JSON.stringify(result, null, 1) + '\n')
  }
}
