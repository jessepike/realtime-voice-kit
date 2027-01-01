"""Optional local proof. Run with Python Playwright and Chromium against the local demo.
Usage: python3 relay/node/mic-check-browser.py [port]
"""
import sys
from playwright.sync_api import sync_playwright

origin = 'http://localhost:' + str(int(sys.argv[1]) if len(sys.argv) > 1 else 8787)
# Use real Web Audio nodes, synthetic tracks and a virtual clock. Never call a hardware input.
fake = """
window.proof = {requests: 0, tones: 0, mode: 'grant', tracks: []}
const oscillator = AudioContext.prototype.createOscillator
AudioContext.prototype.createOscillator = function () {
  proof.tones++
  return oscillator.call(this)
}
navigator.mediaDevices.getUserMedia = async () => {
  proof.requests++
  if (proof.mode === 'deny') throw new DOMException('Blocked', 'NotAllowedError')
  if (proof.mode === 'wait') await new Promise(resolve => { proof.grant = resolve })
  const source = proof.source ??= new AudioContext()
  const stream = source.createMediaStreamDestination().stream
  const track = stream.getTracks()[0]
  proof.tracks.push(track)
  if (proof.mode === 'retry') {
    const release = track.stop.bind(track)
    track.stop = () => { track.stop = release }
  }
  return stream
}
"""

def exercise(browser, width, height):
    page = browser.new_page(viewport={'width': width, 'height': height}, color_scheme='dark')
    page.set_default_timeout(3000)
    page.clock.install()
    page.add_init_script(fake)
    errors, requests = [], []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.on('console', lambda msg: errors.append(msg.text) if msg.type == 'error' else None)
    page.on('request', lambda req: requests.append(req.url))
    page.route('**/*', lambda route: route.continue_() if route.request.url.startswith(origin + '/') else route.abort())
    response = page.goto(origin + '/mic-check', wait_until='networkidle')
    assert "connect-src 'none'" in response.headers['content-security-policy']
    assert sorted(requests) == [origin + '/mic-check' + path for path in ['', '/check.mjs', '/style.css']], requests
    requests.clear()
    status = page.locator('#status')
    start, stop, tone = [page.locator('#' + key) for key in ('start', 'stop', 'tone')]
    fits = 'document.documentElement.scrollWidth <= innerWidth'
    assert page.evaluate(fits)
    assert page.evaluate('getComputedStyle(document.documentElement).colorScheme') == 'light'
    assert page.evaluate('proof.requests === 0 && proof.tones === 0')
    assert tone.is_disabled()
    page.evaluate("document.getElementById('start').click()")
    assert page.evaluate('proof.requests === 0')

    def released():
        assert status.text_content() == 'Microphone released', status.text_content()
        assert page.evaluate("proof.tracks.every(t => t.readyState === 'ended')")
        assert start.evaluate('el => el === document.activeElement')
        assert tone.is_disabled()
        assert page.evaluate(fits)

    start.click()
    assert stop.evaluate('el => el === document.activeElement')
    assert page.evaluate('proof.requests === 1 && proof.tones === 0')
    assert tone.is_disabled()
    page.clock.run_for(2200)
    assert status.text_content() == 'Speak now', status.text_content()
    assert page.locator('#floor').text_content().endswith('dBFS')
    assert page.evaluate('proof.tones === 0')
    tone.click()
    page.clock.run_for(750)
    assert page.evaluate('proof.tones === 1')
    assert 'Estimated leakage' in page.locator('#estimate').text_content()
    assert page.evaluate(fits)
    page.clock.run_for(6400)
    assert status.text_content() == 'Speak now'
    page.clock.run_for(700)
    released()
    for action in ['stop', 'escape', 'device', 'ended', 'pagehide', 'hidden']:
        start.click()
        if action == 'stop':
            stop.click()
        elif action == 'escape':
            page.keyboard.press('Escape')
        elif action == 'device':
            page.evaluate("navigator.mediaDevices.dispatchEvent(new Event('devicechange'))")
        elif action == 'ended':
            page.evaluate("proof.tracks.at(-1).dispatchEvent(new Event('ended'))")
        elif action == 'pagehide':
            page.evaluate("window.dispatchEvent(new Event('pagehide'))")
        else:
            page.evaluate("""() => {
              Object.defineProperty(document,'hidden',{value:true,configurable:true})
              document.dispatchEvent(new Event('visibilitychange'))
              delete document.hidden
            }""")
        released()
    page.evaluate("proof.mode = 'wait'")
    start.click()
    stop.click()
    assert status.text_content() == 'Check cancelled'
    assert start.is_hidden()
    page.evaluate('proof.grant()')
    released()
    page.evaluate("proof.mode = 'deny'")
    start.click()
    assert 'blocked' in page.locator('#guide').text_content()
    assert start.is_enabled()
    page.evaluate("proof.mode = 'retry'")
    start.click()
    stop.click()
    assert status.text_content() == 'Microphone may still be on'
    assert start.is_hidden()
    stop.click()
    released()
    assert page.evaluate('proof.tones === 1')
    assert not requests, requests
    assert not errors, errors
    print(f'{width}x{height} passed, zero requests after load, all synthetic tracks ended')
    page.close()

with sync_playwright() as pw:
    browser = pw.chromium.launch(args=['--mute-audio', '--use-fake-device-for-media-stream'])
    try:
        for size in [(390, 844), (1280, 800)]:
            exercise(browser, *size)
    finally:
        browser.close()
