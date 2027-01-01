// Milliseconds. Shared by every capture path and by the calibration harness.
export const timing = Object.freeze({ frame: 20, lookahead: 80, tail: 250, hold: 950, attack: 10, release: 30 })

export function gate() {
  let floor = 0.004, frames = 0, last = -Infinity, open = false
  function sample(rms, now, speaking, stopped = -Infinity, muted = false) {
    if (muted) { frames = 0; open = false; return false }
    const echo = speaking || now - stopped < timing.tail
    const threshold = echo ? Math.max(.032, floor * 4.5) : Math.max(.015, floor * 2.5)
    if (rms >= threshold) {
      last = now
      if (++frames >= (echo ? 3 : 2)) open = true
    } else {
      frames = 0
      if (!open && !echo) floor = floor * .96 + Math.min(rms, .02) * .04
      if (now - last > timing.hold) open = false
    }
    return open
  }
  // Drop any speech hold, keeping the learned noise floor.
  sample.reset = () => { frames = 0; open = false; last = -Infinity }
  return sample
}

// Each speaker keeps its own open line, so interleaved fragments stay whole.
// say(who) closes that speaker's line; say() closes every line.
export function captions(log, create, limit = 24) {
  const open = new Map()
  return (who, words, partial = false) => {
    if (!who) { open.clear(); return }
    if (!words) { open.delete(who); return }
    const line = open.get(who)
    if (partial && line) { line.textContent += words; return }
    const next = create()
    next.textContent = who + ' \u00b7 ' + words
    log.append(next)
    if (log.children.length > limit) {
      const oldest = log.firstChild
      for (const [name, value] of open) if (value === oldest) open.delete(name)
      oldest.remove()
    }
    if (partial) open.set(who, next)
    else open.delete(who)
  }
}

export function draft(call) {
  try {
    const args = JSON.parse(call.arguments)
    if (call.name === 'add_item' && typeof args?.text === 'string' && Object.keys(args).length === 1
      && args.text.trim() && args.text.length <= 140 && !/[\x00-\x1f]/.test(args.text)) return args.text.trim()
  } catch {}
  return null
}

export function expiry(now, started, activity) {
  if (now - started >= 300000) return 'Session limit reached'
  if (now - activity >= 180000) return 'Idle session ended'
}

// What the last live session still blocks in the host. Manual entry and the offline preview never wait.
export function holds(state, accepted = false) {
  const local = state?.localRelease === 'failed'
  const remote = state?.remoteTermination === 'unknown' && !accepted
  return { local, remote, review: local, start: local || remote }
}

export const unchanged = Object.freeze({ error: 'Draft unchanged' })

export function turns(send, execute) {
  const seen = new Set(), finished = new Set(), born = new Map(), running = new Set()
  let active = false, busy = 0, pending, turn = 0, epoch = 0, latest, closed = false
  function flush() {
    if (!closed && !active && !busy && pending) {
      send({ type: 'session.update', session: { type: 'realtime', ...pending } })
      pending = null
    }
  }
  // Abort running calls and make every earlier response ineligible to write.
  function revoke() {
    epoch++
    for (const controller of running) controller.abort()
  }
  return {
    get busy() { return busy > 0 },
    get active() { return active },
    get epoch() { return epoch },
    update(value) { pending = value; flush() },
    revoke,
    close() { closed = true; revoke() },
    async event({ type, response }, since) {
      if (closed) return
      if (type === 'input_audio_buffer.speech_started') revoke()
      if (type === 'response.created') {
        turn++
        active = true
        latest = epoch
        if (response?.id) born.set(response.id, epoch)
      }
      if (type !== 'response.done') return
      const origin = since ?? born.get(response?.id) ?? latest ?? epoch
      latest = undefined
      if (response?.id) {
        if (finished.has(response.id)) return
        finished.add(response.id)
        born.delete(response.id)
      }
      active = false
      const batch = []
      if (response?.status === 'completed' && Array.isArray(response.output)) {
        for (const item of response.output) {
          if (item?.type !== 'function_call' || typeof item.call_id !== 'string' ||
              !item.call_id || seen.has(item.call_id)) continue
          seen.add(item.call_id)
          batch.push(item)
        }
      }
      if (!batch.length) { flush(); return }
      const current = turn
      busy++
      try {
        for (const item of batch) {
          if (closed) return
          let result = unchanged
          if (origin === epoch) {
            const controller = new AbortController()
            running.add(controller)
            try { result = await execute(item, controller.signal) }
            catch { result = { error: 'Tool failed' } }
            finally { running.delete(controller) }
          }
          if (closed) return
          send({ type: 'conversation.item.create', item: {
            type: 'function_call_output', call_id: item.call_id, output: JSON.stringify(result)
          } })
        }
      } finally {
        busy--
        flush()
      }
      if (!closed && current === turn && origin === epoch && !active) {
        active = true
        send({ type: 'response.create' })
      }
    }
  }
}
