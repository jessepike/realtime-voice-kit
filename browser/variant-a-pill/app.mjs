import { connectGemini } from './gemini.mjs'
import { connect } from './voice.mjs'
import { draft, captions } from './logic.mjs'

const el = id => document.getElementById(id)
const dialog = document.querySelector('dialog')
const aside = document.querySelector('aside')
let voice, sealed = false, relay = false, providers = {}, reviewing = false
const names = { openai: ['OpenAI', 'OPENAI_API_KEY'], gemini: ['Gemini', 'GEMINI_API_KEY'] }
const canLive = () => relay && providers[el('provider').value] === true
function availability() {
  const [name, variable] = names[el('provider').value]
  el('start').disabled = sealed || !canLive()
  el('nokey').hidden = sealed || !relay || canLive()
  el('nokey').textContent = 'No ' + name + ' key on local relay · Use offline preview or restart with ' + variable
}
const caption = captions(el('log'), () => document.createElement('p'))

function count() {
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

function sheet(open) {
  el('sheet').hidden = !open
  el('captions').setAttribute('aria-expanded', String(open))
}
el('captions').onclick = () => sheet(el('sheet').hidden)
el('mute').onclick = () => voice?.mute()
el('brief').onchange = () => voice?.brief(el('brief').checked)
el('stop').onclick = () => voice?.stop()
window.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !dialog.open) voice?.stop()
})
function simulate({ status, transcript, execute, ended }) {
  let muted = false, short = false, mode = 'Connecting'
  const show = value => { mode = value; status(muted ? 'Muted' : value) }
  show(mode)
  const timers = [
    setTimeout(() => show('Listening'), 550),
    setTimeout(() => {
      transcript('You', 'Add a water break.')
      show('Thinking')
    }, 1500),
    setTimeout(() => show('Checking'), 2300),
    setTimeout(() => {
      const result = execute({ name: 'add_item', arguments: '{"text":"Water break"}' })
      transcript('Assistant', result.added ? (short ? 'Added.' : 'Added a water break to the draft.') : 'List full.')
      show('Speaking')
    }, 3100),
    setTimeout(() => show('Listening'), 4600)
  ]
  return {
    brief(value) { short = value },
    mute() { muted = !muted; show(mode) },
    stop() { timers.forEach(clearTimeout); ended('') }
  }
}
el('provider').onchange = availability
el('start').onclick = () => begin(false)
el('preview').onclick = () => begin(true)
function begin(preview) {
  if (sealed || dialog.open || voice || (!preview && !canLive())) return
  el('notice').textContent = ''
  el('start').hidden = true
  el('simulation').hidden = !preview
  el('preview').disabled = true
  el('preview').textContent = preview ? 'Simulation running · Mic off' : 'Preview simulated voice offline'
  aside.hidden = false
  sheet(preview)
  el('stop').focus()
  const google = !preview && el('provider').value === 'gemini'
  el('provider').disabled = true
  el('brief').parentElement.hidden = google
  const open = preview ? simulate : google ? connectGemini : connect
  voice = open({
    audio: document.querySelector('audio'),
    status(value) {
      el('state').textContent = value
      el('state').dataset.mode = value
      el('mute').disabled = el('brief').disabled = value === 'Connecting'
      el('mute').textContent = value === 'Muted' ? 'Unmute' : 'Mute'
    },
    transcript(who, words, partial) {
      caption(who, words, partial)
      el('sheet').scrollTop = el('sheet').scrollHeight
    },
    execute(call, signal) {
      return !signal?.aborted && add(draft(call)) ? { added: true } : { error: 'Draft unchanged' }
    },
    ended(reason) {
      voice = null
      el('provider').disabled = !relay
      caption()
      sheet(false)
      el('log').replaceChildren()
      el('brief').checked = false
      aside.hidden = true
      el('start').hidden = false
      el('notice').textContent = reason
      el('preview').disabled = false
      el('preview').textContent = 'Preview simulated voice offline'
      if (!reviewing) el(preview || el('start').disabled ? 'preview' : 'start').focus()
    }
  })
}
el('review').onclick = () => {
  el('start').disabled = true
  reviewing = true
  voice?.stop()
  reviewing = false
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
  if (!sealed) return
  el('notice').textContent = ''
  document.querySelectorAll('main input, main button').forEach(control => { control.disabled = true })
  document.querySelector('section h2').textContent = 'Sealed'
  el('start').hidden = true
  el('receipt').textContent = 'Sealed in this tab'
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
