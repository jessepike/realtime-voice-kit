// Runs the synthetic audio calibration on the current code and checks the recorded baseline and candidate.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { report, runPath, settings, controlCases, codeOf, harness, here } from './audio/run.mjs'
import { audit } from './audio/audit.mjs'
import { spread, budgets } from './audio/score.mjs'

const recorded = name => JSON.parse(readFileSync(new URL('./audio/results/' + name + '.json', import.meta.url)))
const both = (path, provider) => [44100, 48000].map(rate => [path, provider, rate])
const worklets = [...both('worklet', 'openai'), ...both('worklet', 'gemini')]
const controls = ['control-open', 'control-closed'].flatMap(path => ['openai', 'gemini'].map(p => [path, p, 48000]))

test('current code passes every budget and both broken gates fail', async () => {
  const result = await report({ paths: [['openai', 'worklet'], ['gemini', 'worklet']] })
  assert.deepEqual(audit(result, settings, [...worklets, ...controls], controlCases), [])
  for (const run of result.runs) {
    assert.equal(run.pass, run.path === 'worklet', [run.path, run.provider, run.rate, ...run.failed].join(' · '))
  }
})

test('the timer path lets no earlier samples out after a quick unmute or a new route', async () => {
  for (const rate of [44100, 48000]) {
    const run = await runPath({ provider: 'openai', rate, capture: 'timer', only: ['rapid-unmute', 'route-change'] })
    for (const name of ['rapid-unmute', 'route-change']) assert.ok(run.cases[name].leak.peak <= budgets.leak, name + ' ' + rate)
  }
})

test('recorded results match this code, these fixtures and this harness', () => {
  const candidate = recorded('candidate'), baseline = recorded('baseline')
  assert.deepEqual(audit(candidate, settings, [...worklets, ...both('timer', 'openai'), ...controls], controlCases), [])
  assert.deepEqual(audit(baseline, settings, [...both('default', 'openai'), ...both('default', 'gemini')], controlCases), [])
  assert.equal(candidate.code, codeOf(here), 'audio code changed: run calibration/audio/run.mjs --write')
  for (const result of [candidate, baseline]) assert.equal(result.harness, harness(), 'harness changed: record both files again')
  assert.ok(candidate.runs.filter(r => r.path === 'worklet').every(r => r.pass))
  assert.ok(baseline.runs.every(r => !r.pass))
})

test('the audit rejects skipped cases, missing runs, missing receipts and edited verdicts', () => {
  const check = change => {
    const copy = recorded('candidate')
    change(copy)
    return audit(copy, settings, worklets, controlCases).length
  }
  assert.equal(check(() => {}), 0)
  assert.ok(check(r => delete r.runs[0].cases.overlap))
  assert.ok(check(r => r.runs.shift()))
  assert.ok(check(r => delete r.runs[0].cases.stop.release))
  assert.ok(check(r => { r.runs.find(x => !x.pass).pass = true }))
  assert.ok(check(r => { r.version = 2 }))
})

test('percentiles use the nearest rank', () => {
  assert.deepEqual(spread([4, 1, 3, 2]), { n: 4, p50: 2, p95: 4, max: 4 })
  assert.deepEqual(spread([]), { n: 0 })
})
