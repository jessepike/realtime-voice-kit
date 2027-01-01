import '../browser/components/views.mjs'
import { createWalk, timeline } from './walk.mjs'

const $ = id => document.getElementById(id)
const dialog = document.querySelector('dialog')
const stage = document.querySelector('.stage')
const views = [document.querySelector('voice-pill'), document.querySelector('voice-arrival')]
const layouts = [$('choose-a'), $('choose-b')]
let current = 0, version = 0, sealed = false, reviewing = false, invoker
const rows = new Map()
function announce(text) {
  if ($('status').textContent !== text) $('status').textContent = text
}
function changed() {
  version++
  $('count').textContent = rows.size + (rows.size === 1 ? ' item' : ' items')
  if (!sealed) $('notice').hidden = true
}
function add(text, done = false) {
  if (sealed || reviewing || !text || text.length > 140 || rows.size >= 30) return false
  const li = document.createElement('li')
  li.innerHTML = `<div class="row">
    <label><input type="checkbox"><span class="label"></span></label>
    <button data-edit title="Edit"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="m4 16-1 5 5-1L21 7l-4-4ZM14 6l4 4"/></svg></button>
    <button data-remove title="Remove"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M6 6l12 12M6 18 18 6"/></svg></button>
    </div>
    <form hidden>
      <input aria-label="Edit item" maxlength="140" required>
      <button type="submit">Save</button><button type="button">Cancel</button>
    </form>`
  const [edit, remove] = li.querySelectorAll('.row button')
  const [check, field] = li.querySelectorAll('input')
  const form = li.querySelector('form')
  const row = { text, done }
  const refresh = () => {
    li.querySelector('.label').textContent = row.text
    edit.setAttribute('aria-label', 'Edit ' + row.text)
    remove.setAttribute('aria-label', 'Remove ' + row.text)
    check.checked = row.done
  }
  function editing(value) {
    li.firstElementChild.hidden = value
    form.hidden = !value
    if (value) { field.value = row.text; field.focus(); field.select() }
    else edit.focus()
  }
  check.onchange = () => { row.done = check.checked; changed() }
  edit.onclick = () => editing(true)
  form.onsubmit = event => {
    event.preventDefault()
    if (sealed || reviewing || !field.value.trim()) return field.focus()
    row.text = field.value.trim()
    refresh()
    changed()
    editing(false)
    announce('Item updated.')
  }
  form.querySelector('[type=button]').onclick = () => editing(false)
  form.onkeydown = event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); editing(false) }
  }
  remove.onclick = () => {
    if (sealed || reviewing) return
    const next = li.nextElementSibling || li.previousElementSibling
    rows.delete(li)
    li.remove()
    changed()
    const target = next?.querySelector('form:not([hidden]) input') || next?.querySelector('input') || $('text')
    target.focus()
    announce('Removed ' + row.text)
  }
  refresh()
  rows.set(li, row)
  $('items').append(li)
  changed()
  return true
}

add('Choose a meeting point', true)
add('Check the trail map')
$('entry').onsubmit = event => {
  event.preventDefault()
  const text = $('text').value.trim()
  if (add(text)) {
    $('text').value = ''
    announce('Added ' + text)
  } else {
    $('notice').hidden = false
    $('notice').textContent = 'Enter a short item. The list holds up to 30.'
    announce($('notice').textContent)
  }
  $('text').focus()
}

const walk = createWalk({
  revision: () => version,
  add: text => ![...rows.values()].some(row => row.text === text) && add(text)
})
for (const view of views) {
  view.controller = walk
  view.startButton.addEventListener('click', () => { invoker = view.startButton }, true)
}
$('try').onclick = () => {
  invoker = $('try')
  walk.start()
}
let running = false
function showControls() {
  // Leave room for the added row and the reply, including on short phone screens.
  $('browser').scrollIntoView({ block: 'start' })
  views[current].focusStop()
}
walk.subscribe(({ active, mode, muted, words, interrupted, reason }) => {
  $('try').disabled = active || sealed
  if (active) {
    if (!running) showControls()
    const status = muted ? 'Muted.' : mode === 'Speaking' ? words + ' Speaking.' : mode
    announce('Simulation. ' + (interrupted ? 'Reply interrupted. ' : '') + status)
  } else if (running) {
    announce(reason || 'Simulation stopped.')
    if (!reviewing) (invoker === $('try') ? invoker : views[current].startButton).focus()
  }
  running = active
})

layouts.forEach((button, index) => {
  button.onclick = () => {
    current = index
    stage.dataset.view = index ? 'b' : 'a'
    layouts.forEach((choice, i) => {
      choice.setAttribute('aria-pressed', i === index)
      views[i].hidden = i !== index || sealed
    })
    $('fit').textContent = index
      ? 'Lead with a question. The same draft stays within reach as you talk.'
      : 'Keep a checklist in view while you talk. Switch layouts anytime to see the same draft.'
    if (running) showControls()
    updateCopy()
  }
})
window.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !dialog.open && running) walk.stop()
})

$('review').onclick = () => {
  if (sealed) return
  reviewing = true
  if (walk.review().localRelease !== 'released') {
    reviewing = false
    return announce('Voice could not stop. Try again before reviewing.')
  }
  const editing = $('items').querySelector('form:not([hidden]) input')
  if (editing || $('text').value.trim()) {
    reviewing = false
    $('notice').hidden = false
    $('notice').textContent = editing ? 'Save or cancel your edit before reviewing.' : 'Add or clear the typed item before reviewing.'
    announce($('notice').textContent)
    return (editing || $('text')).focus()
  }
  $('snapshot').replaceChildren()
  for (const row of rows.values()) {
    const item = document.createElement('li')
    item.textContent = (row.done ? 'Done · ' : 'Open · ') + row.text
    $('snapshot').append(item)
  }
  if (!rows.size) $('snapshot').textContent = 'Empty list'
  dialog.returnValue = ''
  dialog.showModal()
}
dialog.onclose = () => {
  reviewing = false
  if (dialog.returnValue !== 'seal') return $('review').focus()
  sealed = true
  $('try').disabled = $('review').disabled = true
  for (const view of views) view.hidden = true
  for (const field of $('items').querySelectorAll('input,button')) field.disabled = true
  $('entry').hidden = true
  $('notice').textContent = 'Sealed in this tab. Reload to start a new draft.'
  $('notice').hidden = false
  $('notice').focus()
}
$('parts').onclick = () => {
  const show = stage.classList.toggle('show-parts')
  $('parts').setAttribute('aria-pressed', show)
  $('parts').querySelector('span').textContent = show ? 'Hide parts' : 'Show parts'
}
$('how').onclick = () => {
  $('integration').open = true
  $('integration').querySelector('summary').focus()
  $('integration').scrollIntoView({ block: 'start' })
}
for (const [ms, name, action] of timeline) {
  const li = document.createElement('li')
  const label = document.createElement('b')
  label.textContent = ms / 1000 + ' s · ' + name
  li.append(label, document.createTextNode(action))
  $('timeline').append(li)
}

// A relative static copy has no check endpoint. Only the local demo can opt in.
if (location.hostname === 'localhost' && ['/', '/index.html'].includes(location.pathname)) {
  fetch('/api/health', { cache: 'no-store' }).then(r => r.ok ? r.json() : null).then(health => {
    if (health?.micCheck !== true) return
    $('mic-check').href = '/mic-check'
    $('mic-check').hidden = false
  }).catch(() => {})
}

// A single ribbon, drawn as contours of the same voice signal.
for (let i = 0; i <= 32; i++) {
  const t = i / 32
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  path.setAttribute('d', `M0 103C77 ${105 - 38*t} 91 ${195 - 153*t} 147 101S218 ${-34 + 282*t} 263 103S332 ${230 - 245*t} 370 99S422 ${80 + 52*t} 460 101`)
  path.setAttribute('opacity', .38 + Math.abs(t - .5))
  $('contours').append(path)
}
const buttons = [...document.querySelectorAll('.switch button')]
let provider
function select(i) {
  provider = i ? 'Gemini Live' : 'OpenAI Realtime'
  buttons.forEach((button,j) => button.setAttribute('aria-pressed',i === j))
  $('trade').textContent = i
    ? 'Gemini Live uses gemini-live-1 on v1beta with a constrained WebSocket, a single-use token and PCM audio. Assistant captions only.'
    : 'OpenAI Realtime uses gpt-realtime-2.1 over WebRTC. The smaller option is gpt-realtime-2.1-mini. Assistant captions only. Input transcription is off.'
  $('pricing').href = i ? 'https://ai.google.dev/gemini-api/docs/pricing' : 'https://openai.com/api/pricing/'
}
buttons.forEach((button,i) => button.onclick = () => select(i))
select(0)

const wave = '<div class="wave" aria-hidden="true">▂ ▅ ▇ ▃ ▆ ▂</div>'
const task = '<div class="sheet-card"><b>Plan the next walk</b><span>✓ Choose a meeting point</span><span>○ Check the trail map</span></div>'
const dock = route => '<div class="dock"><button class="mute">Mute</button><button class="route">' + route + '</button><button class="end">End</button></div>'
const phones = [
  ['Expo / React Native', 'iOS A', 'to build', 'A full in-app voice sheet rises over the checklist. A development build and a token or SDP relay are needed.',
    task + '<div class="voice-sheet">' + wave + '<strong class="live">Listening</strong><span class="chip">SDP / token relay</span>' + dock('Speaker') + '</div>'],
  ['Native SwiftUI', 'iOS B', 'to build', 'The checklist stays in view under a small floating pill. The native audio session handles AirPods and interruptions.',
    '<span class="chip">AirPods</span>' + task.replace('</div>', '<span>○ Pack water</span></div>') +
    '<div class="float"><strong class="live">Listening</strong>' + dock('AirPods') + '<small>Pauses for calls and Siri</small></div>'],
  ['Offline On-Device Speech', 'Apple Speech', 'offline option', 'Dictation stays on the device, with no API spend. You check the words before they change anything, or type instead.',
    '<span class="chip">✈ Airplane mode</span><div class="sheet-card"><b>Add to the walk</b><span>“Add a water break”</span></div>' +
    '<div class="confirm"><b>Heard / Check this</b><span>Water break · low confidence</span><button class="accept">Add to draft</button></div>' +
    '<button class="type">Type instead</button>']
]
phones.forEach(([title, name, stage, copy, screen]) => {
  const card = document.createElement('article')
  card.innerHTML = '<h3>' + title + '</h3><small>' + name + ' &nbsp; / &nbsp; Design preview' + '</small>' +
    '<div class="phone"><div class="island"></div>' + screen + '</div><p>' + copy + '</p>'
  const q = selector => card.querySelector(selector)
  if (q('.mute')) {
    q('.mute').onclick = () => {
      const on = q('.mute').textContent === 'Mute'
      q('.mute').textContent = on ? 'Unmute' : 'Mute'
      q('.live').textContent = on ? 'Muted' : 'Listening'
    }
    const other = q('.route').textContent
    q('.route').onclick = () => { q('.route').textContent = q('.route').textContent === other ? (other === 'Speaker' ? 'Earpiece' : 'Speaker') : other }
    q('.end').onclick = () => {
      const off = q('.end').textContent === 'End'
      q('.end').textContent = off ? 'Start' : 'End'
      q('.mute').disabled = q('.route').disabled = off
      q('.mute').textContent = 'Mute'
      q('.live').textContent = off ? 'Ended' : 'Listening'
    }
  } else {
    q('.accept').onclick = () => { q('.accept').textContent = 'Added to draft'; q('.accept').disabled = true }
    q('.type').onclick = () => {
      const input = document.createElement('input')
      input.setAttribute('aria-label', 'New item')
      input.value = 'Water break'
      q('.type').replaceWith(input)
      input.focus()
    }
  }
  document.querySelector('.phones').append(card)
})

// Card order matches the page: Browser A, Browser B, iOS A, iOS B, Apple Speech.
// On GitHub Pages, derive the publishing repository from the address.
const repo = location.hostname.endsWith('.github.io')
  ? 'https://github.com/' + location.hostname.split('.')[0] + '/' + location.pathname.split('/')[1]
  : 'the realtime-voice-kit repository'
const specs = 'Read AGENT-SPEC.md, spec/protocol-and-relay.md, spec/audio-physics-and-turns.md and spec/tools-cost-and-trust.md.'
const builds = [
  ['Floating Ambient Pill', 'Attach voice-pill from browser/components/views.mjs and its stylesheet to one host controller as in showcase/showcase.mjs.'],
  ['Voice-First Arrival Canvas', 'Attach voice-arrival from browser/components/views.mjs and its stylesheet to one host controller as in showcase/showcase.mjs.'],
  ['Expo / React Native voice sheet', 'No reference code ships. This is an architecture and UX spec to build as a development build with a full in-app voice sheet.'],
  ['Native SwiftUI voice pill', 'No reference code ships. This is an architecture and UX spec to build with a floating pill, AirPods routing and interruption handling.'],
  ['Offline On-Device Speech', 'No reference code ships. Build it with Apple Speech.']
]
const transports = {
  'OpenAI Realtime': [
    'Use OpenAI Realtime, model gpt-realtime-2.1 (gpt-realtime-2.1-mini costs less), input transcription off (assistant captions only), over WebRTC with the relay doing the SDP exchange.',
    'Use OpenAI Realtime, model gpt-realtime-2.1 (gpt-realtime-2.1-mini costs less), input transcription off (assistant captions only), over a native WebRTC module with the relay doing the SDP exchange.'
  ],
  'Gemini Live': [
    'Use Gemini Live, model gemini-live-1 on v1beta, over the constrained WebSocket with 16 kHz PCM, assistant captions only and a single-use token from the relay.',
    'Use Gemini Live, model gemini-live-1 on v1beta, over the constrained WebSocket with native 16 kHz PCM capture and 24 kHz playback, assistant captions only and a single-use token from the relay.'
  ]
}
function starter(i) {
  const [title, status] = builds[i]
  const transport = i === 4
    ? 'Require on-device recognition on a supported device and locale, show what was heard for confirmation, and offer typing otherwise. Use no cloud speech service or fallback.'
    : transports[provider][i < 2 ? 0 : 1]
  return 'Implement "' + title + '" from ' + repo + ' in my app. ' + specs + ' ' + status + ' ' + transport +
    ' Keep approval manual, stop capture before review and test offline. Report device and live checks separately.'
}
function updateCopy() {
  $('browser-copy').textContent = 'Copy ' + (current ? 'arrival' : 'pill') + ' starter prompt'
}
updateCopy()
function bindCopy(button, index) {
  const label = button.textContent
  let timer
  button.onclick = async () => {
    const text = starter(index ?? current)
    try {
      await navigator.clipboard.writeText(text)
      button.textContent = 'Copied'
      clearTimeout(timer)
      timer = setTimeout(() => {
        if (index == null) updateCopy()
        else button.textContent = label
      }, 1800)
    } catch { window.prompt('Copy this starter prompt', text) }
  }
}
bindCopy($('browser-copy'))
document.querySelectorAll('.phones article').forEach((card, i) => {
  const copy = document.createElement('button')
  copy.className = 'copy'
  copy.textContent = 'Copy starter prompt'
  bindCopy(copy, i + 2)
  card.append(copy)
})
