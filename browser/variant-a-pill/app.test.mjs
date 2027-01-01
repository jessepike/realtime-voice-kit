// Runs the demo page script against a small stand-in for the DOM and simulated devices.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { platform, tick } from '../../calibration/platform.mjs'

class Element {
  children = []; dataset = {}; classList = { toggle() {} }; hidden = false; disabled = false; textContent = ''; value = ''; focused = 0
  setAttribute() {}
  focus() { this.focused++ }
  append(...nodes) { for (const n of nodes) { this.children.push(n); if (n instanceof Element) n.parentElement = this } }
  replaceChildren() { this.children = [] }
  querySelectorAll(tag) { return this.children.flatMap(c => c instanceof Element ? [...(c.tag === tag ? [c] : []), ...c.querySelectorAll(tag)] : []) }
  querySelector(tag) { return this.querySelectorAll(tag)[0] ?? null }
}

test('failed release survives repeated Review and Stop, and live starts wait for a decision', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const world = platform(t, { now: 0 })
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
  const ids = new Map()
  for (const [tag, id] of html.matchAll(/<[^>]*\sid="([^"]+)"[^>]*>/g)) {
    const node = new Element()
    node.hidden = /\shidden[\s>]/.test(tag)
    node.parentElement = new Element()
    ids.set(id, node)
  }
  const el = id => ids.get(id) ?? assert.fail('No element ' + id)
  // The browser checks exercise the real custom element. Here, drive its controller directly.
  for (const id of ['start', 'mute', 'captions', 'stop', 'state']) ids.set(id, new Element())
  const pill = el('controls')
  pill.action = name => el(name === 'cc' ? 'captions' : name)
  pill.querySelector = () => el('state')
  pill.focusStop = () => el('stop').focus()
  let detach
  Object.defineProperty(pill, 'controller', {
    set(controller) {
      detach?.()
      el('start').onclick = () => controller.start()
      el('stop').onclick = () => controller.stop()
      el('mute').onclick = () => controller.setMuted(!controller.state.muted)
      el('captions').onclick = () => controller.toggleCaptions()
      detach = controller.subscribe(state => {
        el('start').disabled = state.active
        el('state').textContent = state.muted ? 'Muted' : state.mode
      })
    }
  })
  el('provider').value = 'openai'
  const dialog = Object.assign(new Element(), { open: false, showModal() { this.open = true } })
  const single = { dialog, 'section h2': new Element(), audio: { pause() {}, play: async () => {} } }
  Object.assign(world.document, { getElementById: el, body: new Element(),
    createElement: tag => Object.assign(new Element(), { tag }), createTextNode: textContent => ({ textContent }),
    querySelector: name => single[name] ?? null, querySelectorAll: () => [] })
  const relay = globalThis.fetch
  globalThis.fetch = async url => url === '/api/health' ? Response.json({ ok: true, providers: { openai: true } }) : relay(url)
  Object.defineProperty(globalThis, 'location', { value: { hostname: 'localhost', pathname: '/' }, configurable: true })
  t.after(() => delete globalThis.location)
  await import('./app.mjs')
  await tick()
  const live = async () => {
    world.permission.resolve()
    el('start').onclick()
    await tick()
    world.channel.onopen()
  }
  const cancel = () => { dialog.open = false; dialog.returnValue = 'cancel'; dialog.onclose() }

  assert.equal(el('start').disabled, false)
  await live()
  el('captions').onclick()
  assert.equal(el('sheet').hidden, false)
  el('mute').onclick()
  assert.equal(el('state').textContent, 'Muted')
  el('mute').onclick()
  assert.equal(el('state').textContent, 'Listening')
  world.stuck = true
  el('stop').onclick()
  for (let i = 0; i < 3; i++) {
    el('review').onclick()
    assert.equal(dialog.open, false)
    assert.deepEqual([el('start').disabled, el('local').hidden, el('retry').hidden, el('remote').hidden], [true, false, false, true])
  }
  // Typing and the offline preview still work, without claiming the microphone is off.
  const before = el('items').children.length
  el('text').value = 'Typed item'
  el('entry').onsubmit({ preventDefault() {} })
  assert.equal(el('items').children.length, before + 1)
  el('preview').onclick()
  assert.equal(el('state').textContent, 'Connecting')
  assert.doesNotMatch(el('simulation').textContent, /Mic off/)
  for (const ms of [400, 850, 550]) t.mock.timers.tick(ms)
  assert.equal(el('state').textContent, 'Checking')
  el('mute').onclick()
  t.mock.timers.tick(500)
  await tick()
  assert.equal(el('items').children.length, before + 1)
  assert.equal(el('state').textContent, 'Muted')
  assert.match(el('log').children[0].textContent, /stayed the same/)
  el('stop').onclick()
  assert.equal(el('log').children.length, 0)
  assert.equal(el('sheet').hidden, true)
  assert.equal(el('local').hidden, false)

  world.stuck = false
  el('retry').onclick()
  assert.deepEqual([el('local').hidden, el('remote').hidden, el('allow').hidden, el('start').disabled], [true, false, false, true])
  el('review').onclick()
  assert.equal(dialog.open, true)
  const focusCount = el('review').focused
  cancel()
  assert.equal(el('review').focused, focusCount + 1)
  assert.equal(el('start').disabled, true)
  const connections = world.connections
  el('start').onclick()
  assert.equal(world.connections, connections)
  el('allow').onclick()
  assert.deepEqual([el('remote').hidden, el('start').disabled], [true, false])
  await live()
  assert.equal(world.connections, connections + 1)
  // A decision covers one session only.
  el('stop').onclick()
  assert.deepEqual([el('remote').hidden, el('start').disabled, world.openTracks], [false, true, 0])
  el('review').onclick()
  dialog.open = false
  dialog.returnValue = 'seal'
  dialog.onclose()
  assert.equal(el('receipt').focused, 1)
  assert.equal(pill.hidden, true)
})
