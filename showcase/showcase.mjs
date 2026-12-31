const $ = id => document.getElementById(id)
const buttons = [...document.querySelectorAll('.switch button')]
let provider
function select(i) {
  provider = i ? 'Gemini Live' : 'OpenAI Realtime'
  buttons.forEach((button,j) => button.setAttribute('aria-pressed',i === j))
  $('trade').textContent = i
    ? 'Model gemini-live-1 on v1beta. This kit uses the constrained WebSocket and PCM path. Google also offers WebRTC through its Live Interactions API, where gemini-live-duplex-1 handles overlapping audio and vision.'
    : 'Model gpt-realtime-2.1 over WebRTC (gpt-realtime-2.1-mini costs less). Transcription uses gpt-transcribe. For full-duplex audio with video, see gpt-live-1.2.'
  $('pricing').href = i ? 'https://ai.google.dev/gemini-api/docs/pricing' : 'https://openai.com/api/pricing/'
}
buttons.forEach((button,i) => button.onclick = () => select(i))
select(0)

const states = ['Connecting','Listening','Thinking','Checking','Speaking']
let timers = [], muted = false, mode
function stop() {
  timers.forEach(clearTimeout)
  $('mic').hidden = false
  $('controls').hidden = $('captions').hidden = true
  $('cc').setAttribute('aria-expanded',false)
  muted = false
  $('mute').textContent = 'Mute'
}
function show() {
  $('mode').textContent = muted ? 'Muted' : mode
  $('mute').textContent = muted ? 'Unmute' : 'Mute'
}
$('mic').onclick = () => {
  $('mic').hidden = $('added').hidden = true
  $('controls').hidden = false
  mode = states[0]
  show()
  timers = [...states,'Listening'].map((value,i) => setTimeout(() => {
    mode = value
    if (i === 4) $('added').hidden = false
    show()
  },i*750))
}
$('stop').onclick = stop
$('mute').onclick = () => { muted = !muted; show() }
$('cc').onclick = () => {
  $('captions').hidden = !$('captions').hidden
  $('cc').setAttribute('aria-expanded',!$('captions').hidden)
}
let step = 0
$('orb').onclick = () => {
  const state = states[step++ % states.length]
  $('orb').dataset.state = $('skyMode').textContent = state
}
$('rail').onclick = () => {
  $('safety').hidden = !$('safety').hidden
  $('rail').setAttribute('aria-expanded',!$('safety').hidden)
}
for (const review of document.querySelectorAll('.review')) review.onclick = () => {
  stop()
  step = 0
  $('orb').dataset.state = ''
  $('skyMode').textContent = 'Tap to talk'
  $('summary').textContent = review.closest('#pill') ? document.querySelector('.tasks').innerText : 'Plan the next walk'
  document.querySelector('dialog').showModal()
}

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
  card.innerHTML = '<h3>' + title + '</h3><small>' + name + ' &nbsp; / &nbsp; Visual preview · ' + stage + '</small>' +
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
const repo = 'https://github.com/jessepike/realtime-voice-kit'
const specs = 'Read AGENT-SPEC.md, spec/protocol-and-relay.md, spec/audio-physics-and-turns.md and spec/tools-cost-and-trust.md.'
const builds = [
  ['Floating Ambient Pill', 'Working reference code ships in browser/variant-a-pill/ and relay/node/. Adapt it to my app.'],
  ['Voice-First Arrival Canvas', 'No reference runtime ships. This is a UX design to build, reusing the shared turn and approval logic.'],
  ['Expo / React Native voice sheet', 'No reference code ships. This is an architecture and UX spec to build as a development build with a full in-app voice sheet.'],
  ['Native SwiftUI voice pill', 'No reference code ships. This is an architecture and UX spec to build with a floating pill, AirPods routing and interruption handling.'],
  ['Offline On-Device Speech', 'No reference code ships. Build it with Apple Speech.']
]
const transports = {
  'OpenAI Realtime': [
    'Use OpenAI Realtime, model gpt-realtime-2.1 (gpt-realtime-2.1-mini costs less), transcription gpt-transcribe, over WebRTC with the relay doing the SDP exchange.',
    'Use OpenAI Realtime, model gpt-realtime-2.1 (gpt-realtime-2.1-mini costs less), transcription gpt-transcribe, over a native WebRTC module with the relay doing the SDP exchange.'
  ],
  'Gemini Live': [
    'Use Gemini Live, model gemini-live-1 on v1beta, over the constrained WebSocket with 16 kHz PCM and a single-use token from the relay.',
    'Use Gemini Live, model gemini-live-1 on v1beta, over the constrained WebSocket with native 16 kHz PCM capture and 24 kHz playback and a single-use token from the relay.'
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
document.querySelectorAll('article').forEach((card,i) => {
  const copy = document.createElement('button')
  const label = 'Copy agent starter prompt'
  copy.className = 'copy'
  copy.textContent = label
  copy.onclick = async () => {
    const prompt = starter(i)
    try {
      await navigator.clipboard.writeText(prompt)
      copy.textContent = 'Copied'
      setTimeout(() => { copy.textContent = label },1800)
    } catch { window.prompt('Copy this starter prompt',prompt) }
  }
  card.append(copy)
})
