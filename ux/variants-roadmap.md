# Variant selector

| Situation | Pick | What still needs proof |
| --- | --- | --- |
| Existing browser workflow | Browser A, included | Capture, echo and keyboard behavior on target browsers |
| Conversation is the primary entry | Browser B, Voice-First Arrival Canvas | Prototype a quiet starting prompt, persistent task context and a separate review plane |
| Existing React Native app | iOS A, Expo WebRTC | Development build with native module, route changes, interruptions and background teardown |
| Native app with deep audio integration | iOS B, SwiftUI WebRTC | Native audio session ownership, speaker routing, accessibility and device trials |

Only Browser A ships here. Keep provider events behind an adapter and reuse the turn fixtures for each new client.

## When to stay offline

| Need | Choice |
| --- | --- |
| Network prohibited or unreliable, short commands | Require Apple on-device recognition on supported locale and hardware. Use a local command parser. |
| Dictation into an editable field | Prefer on-device speech and manual correction. Check support and permissions at runtime. |
| On-device recognition unavailable under a local-only policy | Keep typing available. Never silently switch to a network recognizer. |
| Open-ended dialogue and interruptions, with consent and budget | Choose Realtime and provide a visible disconnect control. |

On Apple platforms check on-device recognition support and require it on the request. Test in airplane mode. Verify synthesis separately if spoken feedback is needed.
