# Realtime voice kit

Try “Add a water break” in the [browser menu](./index.html). The floating pill keeps the checklist in view. The arrival canvas opens with a question. Both use one scripted conversation and one draft. You can switch layouts during the reply without adding the item twice.

The menu runs without a microphone, provider account or API charges. The provider selector changes the starter prompt. Static hosting offers simulations only. The local server adds an optional microphone check and a separate checklist for live trials.

![Browser layouts and mobile designs](./assets/menu-desktop.png)

| Floating pill | Arrival canvas |
| --- | --- |
| ![Checklist and voice controls](./assets/browser-a-pill.png) | ![Interactive horizon and orb](./assets/browser-b-arrival.png) |

![Expo, native and offline speech previews](./assets/ios-variants.png)

## Current models

| Use | Model ID |
| --- | --- |
| OpenAI Realtime over WebRTC (default) | `gpt-realtime-2.1` |
| Lower-cost OpenAI option | `gpt-realtime-2.1-mini` |
| OpenAI full-duplex audio with video (not used by this kit) | `gpt-live-1.2` |
| Gemini Live on `v1beta` (default) | `gemini-live-1` |
| Gemini full-duplex audio with vision, via Live Interactions (not used by this kit) | `gemini-live-duplex-1` |

Model IDs were checked on December 31, 2026. Check current prices before a trial.

Captions are assistant captions on both providers. The OpenAI session sets `audio.input.transcription` to `null`, because the transcription model checked for this kit is documented for WebSocket sessions and the kit connects over WebRTC. Gemini still returns input transcription, which the adapter uses only as a sign of new speech and never displays. Neither live path has been tried against the provider.

## Five-minute start

From a copy of the repository, use Node 22 to run the checks and start the local server.

```sh
node --test
node calibration/check.mjs
node calibration/check.mjs --dry-run
node relay/node/server.mjs
```

Open [the menu](http://localhost:8787) on the same machine. Use the literal localhost address. The host check rejects `127.0.0.1:8787`.

1. Choose **Floating pill** or **Arrival canvas** and select **Try a conversation**. Open **CC** for assistant captions.
2. While the scripted reply is speaking, switch layouts and select **Interrupt**. The water break stays in the draft. Edit or remove it, or type another item.
3. Select **Review draft**. This stops voice first. **Cancel** returns to editing with voice off. Only **Seal draft** locks the list, and only until reload. Nothing is saved.

Use **Show parts** to see who owns each control. **See how it fits** opens the timeline, keyboard behavior and sample code.

## Optional local microphone check

Open [Microphone check](http://localhost:8787/mic-check) on the local server. Only **Start check** requests permission. Stay quiet for two seconds, then speak. The meter estimates the room floor, the rise above it and possible clipping. Select **Play soft tone** separately if you want to estimate speaker leakage. Keep the volume low and stay quiet during the tone.

The page uses one microphone stream. It saves nothing and makes no network requests during the check. It releases the microphone after ten seconds of access, on **Stop** or Escape, when the page hides or closes, or when the device list changes. Look for **Microphone released**. If release fails, try **Stop** again or close the tab. If permission is denied, the menu still works. Room noise and device processing affect the estimates. This check cannot verify echo cancellation or provider latency.

## Live checklist

Open the [standalone checklist](http://localhost:8787/browser/variant-a-pill/) in a current WebRTC browser. **Preview simulated voice offline** runs the same script as the menu without a key. Mute during Checking cancels the pending edit. Interrupt during Speaking leaves the new row in place. Live calls require separate API access and billing. Never put provider keys in static files.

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

Reload, select the microphone and grant access. Try “Add a water break.” Open CC for assistant captions. OpenAI also offers shorter replies. Stop or press Escape to disconnect. Local microphone release does not confirm the provider ended the session. Check usage before allowing another live start. Use fictional details. Audio goes to the selected provider. Local starts are limited to three per UTC day per running process. Restarting clears that counter.

## How the pieces fit

For Gemini, the relay issues a single-use credential and the browser streams PCM directly to Google. For OpenAI, the [browser](browser/variant-a-pill/index.html) posts an offer to the [relay](relay/node/relay.mjs). The relay chooses the session and returns an answer. Audio and events then travel directly between browser and provider. The only tool appends draft text. Review closes voice before showing a manual decision.

| Choose | Availability |
| --- | --- |
| Browser A, floating pill | The menu and standalone checklist use `<voice-pill>`. The checklist also supports live adapters. |
| Browser B, arrival canvas | Runnable simulation with `<voice-arrival>`. |
| Expo, SwiftUI and Apple on-device speech | Design previews only. |
| Android | Planned. No installable sample. |

See [how to bind both views](AGENT-SPEC.md#browser-views) and [variant choices](ux/variants-roadmap.md). The browser components and session use no runtime packages.

## Calibration

Run `node calibration/check.mjs` to replay synthetic events on loopback. Use `node calibration/check.mjs --dry-run 5000 2000 30 60` for an illustrative estimate. Arguments are input tokens, output tokens, then their respective prices per million in USD. Replace the sample rates with your [current rates](https://openai.com/api/pricing/). This excludes text, caching adjustments and other services.

Run `node calibration/audio/run.mjs` for the audio calibration. It takes about ten seconds and uses no microphone, key or network. It prints a verdict for each microphone path, including two deliberately broken gates that must fail. Add `--write` to record the result in `calibration/audio/results/`. To measure another checkout with the same cases, add `--source FOLDER --label NAME`. The [recorded baseline](calibration/audio/results/baseline.json) identifies the earlier audio code by its fingerprint, `1f67adb7589d7aca`. The [audio notes](spec/audio-physics-and-turns.md) explain each measure and what stays unknown.

Only after authorizing live usage, run `node calibration/check.mjs --live --key-file "$KEY_FILE"` with a protected single-line key file outside the checkout. The OpenAI-only probe mints and discards one temporary credential. It does not open a microphone or measure audio quality. It ignores environment keys and rejects environment file names.

Keep the local server on loopback. Read the [hosting requirements](spec/protocol-and-relay.md) before connecting an app. A local test pass gives no evidence of production access control or acoustic performance.

## Optional Chromium checks

With Python Playwright, Chromium and Node 22 available, run these from the repository root. The first two commands start their own temporary local server. The last uses the demo server running on localhost port 8787. All use synthetic inputs and muted playback.

```sh
python3 calibration/browser-check.py --menu
python3 calibration/browser-check.py --worklets
python3 relay/node/mic-check-browser.py
```

The menu check covers the relay and a simulated static site under `/realtime-voice-kit/`. To replace the four example images, use `python3 calibration/browser-check.py --screenshots` in place of the menu command. The worklet check renders audio in memory. The microphone check substitutes generated tracks and tests permission handling, cleanup and network silence.
