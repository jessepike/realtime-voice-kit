import test from 'node:test'
import assert from 'node:assert/strict'
import { platform, tick } from '../calibration/platform.mjs'
import { createWalk } from './walk.mjs'

function start(t, shortReplies) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const world = platform(t, { now: 0 })
  const rows = []
  const walk = createWalk({
    shortReplies,
    revision: () => rows.length,
    add: text => { rows.push(text); return true }
  })
  t.after(() => {
    walk.stop()
    assert.equal(world.connections, 0)
    assert.equal(world.openTracks, 0)
  })
  walk.start()
  // The simulated steps schedule their successors relative to the current clock.
  async function advance(ms) {
    for (let elapsed = 0; elapsed < ms; elapsed += 50) t.mock.timers.tick(50)
    await tick()
  }
  return { rows, walk, advance }
}

test('switching subscribers during a reply preserves one committed row and one session', async t => {
  const { rows, walk, advance } = start(t)
  let state
  const detach = walk.subscribe(value => { state = value })
  await advance(2300)
  assert.equal(state.mode, 'Speaking')
  detach()
  const prior = state
  walk.subscribe(value => { state = value })
  assert.equal(state, prior)
  walk.start()
  walk.interrupt()
  await advance(9000)
  assert.deepEqual(rows, ['Water break'])
  assert.equal(state.mode, 'Listening')
  assert.equal(state.words, '')
  assert.equal(state.interrupted, true)
})

test('interrupt while muted announces once and preserves the short reply until interrupted', async t => {
  const { rows, walk, advance } = start(t, () => true)
  assert.equal(walk.capabilities.interruption, 'simulated')
  assert.equal(walk.capabilities.shortReplies, true)
  await advance(2300)
  walk.setMuted(true)
  assert.equal(walk.state.words, 'Added.')
  const changes = []
  walk.subscribe(({ mode, muted, interrupted }) => changes.push([mode, muted, interrupted]))
  walk.interrupt()
  walk.setMuted(false)
  walk.setMuted(true)
  assert.deepEqual(changes, [
    ['Speaking', true, false], ['Muted', true, true],
    ['Listening', false, false], ['Muted', true, false]
  ])
  assert.deepEqual(rows, ['Water break'])
})

for (const action of ['stop', 'review', 'mute', 'manual edit']) {
  test(action + ' during Checking revokes the pending simulated change', async t => {
    const { rows, walk, advance } = start(t)
    await advance(1800)
    assert.equal(walk.state.mode, 'Checking')
    if (action === 'stop') walk.stop()
    if (action === 'review') assert.equal(walk.review().localRelease, 'released')
    if (action === 'mute') { walk.setMuted(true); walk.setMuted(false) }
    if (action === 'manual edit') rows.push('Map')
    await advance(500)
    assert.deepEqual(rows, action === 'manual edit' ? ['Map'] : [])
    if (action === 'stop' || action === 'review') {
      assert.equal(walk.state.active, false)
      assert.equal(walk.state.words, '')
    } else {
      assert.equal(walk.state.words, 'The draft stayed the same.')
    }
  })
}
