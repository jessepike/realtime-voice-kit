// Host-injected controls. Changing or detaching a view never starts a session.
const microphone = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10v1a7 7 0 0 0 14 0v-1M12 18v4M8 22h8"/></svg>'
const mutedMic = '<svg class="mic-off" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5a3 3 0 0 1 6 0v6M5 10v1a7 7 0 0 0 11.8 5M19 10v1a7 7 0 0 1-.3 2M12 18v4m-4 0h8M2 2l20 20"/></svg>'
const output = '<svg class="output" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 10v4m4.5-8v12M12 3v18m4.5-14v10M21 10v4"/></svg>'
const horizon = `<svg viewBox="0 0 720 175" preserveAspectRatio="none" class="horizon" aria-hidden="true">
  <path fill="#cde3fc" d="M0 58 57 45 96 61 188 28 220 45 241 42 335 89 385 78 424 84 508 42 545 55 643 14 720 44V128H0Z"/>
  <path fill="#a9cef6" d="M0 27 88 72 117 65 232 104 314 111 434 92 485 96 547 79 572 82 690 40 720 47V122H0Z"/>
  <path fill="#7dabdf" d="M0 65Q78 91 168 107L247 119H457Q585 113 720 73V122H0Z"/>
  <path fill="#d4e9fd" d="M0 122H720V175H0Z"/>
  <path fill="none" stroke="white" stroke-width="2" d="M0 122H720M111 137h114m4 13h56m39-15h91m43 9h56m30-14h98m-99 27h33m-285 7h47"/>
</svg>`
const part = (label, explanation) => `<details class="part"><summary>${label}</summary>${explanation}</details>`

class VoiceView extends HTMLElement {
  static observedAttributes = ['start-label', 'consent', 'question']
  attributeChangedCallback() {
    if (this.startButton) this.labels()
  }
  labels() {
    const labels = this.source?.labels
    const custom = this.getAttribute('start-label')
    const label = custom || labels?.start || 'Start voice'
    const consent = this.getAttribute('consent') || labels?.consent || 'This button asks the host to start one session.'
    this.startButton.setAttribute('aria-label', custom || labels?.accessibleStart || label)
    this.startButton.setAttribute('aria-description', consent)
    this.querySelector('.consent').textContent = consent
    const question = this.querySelector('.question')
    if (question) question.textContent = this.getAttribute('question') || 'What would you like to do?'
    else this.querySelector('.start-label').textContent = label
  }
  set controller(value) {
    this.source = value
    if (this.isConnected) this.bind()
  }
  get controller() { return this.source }
  connectedCallback() {
    if (!this.startButton) {
      const arrival = this.localName === 'voice-arrival'
      this.innerHTML = `
        <div class="launch">
          ${arrival ? horizon + '<b class="question"></b>' : ''}
          <button type="button" data-action="start" disabled>
            ${arrival ? '' : '<span class="start-label"></span>'}<span class="disc">${microphone}${arrival ? mutedMic + output : ''}</span>
          </button>
        </div>
        ${part('Start · View', '<span class="consent"></span>')}
        <div class="voice-panel" hidden>
          <div class="caption" hidden></div>
          <button type="button" data-action="interrupt" hidden>Interrupt</button>
          <div class="voice-bar">
            <strong class="mode"></strong>
            <button type="button" data-action="mute">Mute</button>
            <button type="button" data-action="cc" aria-expanded="false" aria-label="Assistant captions" title="Assistant captions">CC</button>
            <button type="button" data-action="stop">Stop</button>
          </div>
        </div>
        <div class="part-group">
          ${part('Status · Session', 'The session reports the current step. Mute changes input only. A reply can continue while muted.')}
          ${part('CC · View', 'The caption panel shows assistant words. Stop clears them.')}
          ${part('Stop · Session', 'Stop revokes pending changes and releases local resources before Review.')}
        </div>`
      this.action = name => this.querySelector('[data-action="' + name + '"]')
      this.startButton = this.action('start')
      this.startButton.onclick = () => this.source?.start()
      this.action('mute').onclick = () => this.source?.setMuted(!this.source.state.muted)
      this.action('cc').onclick = () => this.source?.toggleCaptions?.()
      this.action('interrupt').onclick = () => { this.source?.interrupt?.(); this.focusStop() }
      this.action('stop').onclick = () => this.source?.stop()
    }
    this.bind()
  }
  disconnectedCallback() { this.unsubscribe?.() }
  bind() {
    this.unsubscribe?.()
    this.labels()
    if (!this.source) return this.render({ active: false, mode: 'Ready' })
    this.unsubscribe = this.source?.subscribe(state => this.render(state))
  }
  focusStop() { this.action('stop').focus() }
  render({ active, mode, muted, cc, words }) {
    const caps = this.source?.capabilities
    const captions = caps?.captions?.includes('assistant') && typeof this.source.toggleCaptions === 'function'
    const manual = ['manual', 'simulated'].includes(caps?.interruption) && typeof this.source.interrupt === 'function'
    this.dataset.mode = muted ? 'Muted' : mode
    this.startButton.hidden = active && this.localName === 'voice-pill'
    this.startButton.disabled = !this.source || active
    this.querySelector('.voice-panel').hidden = !active
    const status = this.querySelector('.mode')
    if (status.textContent !== this.dataset.mode) status.textContent = this.dataset.mode
    this.action('mute').disabled = mode === 'Connecting'
    this.action('mute').textContent = muted ? 'Unmute' : 'Mute'
    const toggle = this.action('cc')
    toggle.hidden = !captions
    this.querySelector('.part-group .part:nth-child(2)').hidden = !captions
    const open = Boolean(active && captions && cc)
    toggle.setAttribute('aria-expanded', String(open))
    const external = this.getAttribute('captions-id')
    if (external) toggle.setAttribute('aria-controls', external)
    else toggle.removeAttribute('aria-controls')
    const caption = this.querySelector('.caption')
    caption.hidden = !open || Boolean(external)
    caption.textContent = caption.hidden ? '' : words || 'Waiting for assistant captions'
    this.action('interrupt').hidden = !active || !manual || mode !== 'Speaking'
  }
}

customElements.define('voice-pill', class extends VoiceView {})
customElements.define('voice-arrival', class extends VoiceView {})
