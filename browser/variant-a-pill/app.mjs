import { gemini } from './gemini.mjs'
import { openai } from './voice.mjs'
import { createVoiceSession } from './session.mjs'
import { createWalk } from '../../showcase/walk.mjs'
import { draft, captions, holds } from './logic.mjs'

const el = id => document.getElementById(id)
const dialog = document.querySelector('dialog')
const pill = el('controls')
for (const name of ['start', 'stop', 'mute', 'cc']) pill.action(name).id = name === 'cc' ? 'captions' : name
const status = pill.querySelector('.mode')
status.id = 'state'
status.setAttribute('role', 'status')
el('start').title = 'Start voice'
let voice, sealed = false, relay = false, providers = {}, reviewing = false
// The last live session stays here after it ends, so an unfinished release cannot be forgotten.
let last, accepted = false
const held = () => holds(last?.state, accepted)
const names = { openai: ['OpenAI', 'OPENAI_API_KEY'], gemini: ['Gemini', 'GEMINI_API_KEY'] }
const canLive = () => relay && providers[el('provider').value] === true
function availability() {
  const [name, variable] = names[el('provider').value]
  const hold = held()
  el('start').disabled = sealed || dialog.open || Boolean(voice) || hold.start || !canLive()
  el('local').hidden = el('retry').hidden = !hold.local
  el('remote').hidden = el('allow').hidden = hold.local || !hold.remote || sealed
  el('simulation').textContent = hold.local ? 'Simulation · Microphone release not confirmed' : 'Simulation · Mic off'
  el('nokey').hidden = sealed || !relay || canLive()
  el('nokey').textContent = 'No ' + name + ' key on local relay · Use offline preview or restart with ' + variable
}
let revision = 0
const caption = captions(el('log'), () => document.createElement('p'))

function count() {
  revision++
  const boxes = el('items').querySelectorAll('input')
  el('count').textContent = [...boxes].filter(box => box.checked).length + ' of ' + boxes.length + ' done'
}
function add(text) {
  if (sealed || dialog.open || !text || el('items').children.length >= 30) return false
  const li = document.createElement('li')
  const label = document.createElement('label')
  const box = document.createElement('input')
  box.type = 'checkbox'
  box.onchange = count
  label.append(box, document.createTextNode(text))
  const remove = document.createElement('button')
  remove.textContent = 'Remove'
  remove.setAttribute('aria-label', 'Remove ' + text)
  remove.onclick = () => {
    if (sealed || dialog.open) return
    const next = li.nextElementSibling || li.previousElementSibling
    li.remove()
    count()
    ;(next?.querySelector('button') || el('text')).focus()
  }
  el('notice').textContent = ''
  li.append(label, remove)
  el('items').append(li)
  count()
  return true
}
add('Choose a meeting point')
add('Check the trail map')
el('entry').onsubmit = event => {
  event.preventDefault()
  if (add(el('text').value.trim())) el('text').value = ''
  else el('notice').textContent = 'Enter a short item. Each list holds up to 30.'
}

el('retry').onclick = () => {
  last?.stop()
  availability()
  if (!held().local) el('review').focus()
}
el('allow').onclick = () => {
  accepted = true
  availability()
  el(el('start').disabled ? 'preview' : 'start').focus()
}
// The host keeps the caption history and one live session across changes to the view.
const adapter = () => el('provider').value === 'gemini' ? gemini : openai
const listeners = new Set()
const idle = { active: false, muted: false, mode: 'Ready', cc: false, words: '' }
let state = idle
function publish(change) {
  state = { ...state, ...change }
  el('sheet').hidden = !state.cc
  el('brief').disabled = state.mode === 'Connecting'
  for (const listener of listeners) listener(state)
}
const live = {
  labels: { consent: 'Starting voice sends audio to the selected provider. Usage may incur charges.' },
  get capabilities() { return adapter().capabilities },
  get state() { return state },
  subscribe(listener) {
    listeners.add(listener)
    listener(state)
    return () => listeners.delete(listener)
  },
  start: () => begin(false),
  stop: () => voice?.stop(),
  setMuted: value => voice?.setMuted(value),
  toggleCaptions: () => publish({ cc: !state.cc })
}
pill.controller = live
availability()

function transcript(who, words, partial) {
  caption(who, words, partial)
  el('sheet').scrollTop = el('sheet').scrollHeight
}
const walk = createWalk({ add, revision: () => revision, shortReplies: () => el('brief').checked })
walk.subscribe(snapshot => {
  if (voice !== walk) return
  if (!snapshot.active) return ended(snapshot.reason)
  el('sheet').hidden = !snapshot.cc
  el('brief').disabled = snapshot.mode === 'Connecting'
  if (snapshot.interrupted) el('log').replaceChildren()
  if (snapshot.words && !el('log').children.length) transcript('Assistant', snapshot.words)
})

el('brief').onchange = () => voice?.setShortReplies?.(el('brief').checked)
window.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !dialog.open) voice?.stop()
})
el('provider').onchange = availability
el('preview').onclick = () => begin(true)
function begin(preview) {
  if (sealed || dialog.open || voice || (!preview && (!canLive() || held().start))) return
  el('notice').textContent = ''
  el('simulation').hidden = !preview
  el('preview').disabled = true
  el('preview').textContent = preview ? (held().local ? 'Simulation running' : 'Simulation running · Mic off') : 'Preview simulated voice offline'
  el('provider').disabled = true
  el('brief').parentElement.hidden = !(preview ? walk : live).capabilities.shortReplies
  if (preview) {
    pill.controller = walk
    voice = walk
    walk.start()
    walk.toggleCaptions()
  } else {
    accepted = false
    voice = last = createVoiceSession({
      adapter: adapter(),
      audio: document.querySelector('audio'),
      // Add #timer-gate to the address to compare the previous OpenAI microphone path.
      capture: adapter() === openai && location.hash === '#timer-gate' ? 'timer' : undefined,
      status: mode => publish({ mode, muted: mode === 'Muted' }),
      transcript, ended,
      revision: () => revision,
      onEvent: event => { if (event.kind === 'localRelease') availability() },
      execute(call, signal, commit) {
        const text = draft(call)
        return text && commit(() => add(text)) ? { added: true } : { error: 'Draft unchanged' }
      }
    })
    publish({ active: true, mode: 'Connecting' })
    voice.start()
  }
  if (voice) {
    document.querySelector('section')?.scrollIntoView({ block: 'start' })
    pill.focusStop()
  }
}
function ended(reason) {
  const preview = voice === walk
  voice = null
  el('provider').disabled = !relay
  caption()
  el('log').replaceChildren()
  el('brief').checked = false
  if (preview) pill.controller = live
  publish(idle)
  el('notice').textContent = reason
  el('preview').disabled = false
  el('preview').textContent = 'Preview simulated voice offline'
  availability()
  if (!reviewing) el(held().local ? 'retry' : preview || el('start').disabled ? 'preview' : 'start').focus()
}
el('review').onclick = () => {
  if (sealed || dialog.open) return
  reviewing = true
  voice?.review()
  reviewing = false
  // Finish anything an earlier Stop could not release. Review waits until that succeeds.
  last?.stop()
  availability()
  if (held().review) return el('retry').focus()
  el('notice').textContent = ''
  el('start').disabled = true
  dialog.returnValue = ''
  el('snapshot').replaceChildren()
  for (const item of el('items').children) {
    const row = document.createElement('li')
    row.textContent = (item.querySelector('input').checked ? 'Done · ' : 'Open · ') + item.querySelector('label').textContent
    el('snapshot').append(row)
  }
  dialog.showModal()
}
dialog.onclose = () => {
  sealed = dialog.returnValue === 'seal'
  availability()
  if (!sealed) return el('review').focus()
  el('notice').textContent = ''
  document.querySelectorAll('main input, main button').forEach(control => { control.disabled = true })
  document.querySelector('section h2').textContent = 'Sealed'
  pill.hidden = true
  el('receipt').textContent = 'Sealed in this tab'
  el('receipt').focus()
}

// On GitHub Pages, point at the repository that published this copy.
if (location.hostname.endsWith('.github.io')) {
  el('setup').href = 'https://github.com/' + location.hostname.split('.')[0] + '/' + location.pathname.split('/')[1] + '#five-minute-start'
}

// Live controls stay off until a relay answers, so static hosting never asks for the microphone.
async function probe() {
  // GitHub Pages can never run the relay, so skip a request that is sure to fail there.
  if (location.hostname.endsWith('.github.io')) return null
  try {
    const result = await fetch('/api/health', { cache: 'no-store', signal: AbortSignal.timeout(3000) })
    const health = result.ok ? await result.json() : null
    return health?.ok === true ? health : null
  } catch { return null }
}
probe().then(health => {
  relay = Boolean(health)
  providers = health?.providers || {}
  el('provider').disabled = !relay || Boolean(voice)
  el('static').hidden = relay
  document.body.classList.toggle('static', !relay)
  availability()
})
