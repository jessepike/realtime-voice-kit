# Audio and turn taking

Ask for one microphone channel, echo cancellation and noise suppression. Disable automatic gain so quiet speaker leakage stays quiet. Inspect the actual device settings during acoustic trials. Attach the remote track straight to a DOM audio element so browser echo cancellation can use its playback reference. Never route remote audio through the microphone graph.

Split capture into a 2048-sample analyser and an 80 ms delay feeding a gain node and media destination. Send only the destination track. Sample root mean square amplitude every 25 ms. At 48 kHz each window covers 42.7 ms, overlapping the preceding sample window under normal scheduling. Schedule gain changes only on open and close edges. Starting at a floor of 0.004, blend 4% of each quiet closed reading, capped at 0.02, into the floor. Freeze learning during playback and its tail.

| Condition | Minimum RMS | Floor multiplier | Consecutive readings |
| --- | ---: | ---: | ---: |
| Quiet | 0.015 | 2.5 | 2 |
| Playback and the following 250 ms | 0.032 | 4.5 | 3 |

When playback starts, drop any speech hold so earlier speech cannot carry the reply back to the provider. A deliberate interruption reopens the gate at the playback threshold.

Use the higher of the minimum and scaled floor. The delay preserves leading sounds while the detector decides. Hold open through 950 ms below threshold to protect pauses. Ease gain up over a 10 ms time constant and down over 30 ms. Mute disables both tracks immediately. Stop closes the graph and releases capture. Main-thread stalls and background timer throttling can affect these timings.

Use low-eagerness semantic VAD for hesitant speech. Try server VAD with tuned threshold, leading padding and silence duration for short commands in stable conditions. Allow provider interruption and automatic replies. During playback keep the microphone available for a deliberate interruption. A speech start supersedes pending tool continuations. Use playback buffer events for the speaking indicator because model generation can finish before playback.

Check soft consonants, quiet rooms, high speaker volume, headsets and interruption mid-sentence. Adjust thresholds separately from turn detection. Log aggregate timings only with consent. A synthetic event replay cannot establish acoustic quality.

## Gemini PCM path

The browser requests the same mono capture constraints. One AudioContext at the device's default rate handles capture and playback; the AudioWorklet resamples capture to 16 kHz with a box filter and has a silent output. The encoder holds four 320-sample frames for 80 ms and measures each 20 ms input frame. It uses the shared adaptive thresholds and clears queued speech and hangover when playback begins or mute engages. Each real-time audio message contains base64 of 640 bytes of signed little-endian PCM16 in `realtimeInput.audio.data` with mimeType `audio/pcm;rate=16000`. Closed gates send silence. Mute disables the track, sends audioStreamEnd, then sends one silent frame every 30 seconds to stay inside Gemini's 120-second idle close. The three-minute idle and five-minute session limits still apply.

Decode serverContent.modelTurn.parts inline PCM as mono 24 kHz little-endian samples. Schedule buffer sources consecutively and let the context resample them. Speaking holds for 250 ms across gaps between chunks. On interrupted, stop queued playback immediately. The PCM transport relies on browser capture echo cancellation and the speaker threshold. It lacks the direct WebRTC playback reference. Test echo, scheduling, resampling and interruption on actual hardware. A 30-second connection timeout, a 15-second tool timeout, a socket backlog limit and the shared idle, hidden-tab and session limits close stalled sessions.
