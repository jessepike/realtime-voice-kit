// Simulated browser devices, peer and socket for offline tests. Nothing here opens hardware or a network.
export const tick = () => new Promise(resolve => setImmediate(resolve))

export function platform(t, clock) {
  const world = { openTracks: 0, connections: 0, sent: [], gain: 0, gainAt: [], sources: [], document: new EventTarget() }
  world.permission = Promise.withResolvers()
  world.focused = true
  world.document.hasFocus = () => world.focused
  world.window = new EventTarget()
  world.devices = [
    { kind: 'audioinput', deviceId: 'default', groupId: 'g1' }, { kind: 'audioinput', deviceId: 'mic', groupId: 'g1' },
    { kind: 'audiooutput', deviceId: 'default', groupId: 'g2' }, { kind: 'audiooutput', deviceId: 'speaker', groupId: 'g2' },
    { kind: 'audiooutput', deviceId: 'headset', groupId: 'g3' }
  ]
  world.media = Object.assign(new EventTarget(), {
    getUserMedia: () => world.permission.promise.then(stream),
    enumerateDevices: async () => world.devices
  })
  // A stuck track ignores stop, as a failed release would.
  const track = () => ({ readyState: 'live', getSettings: () => ({ deviceId: 'mic', groupId: 'g1' }),
    stop() { if (!world.stuck && this.readyState === 'live') { this.readyState = 'ended'; world.openTracks-- } } })
  const stream = () => {
    world.openTracks++
    const mic = world.mic = track()
    return { getTracks: () => [mic], getAudioTracks: () => [mic] }
  }
  const node = { connect: next => next ?? node, disconnect() {} }
  world.level = .001
  class Context {
    get currentTime() { return clock.now / 1000 }
    sampleRate = 48000
    audioWorklet = { addModule: async () => {} }
    async resume() {}
    async close() {}
    createMediaStreamSource() { return node }
    createAnalyser() { return { getFloatTimeDomainData: d => d.fill(world.level) } }
    createGain() { return { ...node, gain: { setTargetAtTime: v => { world.gain = v; world.gainAt.push([clock.now, v]) },
      cancelScheduledValues() {}, setValueAtTime: v => { world.gain = v } } } }
    createDelay() { return { ...node, delayTime: {} } }
    createMediaStreamDestination() { world.outbound = { enabled: true, stop() {} }; return { stream: { getAudioTracks: () => [world.outbound] } } }
    createBuffer() { return { duration: .02, getChannelData: () => new Float32Array(1) } }
    createBufferSource() {
      const source = { connect() {}, start() {}, stop() { this.stopped = true } }
      world.sources.push(source)
      return source
    }
  }
  world.channel = { readyState: 'open', send: d => world.sent.push(JSON.parse(d)), close() {} }
  const globals = {
    window: world.window, document: world.document, AudioContext: Context,
    navigator: { mediaDevices: world.media },
    fetch: async url => url.includes('gemini')
      ? Response.json({ token: 'auth_tokens/mock-credential', setup: {} })
      : { ok: true, text: async () => 'answer' },
    RTCPeerConnection: class {
      constructor() { world.connections++ }
      addTrack() {}
      getReceivers() { return [] }
      close() {}
      createDataChannel() { return world.channel }
      createOffer() {}
      setLocalDescription() { this.localDescription = { sdp: 'offer' } }
      setRemoteDescription() {}
    },
    // The gate confirms each reset after one 20 ms frame of silence.
    AudioWorkletNode: class { port = world.port = { postMessage(data) {
      if (data.epoch) setTimeout(() => world.port.onmessage?.({ data: { epoch: data.epoch } }), 20)
    } }; connect(n) { return n } disconnect() {} },
    WebSocket: class {
      readyState = 1
      constructor() { world.connections++; world.socket = this }
      send(d) { world.sent.push(JSON.parse(d)) }
      close() { this.readyState = 3 }
    }
  }
  for (const [name, value] of Object.entries(globals)) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { value, configurable: true })
    t.after(() => before ? Object.defineProperty(globalThis, name, before) : delete globalThis[name])
  }
  return world
}
