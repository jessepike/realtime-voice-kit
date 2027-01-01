# Audio and turn taking

Ask for one microphone channel, echo cancellation and noise suppression. Disable automatic gain so quiet speaker leakage stays quiet. Inspect the actual device settings during acoustic trials. Attach the remote track straight to a DOM audio element so browser echo cancellation can use its playback reference. Never route remote audio through the microphone graph.

One gate serves both providers. `lookahead.mjs` counts samples at whatever rate it is given, measures root mean square level over 20 ms frames and releases audio 80 ms after it arrived, from one fixed-size buffer. For WebRTC it runs in the `gate` AudioWorklet at the device rate, and the gated track goes to the peer at that rate. Nothing on that path is resampled to 16 kHz. Send only the gated track. Starting at a floor of 0.004, the gate blends 4% of each quiet closed reading, capped at 0.02, into the floor. Learning stops during playback and its tail.

| Condition | Minimum RMS | Floor multiplier | Time above threshold |
| --- | ---: | ---: | ---: |
| Quiet | 0.015 | 2.5 | 40 ms |
| Playback and the following 250 ms | 0.032 | 4.5 | 60 ms |

When playback starts, drop any speech hold so earlier speech cannot carry the reply back to the provider. A deliberate interruption reopens the gate at the playback threshold.

Use the higher of the minimum and scaled floor. The delay preserves leading sounds while the detector decides. Hold open through 950 ms below threshold to protect pauses. Ease gain up over a 10 ms time constant and down over 30 ms. These values are the control settings. Change one only with a calibration result that shows why.

The page tells the WebRTC gate when a reply starts and stops. It also sends a beat every 10 ms. After one 20 ms frame without a message, the gate uses the playback threshold in case the page froze as a reply began. The first reading can straddle the freeze. By the second reading the higher threshold applies, so a short echo delay cannot give the detector two quiet-mode readings. This costs more timer callbacks and can hide a soft opening when the page is slow.

If new speech or cancellation interrupts a playing WebRTC reply, mute the audio element immediately. Remember its prior mute setting until the interrupted buffer stops or clears, another reply starts, or the session detaches the stream. Ignore end notices tagged with an older reply's ID. An untagged end refers to the current buffer. This controls the element when the event arrives. Provider notification delays and sound already queued by the device still affect the physical cutoff.

## Dropping held audio

Mute, unmute, a new audio device and the end of the session each start a new session generation and drop everything held: the 80 ms buffer, the partial frame, the resampler remainder and packets already queued to the page. The gate also discards the next 20 ms, which may have been captured before the change. Each reset has a number. The WebRTC track stays off until the worklet confirms the newest number, and the page drops Gemini packets that carry an older one. A reset that is not confirmed within two seconds ends the session with a reason. A new audio device also clears the learned noise floor.

New speech, a provider interruption and a cancelled reply start a new turn instead. Pending draft writes are withdrawn at once and the held audio is kept, because it may be the person's current words. Dropping it on speech lost 8% of an ordinary request and 11% of an interruption in the synthetic cases.

Capture hardware with more than 20 ms of delay, such as Bluetooth, can still deliver sound from just before a mute if someone unmutes faster than that delay. Test it on real devices.

## Previous WebRTC path

Pass `capture: 'timer'` to `connect`, or add `#timer-gate` to the demo address, for the earlier path. It reads a 2048-sample analyser from a 25 ms page timer and drives a gain node behind an 80 ms delay. It stays for controlled comparison until the worklet passes in real browsers. On mute, unmute or a new device it sets the gain to zero, cancels scheduled gain changes, keeps the track off until 100 ms have passed on the audio clock and then starts the detector afresh. There is no automatic switch between them. In calibration it loses up to 145 ms of speech when the page freezes for 200 ms. No earlier audio left it after a 1 ms mute or a device change.

Use low-eagerness semantic VAD for hesitant speech. Try server VAD with tuned threshold, leading padding and silence duration for short commands in stable conditions. Allow provider interruption and automatic replies. During playback keep the microphone available for a deliberate interruption. A speech start supersedes pending tool continuations. Use playback buffer events for the speaking indicator because model generation can finish before playback.

Check soft consonants, quiet rooms, high speaker volume, headsets and interruption mid-sentence. Adjust thresholds separately from turn detection. Log aggregate timings only with consent. Synthetic results cannot establish acoustic quality.

## Calibration

Run `node calibration/audio/run.mjs`. It feeds synthetic voices, fan noise and speaker echo through the real adapters, the real worklet processors and the session contract on a virtual clock, at 44.1 and 48 kHz. The microphone, speaker, network and provider are simulated. Every result comes from samples that left the gate or reached the speaker.

| Measure | Budget | What it means |
| --- | ---: | --- |
| First audio, kit share | p95 150 ms | Time the kit adds between the end of speech and the first reply sound. The total also holds simulated provider and network delay, so it is reported and not scored. |
| Interruption cutoff | p95 300 ms | Start of a deliberate interruption to the last sound of the old reply, with simulated delays included. At least 95% must succeed. |
| Local clear | p95 100 ms | Interruption notice arriving to silence. |
| Echo rejection | 99% of at least 100 windows | One-second speaker-only windows, tail included, with no opening. Scored separately at two levels. |
| Leading loss | p95 40 ms | Audible speech missing from the front. Total lost speech must stay under 5%. |
| Hesitation | 5% premature | Replies that start inside a labeled pause of 700 or 1,300 ms. This depends mostly on the simulated provider. |
| Release | zero | Late edits, sends, sounds, open tracks or timers after Stop. |

Two broken gates, one always open and one always closed, run through the same cases and must fail. The audit in `calibration/audio/audit.mjs` works out each verdict again and rejects skipped cases.

Echo levels are assumptions about what remains after the browser's echo cancellation. The louder scored level peaks just under the playback threshold. An unscored case above the threshold opens the gate in every window on all paths, so the gate cannot replace echo cancellation.

## Gemini PCM path

The browser requests the same mono capture constraints. One AudioContext at the device's default rate handles capture and playback. The `capture` AudioWorklet resamples to 16 kHz with a box filter, runs the same gate at that rate and has a silent output. Each real-time audio message contains base64 of 640 bytes of signed little-endian PCM16 in `realtimeInput.audio.data` with mimeType `audio/pcm;rate=16000`. Closed gates send silence. Mute disables the track, sends audioStreamEnd, then sends one silent frame every 30 seconds to stay inside Gemini's 120-second idle close. The three-minute idle and five-minute session limits still apply.

Decode serverContent.modelTurn.parts inline PCM as mono 24 kHz little-endian samples. Schedule buffer sources consecutively and let the context resample them. Speaking holds for 250 ms across gaps between chunks. On interrupted, stop queued playback immediately. Replies arrive faster than they play, so at most 30 seconds may wait unplayed. The chunk that would pass that ends the session with “Reply audio fell too far behind”. The PCM transport relies on browser capture echo cancellation and the speaker threshold. It lacks the direct WebRTC playback reference. Test echo, scheduling, resampling and interruption on actual hardware. A 30-second connection timeout, a 15-second tool timeout, a socket backlog limit and the shared idle and session limits close stalled sessions.
