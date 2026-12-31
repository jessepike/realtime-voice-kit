# Adding live voice

Start with the [variant selector](ux/variants-roadmap.md). Choose the browser pill for a web app with an existing task. Keep the host usable without a microphone or a provider account.

1. Map the existing draft, the smallest reversible change, and every action that requires consent. Bind one allowlisted draft tool to the same reducer as manual entry. Render its result as text and preserve focus.
2. Mount the [controls](ux/browser-floating-pill.md) once. Wire the [relay](spec/protocol-and-relay.md) behind existing authentication and an atomic daily counter. Keep the master credential on the server.
3. Preserve the [audio path](spec/audio-physics-and-turns.md). Use mono capture, echo cancellation, noise suppression, no automatic gain and an outbound gate. Leave remote playback on a DOM audio element.
4. Apply the [turn and approval rules](spec/tools-cost-and-trust.md). Treat tool arguments as untrusted. Never give voice a signing action. Stop capture and invalidate callbacks before opening review.

## Completion evidence

- [ ] Offline tests pass with no credentials. Invalid input, duplicate calls, interruption, timeout and exhausted quota are exercised.
- [ ] Inspect desktop and narrow layouts with keyboard navigation and motion disabled. Check Stop, permission denial, cancel and explicit confirmation.
- [ ] With separate consent, check real speakers and headphones, soft opening words, interruptions, mic release and actual usage against the budget.
- [ ] Before exposure, verify identity, concurrent reservations, revocation, body logging settings and the approval boundary independently. Record what remains untested.

## Models

Use `gpt-realtime-2.1` (or `gpt-realtime-2.1-mini` to spend less) with `gpt-transcribe` for OpenAI, and `gemini-live-1` on `v1beta` for Gemini. The full-duplex models `gpt-live-1.2` and `gemini-live-duplex-1` are outside this kit. See [current models](README.md#current-models).

## Integration contracts

### Server

Import `createRelay({ authenticate, claimStart, key = process.env.OPENAI_API_KEY, session = session(), upstream = fetch, timeout = 20000 } = {})` from `relay/node/relay.mjs`. It returns an async Web Request → Response handler. The default session comes from the module's exported checklist factory. Supply a trusted complete Realtime session object to replace it. Keep the master key and session policy on the server. The timeout is in milliseconds. Use a fetch-compatible upstream for offline tests.

- `authenticate(request, signal)` returns a nonempty identity string or null, directly or by promise.
- `claimStart({ identity, day, signal })` returns true after reserving a start or false at the cap. The UTC day uses YYYY-MM-DD. Both hooks must honor abort and fail closed.
- POST an audio SDP offer to `/api/calls` for an SDP answer or an empty JSON object to `/api/client_secrets` for `{ value, expires_at }`. See the protocol for errors and hosting.

### Browser

Import `connect({ audio, status, transcript, execute, ended, endpoint = '/api/calls' })` from `browser/variant-a-pill/voice.mjs`. Call it from a user gesture with a mounted autoplay, inline audio element. It starts asynchronously and immediately returns `{ stop(reason = ''), mute(), brief(value) }`. Stop is idempotent. Mute toggles capture and brief selects 256 or 1024 reply tokens. Use an SDP endpoint that accepts the host session.

- `status(label)` receives Connecting, Listening, Thinking, Checking, Speaking or Muted. `ended(reason)` receives an empty string for manual stop or a short explanation after teardown.
- `transcript(who, words, partial)` receives You or Assistant and text. OpenAI sends completed turns. Gemini sends fragments with `partial` true and calls `transcript()` with no arguments at a turn boundary. `captions(log, create)` from logic.mjs joins them. Render as text only.
- `execute(call, signal)` accepts a function call and returns a JSON-safe result or promise. Respect cancellation. The demo accepts `{ type: "function_call", call_id: "1", name: "add_item", arguments: '{"text":"Map"}' }` and returns `{ added: true }` or `{ error: "Draft unchanged" }`.

### Pure logic

Import `turns(send, execute)` and `gate()` from `browser/variant-a-pill/logic.mjs`. Create fresh instances per connection.

- `turns` returns boolean getters `active` and `busy`, async `event(message)`, `update(sessionFields)` and `close()`. Pass decoded events such as `{ type: "response.created" }`, `{ type: "input_audio_buffer.speech_started" }` and `{ type: "response.done", response: { id, status: "completed", output: [call] } }`. The pure executor receives just the call. The browser wrapper supplies the abort signal.
- `send(event)` receives plain objects. Serialize once on an open channel. Tool results use `{ type: "conversation.item.create", item: { type: "function_call_output", call_id, output } }` where output is JSON text. A continuation uses `{ type: "response.create" }`. Updates use `{ type: "session.update", session: { type: "realtime", ...sessionFields } }`. Close suppresses later results.
- `gate()` returns `(rms, now, speaking, stopped = -Infinity, muted = false) => boolean`. Use normalized microphone RMS and monotonic millisecond timestamps for now and last playback stop. True opens the outbound gain.

## Gemini Live integration

Pass `geminiKey = process.env.GEMINI_API_KEY` as an additional optional property of createRelay. OpenAI configuration stays independent. Use the same claimStart counter for both. See [signaling](spec/protocol-and-relay.md) for the exact token and socket URLs, API version caveat and the fixed setup.

Import `connectGemini({ status, transcript, execute, ended, endpoint = '/api/gemini/token' })` from `browser/variant-a-pill/gemini.mjs`. It returns `{ stop(reason = ''), mute() }` immediately. The callback contracts match connect except that transcripts arrive as fragments. The `execute` signal aborts when that call is cancelled or the session ends; check `signal.aborted` before changing anything. Playback uses Web Audio. The short-reply toggle applies only to OpenAI. Close either client before review or switching provider.

After setupComplete, send [PCM frames](spec/audio-physics-and-turns.md). Decode serverContent inputTranscription and outputTranscription text, play modelTurn parts, clear playback on interrupted and finish on turnComplete. Error, goAway and socket close end the session. The adapter `geminiTools(send, execute)` calls `execute(call, signal)` and returns `{ batch(calls), cancel(ids), close() }`. Pass toolCall.functionCalls entries shaped like `{ id, name, args }` and toolCallCancellation.ids. Each complete batch maps to the shared turns reducer. It serializes args and deduplicates IDs. Send one `{ toolResponse: { functionResponses: [{ id, name, response }] } }` for remaining results. Gemini continues automatically. Never send an OpenAI continuation on this socket.
