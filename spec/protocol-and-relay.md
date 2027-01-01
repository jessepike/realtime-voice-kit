# Signaling and privacy

The primary adapter uses [OpenAI Realtime GA WebRTC](https://developers.openai.com/api/docs/guides/realtime-webrtc). Choose one path per start.

1. In the included path the browser creates a peer, adds the gated track and opens the ordered events channel. It sets a local offer and posts raw SDP to `/api/calls` as `application/sdp`. The relay submits multipart fields `sdp` and `session` to the provider's `/v1/realtime/calls`. Install the answer as the remote description.
2. Alternatively, POST an empty JSON object to `/api/client_secrets` as `application/json`. The relay posts its fixed session to `/v1/realtime/client_secrets` and returns only value and expiry. Keep the temporary value in memory. Use it as a bearer credential to POST raw SDP directly to the provider's calls endpoint. Adjust the host's connection policy for that origin. Discard the value immediately. Expiry limits new use and does not terminate an open call.

Both paths reject queries, compressed input and bodies over 64 KiB. SDP must contain one audio section and at most one data section. The relay checks structure. The peer validates negotiation. Empty errors distinguish invalid input (400), authentication failure (401), exhausted starts (429) and unavailable service (503). No retries occur automatically.

## Models

The default session uses `gpt-realtime-2.1` (lower cost: `gpt-realtime-2.1-mini`) with `audio.input.transcription` set to `null` and `max_output_tokens` 1024, or 256 for short replies. The higher limits leave room for reasoning tokens so a tool call is not cut off as incomplete. Input transcription is off because the transcription model checked for this kit is documented for WebSocket sessions and this path is WebRTC. Captions show the assistant only. `gpt-live-1.2` covers full-duplex audio with video and is not used here.

## Local health check

The local server answers `GET /api/health` with `{ "ok": true, "providers": { "openai": false, "gemini": false } }`, where each flag says only whether a key is set. The demo keeps live controls disabled until this succeeds, so static hosting never asks for the microphone.

## Host integration

For a [Vercel Node function](https://vercel.com/docs/functions/runtimes/node-js), use a Web Standard entry point, route both paths to it and preserve the original pathname. The default export in the development server refuses all starts. A host entry point can use this pattern with its own access module.

```js
import { createRelay } from '../relay/node/relay.mjs'
import { authenticate, claimStart } from '../access.mjs'
export default { fetch: createRelay({ authenticate, claimStart }) }
```

Pass a trusted session object as the optional `session` property to replace the default checklist configuration. Both routes accept an optional UTF-8 charset. Set the browser’s `endpoint` to the SDP route.

Authenticate the existing app session, enforce origin and CSRF checks, and return a stable nonempty identity string or null. Reserve once per identity and UTC day using an atomic durable store. Return true only after a verified reservation, false for exhaustion and throw on uncertainty. Honor the supplied abort signal in both hooks. The relay sets a 20-second deadline. Count ambiguous attempts and provider failures. Test contention across instances. Rate-limit traffic separately.

The server sees credentials and potentially sensitive network addresses in SDP. Disable request bodies, authorization headers and provider responses in traces, analytics and error reports. Media and transcripts bypass this relay. Provider retention and platform metadata require their own review. Origin checks in the loopback demo provide no deployed user authentication.


## Gemini Live adapter

Browser A posts exactly `{}` as JSON to `/api/gemini/token`. The same authentication, UTC start reservation, 64 KiB body limit and deadline apply across providers. The host sets `geminiKey` or the server-only GEMINI_API_KEY. The helper `mintGemini({ key, upstream, signal, read })` receives the trimmed key, fetch implementation, abort signal and bounded body reader. It posts to `https://generativelanguage.googleapis.com/v1beta/auth_tokens` with the key in the x-goog-api-key header. The fixed setup selects models/gemini-live-1, audio output, input and output transcription and the draft tool. One use, a 60-second start window and a five-minute expiry are requested.

The relay projects the credential name and bound setup as `{ token, setup }`. Reject invalid names and key reflection. The client opens `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained` with the encoded token in access_token. Never log the socket URL. Allow only that provider origin in connect-src. Send `{ setup }` once and wait for setupComplete before transmitting. There is no automatic reconnect or provider fallback.

The [Google token guide](https://ai.google.dev/gemini-api/docs/ephemeral-tokens) describes v1beta, which both endpoints use. Google also offers WebRTC through its Live Interactions API, including `gemini-live-duplex-1` for overlapping audio and vision. Google's `js-genai` SDK source still carries a warning that ephemeral tokens are supported only on v1alpha, which disagrees with the token guide. The kit stays on v1beta `auth_tokens` and `BidiGenerateContentConstrained`, and only a live trial can settle it. This kit's Gemini adapter uses the constrained WebSocket and PCM path. Mocked exchanges do not prove provider acceptance, so verify the model, token response and socket together before enabling live use.
