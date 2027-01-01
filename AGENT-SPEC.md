# Adding live voice

Start with the [browser menu](index.html). Choose the pill when someone already has a task open, or the arrival canvas when the first step is a conversation. Both examples are scripted. Mobile layouts are design previews. Keep the host usable without a microphone or a provider account.

1. Map the existing draft, the smallest reversible change, and every action that requires consent. Bind one allowlisted draft tool to the same reducer as manual entry. Render its result as text and preserve focus.
2. Mount the [controls](ux/browser-floating-pill.md) once. Wire the [relay](spec/protocol-and-relay.md) behind existing authentication and an atomic daily counter. Keep the master credential on the server.
3. Preserve the [audio path](spec/audio-physics-and-turns.md). Use mono capture, echo cancellation, noise suppression, no automatic gain and an outbound gate. Keep remote WebRTC playback on a DOM audio element. Gemini plays PCM through Web Audio.
4. Apply the [turn and approval rules](spec/tools-cost-and-trust.md). Treat tool arguments as untrusted. Never give voice a signing action. Stop capture and invalidate callbacks before opening review.

## Completion evidence

- [ ] Offline tests pass with no credentials. Invalid input, duplicate calls, interruption, timeout and exhausted quota are exercised.
- [ ] Inspect desktop and narrow layouts with keyboard navigation and motion disabled. Check Stop, permission denial, cancel and explicit confirmation.
- [ ] With separate consent, check real speakers and headphones, soft opening words, interruptions, mic release and actual usage against the budget.
- [ ] Before exposure, verify identity, concurrent reservations, revocation, body logging settings and the approval boundary independently. Record what remains untested.

## Models

Use `gpt-realtime-2.1` (or `gpt-realtime-2.1-mini` to spend less) with input transcription set to `null` for OpenAI, and `gemini-live-1` on `v1beta` for Gemini. The full-duplex models `gpt-live-1.2` and `gemini-live-duplex-1` are outside this kit. See [current models](README.md#current-models).

## Integration contracts

### Server

Import `createRelay({ authenticate, claimStart, key = process.env.OPENAI_API_KEY, session = session(), upstream = fetch, timeout = 20000 } = {})` from `relay/node/relay.mjs`. It returns an async Web Request → Response handler. The default session comes from the module's exported checklist factory. Supply a trusted complete Realtime session object to replace it. Keep the master key and session policy on the server. The timeout is in milliseconds. Use a fetch-compatible upstream for offline tests.

- `authenticate(request, signal)` returns a nonempty identity string or null, directly or by promise.
- `claimStart({ identity, day, signal })` returns true after reserving a start or false at the cap. The UTC day uses YYYY-MM-DD. Both hooks must honor abort and fail closed.
- POST an audio SDP offer to `/api/calls` for an SDP answer or an empty JSON object to `/api/client_secrets` for `{ value, expires_at }`. See the protocol for errors and hosting.

### Session contract

Import `createVoiceSession({ adapter, execute, revision, status, transcript, ended, onEvent, audio, endpoint, capture, toolTimeout })` from `browser/variant-a-pill/session.mjs`. The adapter is `openai` from voice.mjs or `gemini` from gemini.mjs. The controller has no UI and no dependencies. It returns `start()`, `setMuted(boolean)`, `setShortReplies(boolean)`, `stop(reason)`, `review()`, `subscribe(listener)`, and read-only `id`, `version`, `generation`, `turn`, `capabilities` and `state`.

- `capabilities` lists `captions` (assistant only), `shortReplies`, `interruption`, `completion` (`response` or `turn`), `reconnect` (false) and `capture`, the microphone paths the adapter supports.
- `capture` picks the microphone path. OpenAI supports `worklet` (default) and `timer`, the previous path. Gemini supports `worklet`. Any other value throws before a device opens.
- Two counters mark what has gone stale. `generation` rises on mute, unmute, a new audio device and the end of the session, including Stop and Review, and held microphone audio is dropped each time. `turn` rises on new speech, a provider interruption and a cancelled reply, and held audio is kept. Either one withdraws every pending write. An adapter receives the cause in `revoke(cause)` and drops audio in `setMuted()`, `routeChanged()` and `close()`. See [audio](spec/audio-physics-and-turns.md).
- `state` holds `sessionId`, `generation`, `turn`, `transport` (idle, connecting, connected, closed), `capture` (off, requesting, live, muted, released, unknown), `playback` (idle, playing), `pendingTools`, `endReason`, `localRelease` (pending, released, failed) and `remoteTermination` (not-started, open, unknown, confirmed).
- Every event has `version`, `sessionId`, `generation`, `turn`, `sequence`, `time` (monotonic milliseconds since creation) and `kind`, plus `id`, `outputId`, `value`, `cause` or `reason` where they apply.
- `execute(call, signal, commit)` changes the draft only through `commit(apply)`. `apply` runs synchronously, and only if the signal is live, the generation and turn are current and `revision()` still returns the value read when the call started. `commit` returns false otherwise. It allows one attempt per call and expires when the call settles, so a saved reference can never write later. An asynchronous `apply` throws. Increase the revision on every draft change, including manual ones.
- New speech, a provider interruption, a cancelled reply, mute, unmute, a new audio device, Stop and Review revoke every pending write before returning, with or without cancellation IDs. A call still owed a response gets `{ error: "Draft unchanged" }`. Explicitly cancelled calls get none. Committed rows stay, and nothing is retried.
- `review()` is for the host only. It ends voice and returns `{ localRelease, remoteTermination }`. Hold review if `localRelease` is `failed`. Calling `stop()` or `review()` again retries only the steps that failed, and the state stays `failed` until they succeed. Keep the ended session so this cannot be forgotten.
- `unknown` remote termination means the provider has not confirmed the end. A closed socket or peer does not confirm it, so every live session on the current adapters ends as `unknown`. `confirmed` is reserved for a host with a server-side hangup. Hold new live starts until a person decides. `holds(state, accepted)` from logic.mjs returns what to block. Manual entry and the offline preview never wait.
- The session releases at once when the page is hidden, loses focus, or loses its microphone or any audio output. Focus does not count while a permission prompt is open, or for up to three seconds after the grant. Nothing restarts by itself.

Serve `gate.mjs`, `lookahead.mjs` and `pcm.mjs` from the same folder and origin as the adapters, and add them to any asset allowlist. The worklets load them by relative address.

The golden cases in `calibration/fixtures/` are plain JSON. Each platform replays them with its own runner and must meet the same expectations.

### Browser views

Load [views.css](browser/components/views.css) and place `<voice-pill></voice-pill>` and `<voice-arrival hidden question="What should we add to the walk?"></voice-arrival>` inside the host. Use one controller for the two views. This example runs in a module beside the root HTML file. Supply a synchronous `add(text)` that returns true when it inserts a row, and a `revision()` that reports the draft version.

```js
import './browser/components/views.mjs'
import { createWalk } from './showcase/walk.mjs'

const walk = createWalk({ add, revision })
const views = document.querySelectorAll('voice-pill, voice-arrival')
for (const view of views) view.controller = walk

function choose(selected) {
  for (const view of views) view.hidden = view !== selected
  if (walk.state.active) selected.focusStop()
}

function dispose() {
  walk.stop()
  for (const view of views) view.remove()
}
```

The [scripted adapter](showcase/walk.mjs) runs one `createVoiceSession` per start. It simulates one draft request and a reply without opening a device or making a provider call. Switching views changes visibility only. Each element subscribes when attached and unsubscribes when removed. The owner must call `dispose()` when leaving the task. Unsubscribe any additional host listeners using the function returned by `walk.subscribe(listener)`.

The [standalone checklist](browser/variant-a-pill/app.mjs) binds the same pill to either the script or a live controller. The host owns the audio element, consent, draft and release checks. Only enable live starts after the relay confirms availability. Start capture from a deliberate user action.

Give each view a controller with `state`, `capabilities`, `subscribe(listener)`, `start()`, `stop()` and `setMuted(boolean)`. Send the current state immediately, then send a snapshot after each change. Return an unsubscribe function. Each snapshot supplies `active`, `mode`, `muted`, `cc` (whether captions are open) and `words` (assistant text). Mute takes priority over the displayed mode. A reply can still play while muted.

- For **CC**, include `'assistant'` in `capabilities.captions` and implement `toggleCaptions()`. To manage a longer log in the host, set `captions-id` to its panel ID and show the panel when `cc` is true.
- For **Interrupt**, implement `interrupt()` and set `capabilities.interruption` to `'manual'` or `'simulated'`. The button appears only during Speaking. The live adapters use `'provider'` and do not offer a manual button.
- Set `start-label` and `consent` on the element to override the controller's optional `labels.start`, `labels.accessibleStart` and `labels.consent`. Use plain text. The pill shows the start label. Both views name the button and describe consent for assistive technology. **Show parts** also shows the consent text. Keep the live disclosure visible in the host before starting.

Follow the [menu host](showcase/showcase.mjs) for focus and Review. On start, focus Stop in the visible view. Keep one status region in the host. Call `walk.review()` before taking the draft snapshot and open Review only when `localRelease` is `released`. Cancel comes first and leaves voice off. The person must seal manually.

Keep the [microphone check](README.md#optional-local-microphone-check) separate. Only the local server serves `/mic-check`. The root menu checks for `micCheck: true` on localhost before offering a link. Keep its explicit asset list, self-only script policy and `connect-src 'none'`. Never bundle the check into the public menu or start capture on page load.

### Live browser wrappers

Import `connect({ audio, status, transcript, execute, ended, endpoint = '/api/calls', capture = 'worklet' })` from `browser/variant-a-pill/voice.mjs`. Call it from a user gesture with a mounted autoplay, inline audio element. It starts asynchronously and immediately returns `{ stop(reason = ''), mute(), brief(value) }`. Stop is idempotent. Mute toggles capture and brief selects 256 or 1024 reply tokens. Use an SDP endpoint that accepts the host session. This wrapper and `connectGemini` run on the session contract and also expose `review()` and `session`.

- `status(label)` receives Connecting, Listening, Thinking, Checking, Speaking or Muted. `ended(reason)` receives an empty string for manual stop or a short explanation after teardown.
- `transcript(who, words, partial)` receives Assistant and text. OpenAI sends completed turns. Gemini sends fragments with `partial` true and calls `transcript('Assistant')` with no words at a turn boundary. `captions(log, create)` from logic.mjs joins them. Render as text only.
- `execute(call, signal, commit)` accepts a function call and returns a JSON-safe result or promise. Supply `revision` and use the session's synchronous commit check. The demo accepts `{ type: "function_call", call_id: "1", name: "add_item", arguments: '{"text":"Map"}' }` and returns `{ added: true }` or `{ error: "Draft unchanged" }`.

### Pure logic

Import `turns(send, execute)` and `gate()` from `browser/variant-a-pill/logic.mjs`. Create fresh instances per connection.

- `turns` returns boolean getters `active` and `busy`, async `event(message)`, `update(sessionFields)`, `revoke()` and `close()`. Pass decoded events such as `{ type: "response.created" }`, `{ type: "input_audio_buffer.speech_started" }` and `{ type: "response.done", response: { id, status: "completed", output: [call] } }`. The executor receives the call and an abort signal.
- `send(event)` receives plain objects. Serialize once on an open channel. Tool results use `{ type: "conversation.item.create", item: { type: "function_call_output", call_id, output } }` where output is JSON text. A continuation uses `{ type: "response.create" }`. Updates use `{ type: "session.update", session: { type: "realtime", ...sessionFields } }`. Close suppresses later results.
- `gate()` returns `(rms, now, speaking, stopped = -Infinity, muted = false) => boolean`. Use normalized microphone RMS and monotonic millisecond timestamps for now and last playback stop. True opens the outbound gain. `timing` holds the shared times in milliseconds.
- `lookahead(rate)` from lookahead.mjs wraps that gate with its 80 ms buffer for any sample rate. `process(sample)` returns the gated sample. `play(boolean)` reports playback and `reset({ mute, route })` drops everything held.

## Gemini Live integration

Pass `geminiKey = process.env.GEMINI_API_KEY` as an additional optional property of createRelay. OpenAI configuration stays independent. Use the same claimStart counter for both. See [signaling](spec/protocol-and-relay.md) for the exact token and socket URLs, API version caveat and the fixed setup.

Import `connectGemini({ status, transcript, execute, ended, endpoint = '/api/gemini/token' })` from `browser/variant-a-pill/gemini.mjs`. It returns `{ stop(reason = ''), mute() }` immediately. The callback contracts match connect except that transcripts arrive as fragments. The `execute` signal aborts when that call is cancelled or the session ends; check `signal.aborted` before changing anything. Playback uses Web Audio. The short-reply toggle applies only to OpenAI. Close either client before review or switching provider.

After setupComplete, send [PCM frames](spec/audio-physics-and-turns.md). Treat serverContent inputTranscription as a sign of new speech, decode outputTranscription text, play modelTurn parts, clear playback on interrupted and finish on turnComplete. Error, goAway and socket close end the session. The adapter `geminiTools(send, execute)` calls `execute(call, signal)` and returns `{ batch(calls), cancel(ids), revoke(), close() }`. Pass toolCall.functionCalls entries shaped like `{ id, name, args }` and toolCallCancellation.ids. Each complete batch maps to the shared turns reducer. It serializes args and deduplicates IDs. Send one `{ toolResponse: { functionResponses: [{ id, name, response }] } }` for remaining results. Gemini continues automatically. Never send an OpenAI continuation on this socket.
