# Status

## Browser examples

[The menu](index.html) offers two layouts. The floating pill keeps the checklist visible. The arrival canvas starts with a question. Both use the same scripted session, editable draft and manual Review. Switching layouts keeps the current turn. The optional microphone check runs on a separate localhost page. Mobile designs are previews only.

The standalone checklist now uses the same pill and offline script as the menu. Muting during a pending edit cancels that edit. The arrival canvas replaces its listening ring with a muted microphone. Changing mute after an interruption no longer repeats the interruption announcement. Hosts can supply the start label and consent text. Both views show captions and manual interruption controls only when the host supports them.

The demo comes with no uptime guarantee. The fixtures are public and synthetic. Treat microphone input as sensitive. The local check runs only with consent, keeps no recording and sends no audio. The separate live checklist sends audio directly to the selected provider. Sealing locks a draft in the current tab until reload. It creates no durable record.

## Browser checks

- Chromium passed eight menu paths across both layouts, 1280×800 and 390×844, the local relay and a simulated static site under `/realtime-voice-kit/`. Four standalone checklist checks passed. No microphone was requested. The four example images were refreshed.
- The menu checks covered “Add a water break”, switching layouts during the reply, interruption, manual edits and removal, Cancel and manual seal. They checked focus on Stop, Escape, return focus, horizontal overflow, status announcements and sample text contrast. Additional layout checks covered larger text and reduced height.
- Both views accepted mock controllers with custom labels and consent text. The standalone checks covered cancelling a pending edit with Mute and returning focus after Stop, Escape, Cancel and sealing. A phone screenshot revealed that captions covered the draft and Review. The controls now have their own row. All four standalone cases passed again with a check that the added item and Review are visible before scrolling.
- Chromium rendered synthetic input through both worklets in memory at 44.1 and 48 kHz. The gate opened at 80 ms. The latest run produced 29 PCM packets at 44.1 kHz and 30 at 48 kHz, each 640 bytes. Mute and reset passed at both rates.
- The local microphone check passed at both sizes in muted Chromium with synthetic tracks. There were no network requests after loading. Capture and the optional soft tone required separate gestures. The checks covered the ten-second limit, Stop, Escape, a hidden page, page exit, device changes, denied and late permission, and a failed release followed by a successful retry.

## Session and audio

Both providers share one versioned session contract. Shared test cases live in `calibration/fixtures/`. Both adapters show only assistant captions. OpenAI input transcription is off.

A tool's write permission works once and expires when the call settles. Cancelled OpenAI replies lose their pending writes, late captions and late playback. The session releases on lost focus, a hidden page or a removed audio device. A failed microphone release stays visible and blocks Review until a retry succeeds. An unconfirmed provider end is shown separately and holds new live starts until a person allows one.

The OpenAI microphone gate runs in an AudioWorklet at the device rate, using the same sample-counted gate as Gemini. Mute, unmute, a new audio device and the end of the session drop all held audio. Gemini stops with a reason if queued audio would exceed 30 seconds. The earlier OpenAI path stays selectable with `capture: 'timer'`.

Two counters separate capture changes from conversation turns. `generation` marks capture and session changes, which also withdraw pending writes. `turn` marks new speech, interruptions and cancelled replies, which withdraw pending writes and keep held audio. In the synthetic tests the updated `timer` path no longer leaks earlier audio after a quick unmute or device change. It still fails the stalled-page budgets at both rates and the soft-opening budget at 48 kHz.

In the synthetic calibration at 44.1 and 48 kHz, the new path passes every budget on both providers. The [recorded baseline](calibration/audio/results/baseline.json) (`1f67adb7589d7aca`) fails, and both deliberately broken gates fail as required.

After review, new speech or cancellation mutes the playing WebRTC element immediately. Tests now check the element independently of session status. A beat every 10 ms and a 20 ms timeout kept echo at 0.021 RMS from opening the gate when it began 5 ms into a page freeze. Louder speech still opened it. All 80 focused checks passed, and the recorded synthetic measurements below stayed the same. More frequent timers and delayed page messages may affect power use and very quiet speech on real devices.

| Measure, worst of both rates | OpenAI before | OpenAI now | Gemini before | Gemini now |
| --- | ---: | ---: | ---: | ---: |
| Soft opening lost, p95 | 45 ms | 20 ms | 0 ms | 5 ms |
| Opening lost during a 200 ms page freeze, p95 | 145 ms | 0 ms | 0 ms | 0 ms |
| First audio, kit share, p95 | 96 ms | 96 ms | 100 ms | 100 ms |
| Interruption cutoff, simulated, p95 | 182 ms | 171 ms | 157 ms | 157 ms |
| Speaker-only windows opened, per level and rate | 0 of 120 | 0 of 120 | 0 of 120 | 0 of 120 |
| Audio from before a quick unmute or device change | leaks | none | leaks | none |
| Late effects after Stop | 0 | 0 | 0 | 0 |

## Not proven

- External user trials have not started. No live provider call or physical microphone, speaker, headset or phone test has run. Simulated hosting does not verify a deployment.
- Direct connections cannot confirm that a provider ended a session. Remote termination is `unknown` after every live session, including when the provider closes the connection.
- Gemini input transcription can arrive late. A late fragment can turn a slow, legitimate draft change into "Draft unchanged". This fails safe.
- Gemini gives no reply IDs. A transcript fragment that follows the start of its own reply is treated as trailing, so a barge-in at that point relies on the provider's interruption message.
- Focus and device removal are tested with simulated events only. Browsers that do not list audio outputs cannot report a removed headset.
- A host tool that changes the draft without `commit` is protected only if it checks its abort signal.
- Real-time audio scheduling, glitches, CPU use, physical permission prompts and hardware delay remain unverified. Firefox, Safari, VoiceOver and TalkBack still need checks. Keep the `timer` path for controlled comparison.
- Echo levels, room noise, network delay and provider turn detection in the calibration are assumptions. Echo above the playback threshold opened the gate in all 40 unscored windows on every path.
- Synthetic voices show timing and level decisions. They say nothing about intelligibility.
- A microphone with more than 20 ms of hardware delay may still deliver sound from just before a very fast mute and unmute.
- A very soft opening during a page freeze can be lost on the OpenAI path, because the gate then asks for the playback threshold.

## Checks

After the browser and audio corrections, Node 22.22.2 passed all 124 tests with no skips. The offline turn check passed. Its dry run returned an illustrative USD 0.2700 for the sample audio inputs. Neither check contacted a provider.

Run `node --test` and `node calibration/audio/run.mjs` with Node 22. A change to the audio code needs `--write`, or the recorded-results test fails. See [optional Chromium checks](README.md#optional-chromium-checks) for the browser commands.
