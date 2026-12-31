export function gate() {
  let floor = 0.004, frames = 0, last = -Infinity, open = false
  function sample(rms, now, speaking, stopped = -Infinity, muted = false) {
    if (muted) { frames = 0; open = false; return false }
    const echo = speaking || now - stopped < 250
    const threshold = echo ? Math.max(.032, floor * 4.5) : Math.max(.015, floor * 2.5)
    if (rms >= threshold) {
      last = now
      if (++frames >= (echo ? 3 : 2)) open = true
    } else {
      frames = 0
      if (!open && !echo) floor = floor * .96 + Math.min(rms, .02) * .04
      if (now - last > 950) open = false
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

export function expiry(now, started, activity, hidden) {
  if (now - started >= 300000) return 'Session limit reached'
  if (hidden != null && now - hidden >= 60000) return 'Tab inactive'
  if (now - activity >= 180000) return 'Idle session ended'
}

export function turns(send, execute) {
  const seen = new Set(), finished = new Set()
  let active = false, busy = 0, pending, generation = 0, closed = false
  function flush() {
    if (!closed && !active && !busy && pending) {
      send({ type: 'session.update', session: { type: 'realtime', ...pending } })
      pending = null
    }
  }
  return {
    get busy() { return busy > 0 },
    get active() { return active },
    update(value) { pending = value; flush() },
    close() { closed = true },
    async event({ type, response }) {
      if (closed) return
      if (type === 'input_audio_buffer.speech_started') generation++
      if (type === 'response.created') { generation++; active = true }
      if (type !== 'response.done') return
      if (response?.id) {
        if (finished.has(response.id)) return
        finished.add(response.id)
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
      const turn = generation
      busy++
      try {
        for (const item of batch) {
          if (closed) return
          let result
          try { result = await execute(item) } catch { result = { error: 'Tool failed' } }
          if (closed) return
          send({ type: 'conversation.item.create', item: {
            type: 'function_call_output', call_id: item.call_id, output: JSON.stringify(result)
          } })
        }
      } finally {
        busy--
        flush()
      }
      if (!closed && turn === generation && !active) {
        active = true
        send({ type: 'response.create' })
      }
    }
  }
}
