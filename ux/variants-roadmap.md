# Variant selector

| Situation | Pick | What still needs proof |
| --- | --- | --- |
| Existing browser workflow | Browser A, included | Capture, echo and keyboard behavior on target browsers |
| Conversation is the primary entry | Browser B, included | Check the prompt, reach and timing on a real phone |
| Existing React Native app | iOS A, Expo WebRTC | Development build with native module, route changes, interruptions and background teardown |
| Native app with deep audio integration | iOS B, SwiftUI WebRTC | Native audio session ownership, speaker routing, accessibility and device trials |

Both browser layouts run the same offline exercise in [the menu](../index.html). The [standalone checklist](../browser/variant-a-pill/index.html) also has an optional live path through a local relay. Phone layouts are design previews. Keep provider events behind an adapter and reuse the turn fixtures for each new client.

## Browser views

Start with the floating pill when someone is already editing a list. The small trigger leaves room for the next manual change. Start with arrival when someone needs a question to get going. Its horizon and prompt take more room above the list. In the menu the switch changes just the view. Separate demos would make it harder to compare layouts halfway through a reply.

Load [the stylesheet](../browser/components/views.css) and [the component module](../browser/components/views.mjs). Assign the same controller to the `controller` property of `<voice-pill>` and `<voice-arrival>`. Set the latter's `question` attribute before mounting it. Keep one view visible. The views own their buttons and unsubscribe when removed. The host owns the list, keyboard shortcuts, focus, announcements, manual review and the session lifetime. It calls `stop()` before removing the last owner.

The menu and standalone preview share one [scripted controller](../showcase/walk.mjs). The [standalone host](../browser/variant-a-pill/app.mjs) also shows how to bind the same controls to a live session. Follow the [controller interface](../AGENT-SPEC.md#browser-views) to set consent text, name the start button and offer only supported actions. The host checks the local release returned by `review()` before opening a dialog.

The arrival canvas shows a microphone inside a blue ring while listening. A waveform replaces it during playback. Mute changes the ring to gray and crosses out the microphone, even when a reply continues. Unmute restores the current state.

The script pauses if muted before the request finishes. Muting during a pending edit cancels that change. An interruption during the reply leaves the committed row in the list. Review stops the simulation even when a typed change still needs attention. Save or cancel that edit before sealing. Closing Review never resumes voice.

## When to stay offline

| Need | Choice |
| --- | --- |
| Network prohibited or unreliable, short commands | Require Apple on-device recognition on supported locale and hardware. Use a local command parser. |
| Dictation into an editable field | Prefer on-device speech and manual correction. Check support and permissions at runtime. |
| On-device recognition unavailable under a local-only policy | Keep typing available. Never silently switch to a network recognizer. |
| Open-ended dialogue and interruptions, with consent and budget | Choose Realtime and provide a visible disconnect control. |

On Apple platforms check on-device recognition support and require it on the request. Test in airplane mode. Verify synthesis separately if spoken feedback is needed.
