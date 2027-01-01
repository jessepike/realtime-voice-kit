export const micPage = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Microphone check · Voice kit</title>
  <link rel="icon" href="data:,">
  <link rel="stylesheet" href="/mic-check/style.css">
  <script type="module" src="/mic-check/check.mjs"></script>
</head>
<body>
  <header class="topbar"><a href="/">← Voice kit</a><span>On this device only</span></header>
  <main class="shell">
    <section class="hero" aria-labelledby="title">
      <svg viewBox="0 0 80 80" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round">
        <circle cx="40" cy="40" r="38" stroke-width="1" opacity=".26"/>
        <rect x="32" y="18" width="16" height="29" rx="8"/>
        <path d="M25 39a15 15 0 0 0 30 0M40 54v8M34 62h12M18 35v7M62 35v7"/>
      </svg>
      <h1 id="title">Microphone check</h1>
      <p>This page uses your microphone for 10 seconds. It saves nothing and sends no audio. You can stop at any time.</p>
      <div class="actions">
        <button id="start" disabled>Start check</button>
        <button id="stop" hidden>Stop</button>
        <strong id="status" role="status">Microphone off</strong>
      </div>
      <p id="guide">Stay quiet for two seconds, then say a few words.</p>
      <noscript>Enable JavaScript to start the check.</noscript>
    </section>
    <section class="readings" aria-labelledby="level">
      <div class="row"><h2 id="level">Input level</h2><span id="time"></span></div>
      <meter id="meter" aria-labelledby="level" min="-80" max="0" value="-80"></meter>
      <dl>
        <div><dt>Room floor</dt><dd id="floor">—</dd></div>
        <div><dt>Voice above floor</dt><dd id="voice">—</dd></div>
        <div><dt>Clipping</dt><dd id="clip">—</dd></div>
      </dl>
    </section>
    <section aria-labelledby="speaker">
      <h2 id="speaker">Speaker check</h2>
      <p>Optional. Once the room is measured, stay quiet and play a short, soft tone at low volume.</p>
      <button id="tone" disabled>Play soft tone</button>
      <p id="estimate" role="status"></p>
      <details>
        <summary>How to read the estimates</summary>
        <p>The room floor is the typical input level in the first two seconds, in decibels below the digital limit (dBFS). Voice shows the largest rise after that. Other sounds may raise it too. If the signal clips, try moving back.</p>
        <p>Speaker leakage is estimated from the rise during the tone. Nearby sounds and microphone processing affect it. This check cannot verify echo cancellation or provider delay.</p>
      </details>
    </section>
  </main>
</body>
</html>`
