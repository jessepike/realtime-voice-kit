// Second check on a results file. It trusts no recorded verdict: each one is worked out again from the recorded measures.
import { readFileSync } from 'node:fs'
import { failures } from './score.mjs'

const schema = JSON.parse(readFileSync(new URL('./results.schema.json', import.meta.url)))
const typeOf = value => Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value

// The few JSON Schema keywords the results schema uses.
function mismatch(rule, value, at = 'results') {
  if ('const' in rule && value !== rule.const) return at + ' should be ' + rule.const
  if (rule.enum && !rule.enum.includes(value)) return at + ' is not allowed'
  if (rule.type && typeOf(value) !== rule.type) return at + ' should be ' + rule.type
  for (const name of rule.required ?? []) if (!(name in value)) return at + ' lacks ' + name
  for (const [name, item] of Object.entries(rule.properties ? value : {})) {
    const next = rule.properties[name]
    const wrong = next ? mismatch(next, item, at + '.' + name) : rule.additionalProperties === false && at + ' has unknown ' + name
    if (wrong) return wrong
  }
  for (const [i, item] of (rule.items ? value : []).entries()) {
    const wrong = mismatch(rule.items, item, at + '[' + i + ']')
    if (wrong) return wrong
  }
}

// expected lists the runs that must be present: [path, provider, rate].
export function audit(result, settings, expected, controlCases) {
  const wrong = mismatch(schema, result)
  if (wrong) return [wrong]
  const problems = []
  for (const [path, provider, rate] of expected) {
    if (!result.runs.some(r => r.path === path && r.provider === provider && r.rate === rate)) {
      problems.push(['missing run', path, provider, rate].join(' '))
    }
  }
  for (const run of result.runs) {
    const name = [run.path, run.provider, run.rate].join(' ')
    const failed = failures(run.cases, settings, run.provider, run.path.startsWith('control') ? controlCases : undefined)
    if (run.pass !== !failed.length || failed.join() !== run.failed.join()) problems.push(name + ' verdict does not match its measures')
    if (failed.some(f => f.endsWith('not run'))) problems.push(name + ' skipped a case')
    if (run.path === 'control-open' && !failed.includes('speaker-high: speaker opened the gate')) problems.push(name + ' was not caught')
    if (run.path === 'control-closed' && !failed.includes('turns: speech missed')) problems.push(name + ' was not caught')
  }
  return problems
}
