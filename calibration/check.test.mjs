import test from 'node:test'
import assert from 'node:assert/strict'
import { run, estimate, regression } from './check.mjs'

test('loopback fixture covers cancellation, partial calls, duplicates and a two-tool batch', regression)
test('dry runs use supplied token counts and prices per million', async () => {
  assert.equal(await run(['--dry-run','10000','5000','20','30']),'Illustrative audio only, USD 0.3500')
  assert.throws(() => estimate({input:-1}))
})
test('live mode requires an explicit plain key file and rejects mixed modes', async () => {
  for (const args of [['--live'],['--live','--key-file','.env.local'],['--dry-run','--live'],['--key-file','file']])
    await assert.rejects(run(args))
})
