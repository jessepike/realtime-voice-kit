import { createVoiceSession } from '../browser/variant-a-pill/session.mjs'
import { draft } from '../browser/variant-a-pill/logic.mjs'

// The same fixture drives both views and the timeline printed by the host.
export const timeline = [
  [0, 'Connecting', 'Start a local session.'],
  [400, 'Listening', 'Simulate “Add a water break.”'],
  [1250, 'Thinking', 'Finish the request.'],
  [1800, 'Checking', 'Ask the host to add one item.'],
  [2300, 'Speaking', 'Show the result and offer Interrupt.'],
  [8300, 'Listening', 'Finish the reply. Stop is still available.']
]

// No media or network calls. The host owns the session, including during view changes.
export function createWalk({ add, revision, shortReplies }) {
  const listeners = new Set()
  let session, interrupt, phase = 'Ready'
  let view = { active: false, muted: false, cc: false, mode: phase, words: '' }
  function publish(change) {
    phase = change.mode ?? phase
    // Muting input still allows a reply to play and be interrupted.
    const muted = change.muted ?? view.muted
    const mode = muted && phase === 'Listening' ? 'Muted' : phase
    view = Object.freeze({ ...view, interrupted: false, ...change, mode })
    for (const listener of listeners) listener(view)
  }

  function scripted(core) {
    let step = 0, timer, apply, result, interrupted = false, paused = false
    const request = new AbortController()
    const call = { type: 'function_call', call_id: 'walk', name: 'add_item', arguments: '{"text":"Water break"}' }
    function advance() {
      if (core.signal.aborted || interrupted) return
      const [time, mode] = timeline[step]
      if (step === 1) core.set('transport', 'connected')
      if (step === 2) {
        if (core.muted) { paused = true; return }
        core.revokeTurn('speech')
      }
      if (step === 3) {
        // The host receives the request now. Check the revision again when it applies.
        result = core.runTool(call, request.signal)
      }
      if (step === 4) {
        apply?.()
        Promise.resolve(result).then(answer => {
          if (core.signal.aborted || interrupted) return
          const added = shortReplies?.() ? 'Added.' : 'I added a water break to the draft.'
          core.transcript('Assistant', answer?.added ? added : 'The draft stayed the same.')
          core.set('playback', 'playing', { outputId: 'reply' })
          core.status(mode)
        })
      } else {
        if (step === 5) core.set('playback', 'idle')
        core.status(mode)
      }
      step++
      if (timeline[step]) timer = setTimeout(advance, timeline[step][0] - time)
    }
    interrupt = () => {
      if (view.mode !== 'Speaking' || !view.active) return
      core.revokeTurn('interrupted')
      core.set('playback', 'idle')
      publish({ mode: 'Listening', words: '', interrupted: true })
    }
    prepare = callback => { apply = callback }
    return {
      async open() { advance() },
      setMuted(muted) {
        publish({ muted })
        if (!muted && paused) { paused = false; advance() }
      },
      revoke(cause) {
        if (result) request.abort()
        if (cause === 'mute' || cause === 'unmute' || cause === 'speech') return
        interrupted = true
        clearTimeout(timer)
      },
      close() { clearTimeout(timer) }
    }
  }
  scripted.capabilities = Object.freeze({ captions: ['assistant'], shortReplies: Boolean(shortReplies),
    interruption: 'simulated', completion: 'turn', reconnect: false })

  let prepare
  return {
    capabilities: scripted.capabilities,
    labels: {
      start: 'Simulate voice', accessibleStart: 'Start simulated voice',
      consent: 'This example uses a script and never requests audio.'
    },
    get state() { return view },
    subscribe(listener) {
      listeners.add(listener)
      listener(view)
      return () => listeners.delete(listener)
    },
    start() {
      if (view.active) return
      session = createVoiceSession({
        adapter: scripted, revision,
        status: mode => publish({ mode }),
        transcript: (_, words) => publish({ words }),
        execute(call, signal, commit) {
          return new Promise(resolve => {
            const unchanged = { error: 'Draft unchanged' }
            signal.addEventListener('abort', () => resolve(unchanged), { once: true })
            prepare(() => {
              const text = draft(call)
              resolve(text && commit(() => add(text)) ? { added: true } : unchanged)
            })
          })
        },
        ended: reason => publish({ active: false, muted: false, cc: false, words: '', mode: 'Ready', interrupted: false, reason })
      })
      publish({ active: true, mode: 'Connecting', reason: '' })
      session.start()
    },
    setMuted: value => session?.setMuted(value),
    toggleCaptions: () => publish({ cc: !view.cc }),
    interrupt: () => interrupt?.(),
    stop: () => session?.stop(),
    review: () => session?.review() ?? { localRelease: 'released', remoteTermination: 'not-started' }
  }
}
