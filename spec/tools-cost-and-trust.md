# Tool calls, cost and approval

Read function calls only from the output of a completed response.done. Ignore partial arguments, cancelled turns and unsuccessful responses. Reserve every new call ID before awaiting work. Execute in order and submit one function output per ID. Request one continuation after the batch unless interrupted, stopped or superseded. Coalesce pending session.update changes while a response or tool is active. The short-reply switch demonstrates this with the output limit.

The demo accepts one short text field and appends a text node without navigation. A production write needs authenticated server authorization, schema validation, durable idempotency and a read-back receipt before claiming success. Never interpret model text as HTML or tool authority.

## Cost controls

The session rolls context by retaining 80% when truncation is needed. Keep authoritative draft state outside the conversation. Captions are a separate 24-entry memory buffer erased on stop. Replies are limited to 1024 tokens or 256 in short mode, including reasoning tokens. Input transcription is billed separately. A missing response returns the UI to listening after 15 seconds, or closes a stalled active reply. Each tool has its own 15-second deadline. A continuation starts a fresh reply deadline even during playback. Connection setup has 30 seconds and a disconnected peer has five seconds to recover.

Stop after three idle minutes, one minute hidden, five minutes total, page exit or manual Stop. Browser timers can be suspended. Start reservations do not bound concurrent calls, credential reuse or total spend. Use provider controls and monitor usage independently. A client can change session settings. Require server-side session control for enforceable duration or policy limits.

## Companion Leaves the Room

Only a manual action opens review. Disable the trigger, invalidate the session, abort signaling, stop tracks and playback, clear captions and close the channel and peer. Then construct a fresh text snapshot and open a monochrome modal dialog. Keep Cancel first and support Escape. Never resume by default. No tool may open, approve or dismiss the seal.

This sample locks the visible list in memory. For consequential decisions bind the exact version and action to a separate authenticated confirmation, reject stale snapshots and verify the resulting record. A dialog alone cannot enforce that boundary.
