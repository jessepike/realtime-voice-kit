// Turns simulated samples into the measures in the audio spec. Every opening is judged from output samples, not gate state.
import { rms } from './signals.mjs'

// First acceptance budgets. Simulated delays are reported but only the kit's own share of the first sound is scored.
export const budgets = Object.freeze({
  kitFirstAudioP95Ms: 150, cutoffP95Ms: 300, localClearP95Ms: 100, bargeInRate: .95,
  echoRejection: .99, echoWindows: 100, leadingLossP95Ms: 40, lostSpeechRate: .05, prematureRate: .05, leak: 1e-4
})
const bin = 5, delay = 80

export function spread(values) {
  if (!values.length) return { n: 0 }
  const sorted = [...values].sort((a, b) => a - b)
  const at = p => Math.round(sorted[Math.ceil(p * sorted.length) - 1] * 10) / 10
  return { n: sorted.length, p50: at(.5), p95: at(.95), max: at(1) }
}

export function measure(run, fixture, settings) {
  const level = (data, rate, ms) => rms(data, Math.round(ms * rate / 1000), Math.round((ms + bin) * rate / 1000))
  const heard = ms => level(run.mic, run.rate, ms)
  const sent = ms => level(run.out, run.outRate, ms + delay)
  const retained = ms => sent(ms) >= heard(ms) / 2
  const remote = { ...settings.provider, ...fixture.provider }
  const result = {}

  const speech = run.near.filter(n => !n.private)
  if (speech.length) {
    const leading = []
    let missed = 0, lost = 0, all = 0
    for (const n of speech) {
      let first
      for (let t = n.at; t + bin <= n.end; t += bin) {
        // Audible means three times the room noise, or the fan if it is louder.
        const ownLevel = n.level * Math.min(1, (t - n.at + bin / 2) / (n.attackMs ?? 5))
        if (ownLevel < 3 * settings.room.noise) continue
        n.audible ??= t
        const kept = retained(t)
        if (kept) first ??= t
        all++
        if (!kept) lost++
      }
      if (first === undefined) missed++
      else leading.push(first - n.audible)
    }
    result.speech = { utterances: speech.length, missed, leadingLossMs: spread(leading), lostRate: round(lost / all) }
  }
  const turns = run.near.filter(n => n.turn)
  if (turns.length) {
    const total = [], kit = []
    let missing = 0
    for (const n of turns) {
      const next = run.near.find(m => m.at > n.at)?.at ?? Infinity
      const reply = run.replies.find(r => r.first > n.end && r.first < next)
      if (!reply) { missing++; continue }
      total.push(reply.first - n.end)
      // The kit's share is the wait until the provider has the end of this speech, plus playout.
      // The window allows the fixed 80 ms, one packet, one detector frame and a block. Later loud frames are
      // noise restarting the simulated end detector, which stays in the simulated total.
      const left = Math.max(...run.loud.filter(t => t <= n.end + delay + 45))
      kit.push(left - n.end + reply.first - reply.arrives)
    }
    result.firstAudio = { turns: turns.length, missing, simulatedTotalMs: spread(total), kitMs: spread(kit) }
  }
  const resumed = run.near.filter(n => n.resumes)
  if (resumed.length) {
    const premature = resumed.filter(n => {
      const start = Math.max(...run.near.filter(m => m.end <= n.at).map(m => m.end))
      return run.replies.some(r => r.first > start && r.first < n.end)
    }).length
    result.hesitation = { pauses: resumed.length, premature }
  }
  const barges = run.near.filter(n => n.barge)
  if (barges.length) {
    const cutoff = [], kit = [], clear = []
    for (const n of barges) {
      const reply = run.replies.find(r => r.first < n.at && r.arrives + r.ms > n.at)
      // Passing means the old reply ended because of this speech.
      if (!reply || reply.heardCut === undefined || reply.heardCut < n.at || reply.heardCut > n.end) continue
      cutoff.push(reply.last - n.at)
      kit.push(reply.heardCut - remote.vadMs - n.at)
      clear.push(Math.max(0, reply.last - reply.cutAt))
    }
    result.interruption = { attempts: barges.length, stopped: cutoff.length, simulatedTotalMs: spread(cutoff),
      kitDetectionMs: spread(kit), localClearMs: spread(clear) }
  }
  // Speaker-only windows cover the reply and its 250 ms tail. Quiet windows follow any speech hold.
  const clash = (from, to) => run.near.some(n => from < n.end + 1300 && to > n.at)
  const replies = run.replies.filter(r => r.scripted && r.first !== null)
  const opened = (from, to) => { for (let t = from; t + bin <= to; t += bin) if (retained(t)) return true; return false }
  if (replies.length && !fixture.near) {
    let windows = 0, open = 0
    for (const r of replies) {
      for (let from = r.first; from + 1000 <= r.first + r.ms + 255; from += 1000) {
        windows++
        if (opened(from, from + 1000)) open++
      }
    }
    result.echo = { windows, open, rejection: windows ? round(1 - open / windows) : null, falseProviderTurns: run.onsets.length }
  }
  if (!fixture.events) {
    let windows = 0, open = 0
    for (let from = 500; from + 1100 <= fixture.durationMs; from += 1000) {
      if (clash(from, from + 1000) || run.replies.some(r => r.first !== null && from < r.last + 1300 && from + 1000 > r.first)) continue
      windows++
      if (opened(from, from + 1000)) open++
    }
    result.quiet = { windows, open }
  }
  if (fixture.events?.some(e => e.do === 'speech')) result.leak = { peak: round(run.leaked ?? 0, 5) }
  if (fixture.events?.some(e => e.do === 'stop')) {
    result.release = { localReleaseMs: run.releaseMs, acknowledged: run.release?.localRelease === 'released', openTracks: run.openTracks,
      openContexts: run.openContexts, repeatingTimers: run.repeatingTimers, draftChanges: run.drafts, lateEffects: run.late }
  }
  if (fixture.case === 'backlog') result.backlog = { ended: run.ended, endedAtMs: run.ended === null ? null : Math.round(run.endedAt) }
  else if (run.ended) result.unexpectedEnd = run.ended
  return result
}
const round = (x, places = 4) => Math.round(x * 10 ** places) / 10 ** places

// Every reason a set of cases fails. A skipped case or a missing measure is a failure too.
export function failures(cases, settings, provider, names) {
  const found = []
  const fail = (name, ok, what) => { if (!ok) found.push(name + ': ' + what) }
  for (const f of settings.cases) {
    if (f.scored === false || (f.providers && !f.providers.includes(provider)) || (names && !names.includes(f.case))) continue
    const r = cases[f.case], name = f.case
    if (!r) { found.push(name + ': not run'); continue }
    fail(name, !r.unexpectedEnd, 'session ended early')
    if (f.near?.some(n => !n.private)) {
      fail(name, r.speech?.missed === 0, 'speech missed')
      fail(name, r.speech?.leadingLossMs.p95 <= budgets.leadingLossP95Ms, 'first sound lost')
      fail(name, r.speech?.lostRate <= budgets.lostSpeechRate, 'speech lost')
    }
    if (f.near?.some(n => n.turn)) {
      fail(name, r.firstAudio?.missing === 0, 'reply missing')
      fail(name, r.firstAudio?.kitMs.p95 <= budgets.kitFirstAudioP95Ms, 'first audio slow')
    }
    if (f.near?.some(n => n.resumes)) fail(name, r.hesitation?.premature / r.hesitation?.pauses <= budgets.prematureRate, 'premature reply')
    if (f.near?.some(n => n.barge)) {
      fail(name, r.interruption?.stopped / r.interruption?.attempts >= budgets.bargeInRate, 'interruption missed')
      fail(name, r.interruption?.simulatedTotalMs.p95 <= budgets.cutoffP95Ms, 'old reply ran on')
      fail(name, r.interruption?.localClearMs.p95 <= budgets.localClearP95Ms, 'local clear slow')
    }
    if (f.replies && !f.near && f.case !== 'backlog') fail(name, r.echo?.rejection >= budgets.echoRejection && r.echo.falseProviderTurns === 0, 'speaker opened the gate')
    if (f.case.startsWith('speaker-')) fail(name, r.echo?.windows >= budgets.echoWindows, 'too few windows')
    if (!f.events && f.case !== 'backlog') fail(name, r.quiet?.open === 0, 'gate open in quiet')
    if (f.events?.some(e => e.do === 'speech')) fail(name, r.leak?.peak <= budgets.leak, 'earlier audio leaked')
    if (f.events?.some(e => e.do === 'stop')) {
      fail(name, r.release?.acknowledged && r.release.localReleaseMs <= 100 && !r.release.openTracks && !r.release.openContexts &&
        !r.release.repeatingTimers, 'not released')
      fail(name, r.release?.lateEffects === 0 && r.release.draftChanges === 0, 'late effect')
    }
    if (f.case === 'backlog') fail(name, r.backlog?.ended, 'old speech kept queueing')
  }
  return found
}
