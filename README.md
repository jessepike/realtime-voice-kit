# Realtime voice kit

[Explore the visual menu](https://jessepike.github.io/realtime-voice-kit/). Choose OpenAI Realtime (ChatGPT) over WebRTC or Gemini Live (Google) over a constrained WebSocket. Both use a Node 22 relay. API access and billing are separate from consumer chat subscriptions.

The published site runs offline previews only. Live voice runs only through the local relay below and still awaits acceptance tests against the live providers. Never put a provider key in static files.

![Five interface choices](./assets/menu-desktop.png)

| Floating pill | Arrival canvas |
| --- | --- |
| ![Checklist and voice controls](./assets/browser-a-pill.png) | ![Interactive horizon and orb](./assets/browser-b-arrival.png) |

![Expo, native and offline speech previews](./assets/ios-variants.png)

## Current models

| Use | Model ID |
| --- | --- |
| OpenAI Realtime over WebRTC (default) | `gpt-realtime-2.1` |
| Lower-cost OpenAI option | `gpt-realtime-2.1-mini` |
| OpenAI input transcription | `gpt-transcribe` |
| OpenAI full-duplex audio with video (not used by this kit) | `gpt-live-1.2` |
| Gemini Live on `v1beta` (default) | `gemini-live-1` |
| Gemini full-duplex audio with vision, via Live Interactions (not used by this kit) | `gemini-live-duplex-1` |

Model IDs were checked on December 31, 2026. Input transcription is billed separately from the voice model. OpenAI listed `gpt-transcribe` at about $0.0045 per minute on that date. Budget for transcription as well as tokens, and check current prices.

Not yet proven live: `gpt-transcribe` transcribes each committed turn, which suits the semantic turn detection this kit relies on. OpenAI's transcription guide says that committed-turn workflow requires a WebSocket connection, while this kit's session runs over WebRTC, so we do not know whether it will be accepted. If OpenAI rejects the session at your first live trial, set `audio.input.transcription` to `null` in `relay/node/relay.mjs`. Voice and tools keep working, without captions of your own speech.

## Five-minute start

With Node 22, clone the repository and run these commands.

```sh
git clone https://github.com/jessepike/realtime-voice-kit.git
cd realtime-voice-kit
node --test
node calibration/check.mjs --dry-run
node relay/node/server.mjs
```

Open [the menu](http://localhost:8787) and choose [the full demo](http://localhost:8787/browser/variant-a-pill/) in a current WebRTC browser on the same machine. Use the literal localhost address. The host check rejects `127.0.0.1:8787`. Type an item, tick a box and review the list. Cancel to continue editing. Sealing locks this tab's draft until reload. The demo has no persistent storage.

Select **Preview simulated voice offline** to see the pill and captions without a key or microphone. The simulation adds a sample water break within five seconds. Stop the preview, remove any unwanted row and select Review draft to try the manual seal. Review also stops an active preview.

For live voice, stop the server and supply only the provider key you need. Choose the matching provider in the checklist. For Gemini Live, substitute GEMINI_API_KEY for OPENAI_API_KEY in either command below. The Gemini adapter targets v1beta. Read [the signaling notes](spec/protocol-and-relay.md) before a paid trial. Set project spending controls first. In Bash, this reads the key without putting it in shell history.

```bash
read -rs -p 'Project key: ' key
OPENAI_API_KEY="$key" node relay/node/server.mjs
unset key
```

For macOS zsh or another POSIX shell, run this in a terminal. The subshell restores terminal settings on exit.

```sh
(
  saved=$(stty -g) || exit 1
  trap 'stty "$saved"' EXIT
  trap 'exit 1' INT TERM HUP
  printf 'Project key: '
  stty -echo || exit 1
  IFS= read -r key || exit 1
  stty "$saved"
  printf '\n'
  OPENAI_API_KEY="$key" node relay/node/server.mjs
)
```

Reload, select the microphone and grant access. Try “Add a water break.” Open CC for captions and shorter replies. Stop or press Escape to disconnect. Use fictional details. Audio goes to the selected provider and input transcription may add charges. Local starts are limited to three per UTC day per running process. Restarting clears that counter.

## How the pieces fit

For Gemini, the relay issues a single-use credential and the browser streams PCM directly to Google. For OpenAI, the [browser](browser/variant-a-pill/index.html) posts an offer to the [relay](relay/node/relay.mjs). The relay chooses the session and returns an answer. Audio and events then travel directly between browser and provider. The only tool appends draft text. Review closes voice before showing a manual decision.

| Choose | Availability |
| --- | --- |
| Browser A, floating controls | Included. Best for an existing workspace. |
| Browser B, voice-first arrival | Planned for a conversation-led home screen. |
| iOS A, Expo with WebRTC | Planned for React Native apps. |
| iOS B, SwiftUI with WebRTC | Planned for native apps. |
| Apple on-device speech | Alternative for offline commands on supported devices. |

Start integration with [the agent spec](AGENT-SPEC.md). See [variant choices](ux/variants-roadmap.md) for later work. This release covers the browser path and shared contracts. Mobile capture, a dedicated arrival canvas and other providers need their own implementation and device tests.

## Calibration

Run `node calibration/check.mjs` to replay synthetic events on loopback. Use `node calibration/check.mjs --dry-run 5000 2000 30 60` for an illustrative estimate. Arguments are input tokens, output tokens, then their respective prices per million in USD. Replace the sample rates with your [current rates](https://openai.com/api/pricing/). This excludes text, caching adjustments, transcription and other services.

Only after authorizing live usage, run `node calibration/check.mjs --live --key-file "$KEY_FILE"` with a protected single-line key file outside the checkout. The OpenAI-only probe mints and discards one temporary credential. It does not open a microphone or measure audio quality. It ignores environment keys and rejects environment file names.

Keep the local server on loopback. Read the [hosting requirements](spec/protocol-and-relay.md) before connecting an app. A local test pass gives no evidence of production access control or acoustic performance.
