"""Optional browser smoke tests. Requires Python Playwright, Chromium and Node 22."""
import argparse
import os
import subprocess
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
DEMO = "browser/variant-a-pill/"
PAGES = "https://example.github.io/realtime-voice-kit/"


@contextmanager
def relay():
    # Fresh loopback server with no provider credentials. The OS chooses a free port.
    entry = """
      import {localServer} from './relay/node/server.mjs'
      const s = localServer().listen(0,'localhost',() => console.log(s.address().port))
    """
    with subprocess.Popen(["node", "--input-type=module", "-e", entry], cwd=ROOT,
                          env={"PATH": os.environ["PATH"]}, stdout=subprocess.PIPE, text=True) as server:
        try:
            yield f"http://localhost:{int(server.stdout.readline())}/"
        finally:
            server.terminate()


@contextmanager
def checked_page(browser, base, width=1280, height=800):
    page = browser.new_page(viewport={"width": width, "height": height}, service_workers="block",
                            color_scheme="dark", reduced_motion="reduce")
    errors = []
    page.set_default_timeout(6000)
    page.on("pageerror", lambda err: errors.append(str(err)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.on("response", lambda r: errors.append(r.url) if r.status >= 400 else None)
    page.route_web_socket("**/*", lambda ws: errors.append("Unexpected socket"))
    page.expose_function("unexpectedMic", lambda: errors.append("Microphone requested"))
    page.add_init_script("""navigator.mediaDevices.getUserMedia = async () => {
        await unexpectedMic()
        throw Error('Microphone disabled')
    }""")

    def route_request(route):
        url = route.request.url
        if url.startswith(base) and route.request.method == "GET":
            if base != PAGES:
                return route.continue_()
            name = url[len(base):]
            file = (ROOT / (name + "index.html" if url.endswith("/") else name)).resolve()
            if file.is_relative_to(ROOT) and file.suffix in {".html", ".mjs", ".css"} and file.is_file():
                return route.fulfill(path=file)
        errors.append("Unexpected request " + url)
        route.abort()

    page.route("**/*", route_request)
    try:
        yield page
        assert not errors, errors
    finally:
        page.context.close()


def worklets(browser, base):
    with checked_page(browser, base) as page:
        page.goto(base + DEMO, wait_until="networkidle")
        for rate in [44100, 48000]:
            # Render into memory only. The negative signal after unmute reveals stale positive samples.
            result = page.evaluate("""async rate => {
                const ctx = new OfflineAudioContext(1, rate * .6, rate)
                await ctx.audioWorklet.addModule('./gate.mjs')
                await ctx.audioWorklet.addModule('./pcm.mjs')
                const gate = new AudioWorkletNode(ctx, 'gate')
                const capture = new AudioWorkletNode(ctx, 'capture')
                const packets = [], resets = [], delivery = Promise.withResolvers()
                const input = ctx.createBufferSource()
                input.buffer = ctx.createBuffer(1, ctx.length, rate)
                input.buffer.getChannelData(0).fill(.2).fill(-.2, rate * .4)
                gate.port.onmessage = e => resets.push(e.data.epoch)
                capture.port.onmessage = ({data:{pcm, epoch}}) => {
                    const samples = new Int16Array(pcm)
                    packets.push([epoch, pcm.byteLength, Math.min(...samples), Math.max(...samples)])
                    if (epoch === 2 && packets.filter(p => p[0] === 2).length >= 9) delivery.resolve()
                }
                input.connect(gate).connect(ctx.destination)
                input.connect(capture).connect(ctx.destination)
                input.start()
                for (const epoch of [1, 2]) {
                    ctx.suspend(epoch * .2).then(() => {
                        for (const node of [gate, capture]) node.port.postMessage({epoch, mute: epoch === 1})
                        ctx.resume()
                    })
                }
                // Offline rendering can finish before the worklet messages have reached the page.
                const [rendered] = await Promise.race([
                    Promise.all([ctx.startRendering(), delivery.promise]),
                    new Promise((_, fail) => setTimeout(() => fail(Error('Worklet timed out')), 5000))
                ])
                const out = rendered.getChannelData(0)
                return {rate: rendered.sampleRate, first: out.findIndex(x => x > .01),
                        quiet: out.slice(rate*.21,rate*.47).every(x => x === 0),
                        fresh: out.slice(rate*.53).every(x => x < -.1), resets, packets}
            }""", rate)
            packets = result.pop("packets")
            assert result["rate"] == rate and result["first"] == round(rate * .08), result
            assert result["quiet"] and result["fresh"] and result["resets"] == [1, 2], result
            assert all(size == 640 for _, size, _, _ in packets), packets
            for epoch in [0, 1, 2]:
                frames = [p for p in packets if p[0] == epoch]
                assert len(frames) >= 9, packets
                low, high = min(p[2] for p in frames), max(p[3] for p in frames)
                if epoch == 0:
                    assert high > 1000 and low == 0, packets
                elif epoch == 1:
                    assert high == low == 0, packets
                else:
                    assert low < -1000 and high == 0, packets
            print(f"{rate} Hz gate opened at 80 ms, {len(packets)} PCM packets, mute and reset passed")


def clean_png(data):
    """Copy only the critical PNG chunks. Keep all pixel data unchanged."""
    output = bytearray(data[:8])
    i = 8
    while i < len(data):
        end = i + 12 + int.from_bytes(data[i:i+4], "big")
        if data[i+4:i+8] in {b"IHDR", b"IDAT", b"PLTE", b"IEND"}:
            output.extend(data[i:end])
        i = end
    assert i == len(data) and output[-8:-4] == b"IEND"
    return output


def layout(page):
    # Spot check visible text on solid surfaces. Gradient artwork needs visual review.
    checks = page.evaluate("""() => {
        const rgb = color => color.match(/[0-9.]+/g).map(Number)
        const lum = color => rgb(color).slice(0, 3).reduce((sum, c, i) => {
            c /= 255
            return sum + [.2126,.7152,.0722][i] * (c <= .04045 ? c/12.92 : ((c+.055)/1.055)**2.4)
        }, .05)
        const failed = []
        let count = 0
        for (const el of document.querySelectorAll('h1,h2,h3,p,button,span,b,small,a,summary,.label')) {
            if (!el.checkVisibility() || el.disabled || !el.innerText.trim()) continue
            const s = getComputedStyle(el)
            let surface = el
            while (surface && getComputedStyle(surface).backgroundColor === 'rgba(0, 0, 0, 0)'
                    && getComputedStyle(surface).backgroundImage === 'none') surface = surface.parentElement
            if (!surface) continue
            const bg = getComputedStyle(surface)
            if (bg.backgroundImage !== 'none' || !bg.backgroundColor.startsWith('rgb(')
                || !s.color.startsWith('rgb(')) continue
            const ratio = lum(s.color) / lum(bg.backgroundColor)
            const large = parseFloat(s.fontSize) >= (Number(s.fontWeight) >= 700 ? 18.67 : 24)
            count++
            if (Math.max(ratio, 1/ratio) < (large ? 3 : 4.5)) failed.push(el.innerText)
        }
        return {count, failed, overflow: document.documentElement.scrollWidth - innerWidth}
    }""")
    assert checks["count"] and not checks["failed"] and checks["overflow"] <= 0, checks


def live_labels(page):
    """Attach synthetic controllers with live capabilities. They have no transport."""
    for kind in ("voice-pill", "voice-arrival"):
        page.evaluate("""kind => {
            const view = document.createElement(kind)
            view.id = 'test-host'
            view.setAttribute('start-label', 'Speak to the guide')
            view.setAttribute('consent', 'Your voice goes to the guide <only>.')
            document.body.append(view)
            const controller = {
                capabilities: {captions: [], interruption: 'provider'},
                state: {active: false, mode: 'Ready', muted: false, cc: false, words: ''},
                subscribe(fn) {
                    this.notify = fn
                    fn(this.state)
                    return () => { this.notify = null }
                },
                interrupt() { throw Error('Only the provider can interrupt') },
                update(change) {
                    this.state = {...this.state, ...change}
                    this.notify(this.state)
                },
                start() { this.update({active: true, mode: 'Speaking', words: 'Test reply'}) },
                setMuted(muted) { this.update({muted}) },
                toggleCaptions() { this.update({cc: !this.state.cc}) },
                stop() { this.update({active: false, mode: 'Ready'}) }
            }
            view.controller = controller
        }""", kind)
        host = page.locator("#test-host")
        launch = host.locator("[data-action=start]")
        expect(launch).to_have_accessible_name("Speak to the guide")
        expect(launch).to_have_accessible_description("Your voice goes to the guide <only>.")
        if kind == "voice-pill":
            expect(launch).to_contain_text("Speak to the guide")
        expect(host).to_contain_text("Your voice goes to the guide <only>.")
        assert "simulat" not in host.inner_html().lower()
        launch.click()
        expect(host.locator(".mode")).to_have_text("Speaking")
        for action in ("interrupt", "cc"):
            expect(host.locator(f"[data-action={action}]")).to_be_hidden()
        host.evaluate("""view => {
            view.controller = {
                ...view.controller,
                capabilities: {captions: ['assistant'], interruption: 'manual'},
                interrupt() { this.update({mode: 'Listening', words: ''}) }
            }
        }""")
        host.locator("[data-action=cc]").click()
        expect(host.locator(".caption")).to_have_text("Test reply")
        host.locator("[data-action=interrupt]").click()
        expect(host.locator(".mode")).to_have_text("Listening")
        assert "simulat" not in host.inner_html().lower()
        host.evaluate("el => el.remove()")


def menu(page, base, view, images, phone):
    q = page.locator
    mode = "voice-pill" if view == "a" else "voice-arrival"
    start, stop, mute, cc, interrupt = [q(f"{mode} [data-action={action}]")
                                        for action in ("start", "stop", "mute", "cc", "interrupt")]
    page.goto(base, wait_until="networkidle")
    if base == PAGES:
        expect(q("#mic-check")).to_be_hidden()
        assert not q('a[href*="mic-check"]').count()
    else:
        expect(q("#mic-check")).to_be_visible()
    if phone and view == "a":
        page.screenshot(path=phone / "menu.png")
    if images is not None and view == "a":
        images["menu-desktop"] = page.screenshot(full_page=True)
        images["ios-variants"] = q("#ios").screenshot()
    q("#choose-" + view).click()
    expect(start).to_be_visible()
    layout(page)
    q("#try").click()
    expect(stop).to_be_focused()
    page.keyboard.press("Escape")
    expect(q("#try")).to_be_focused()
    start.click()
    expect(stop).to_be_focused()
    stop.click()
    expect(start).to_be_focused()
    q("#parts").click()
    expect(q(".stage .part:visible").first).to_be_visible()
    q("#integration > summary").click()
    expect(q("#timeline li").first).to_be_visible()
    layout(page)
    q("#integration > summary").click()
    q("#parts").click()

    expect(q('.stage :is([role=status], [aria-live]):visible')).to_have_count(1)
    page.evaluate("""() => {
        window.announcements = []
        new MutationObserver(() => announcements.push(document.querySelector('#status').textContent))
            .observe(document.querySelector('#status'), {subtree:true, childList:true, characterData:true})
    }""")
    water = q("#items li").filter(has_text="Water break")
    start.click()
    expect(stop).to_be_focused()
    expect(interrupt).to_be_visible()
    expect(water).to_have_count(1)
    if view == "b":
        disc = q(mode + " .disc")
        expect(disc.locator(".output")).to_be_visible()
    if images is not None:
        images["browser-a-pill" if view == "a" else "browser-b-arrival"] = q("#browser").screenshot()
    if phone:
        page.screenshot(path=phone / f"browser-{view}.png")
    mute.click()
    expect(mute).to_have_text("Unmute")
    mute.click()
    cc.click()
    expect(q(mode + " .caption")).to_contain_text("water break")
    cc.click()
    layout(page)
    q("#choose-" + ("b" if view == "a" else "a")).click()
    expect(q('[data-action=interrupt]:visible')).to_have_count(1)
    q("#choose-" + view).click()
    interrupt.click()
    expect(interrupt).to_be_hidden()
    expect(water).to_have_count(1)
    assert len(page.evaluate("announcements")) <= 16, page.evaluate("announcements")
    # A reply that has been interrupted leaves the input listening. Mute must
    # update the artwork as well as the text, without replaying the interruption.
    expect(q(mode)).to_have_attribute("data-mode", "Listening")
    expect(q("#status")).to_contain_text("interrupted")
    if view == "b":
        expect(disc.locator(".output")).to_be_hidden()
        ring = disc.evaluate("el => getComputedStyle(el).boxShadow")
    page.evaluate("announcements.length = 0")
    mute.click()
    expect(q(mode + " .mode")).to_have_text("Muted")
    expect(q("#status")).to_contain_text("Muted")
    if view == "b":
        expect(q(mode)).to_have_attribute("data-mode", "Muted")
        expect(disc.locator(".mic-off")).to_be_visible()
        assert disc.evaluate("el => getComputedStyle(el).boxShadow") != ring
        if phone:
            page.screenshot(path=phone / "muted.png")
    mute.click()
    expect(q(mode)).to_have_attribute("data-mode", "Listening")
    if view == "b":
        expect(disc.locator(".mic-off")).to_be_hidden()
        assert disc.evaluate("el => getComputedStyle(el).boxShadow") == ring
    expect(q("#status")).to_contain_text("Listening")
    notices = page.evaluate("announcements")
    assert len(notices) == 2 and all("interrupt" not in text.lower() for text in notices), notices

    water.locator("[data-edit]").click()
    water.locator('[aria-label="Edit item"]').fill("Water and shade")
    page.get_by_role("button", name="Save", exact=True).click()
    q("#text").fill("Spare hat")
    q("#text").press("Enter")
    q("#items li").filter(has_text="Spare hat").locator("[data-remove]").click()
    expect(q("#items")).not_to_contain_text("Spare hat")
    q("#review").click()
    expect(q("#cancel")).to_be_focused()
    expect(q("#snapshot")).to_contain_text("Water and shade")
    expect(stop).to_be_hidden()
    if phone:
        page.screenshot(path=phone / f"review-{view}.png")
    assert q("dialog").evaluate("d => getComputedStyle(d).backgroundColor === 'rgb(255, 255, 255)' && !d.getAnimations({subtree:true}).length")
    layout(page)
    q("#cancel").click()
    expect(q("#review")).to_be_focused()
    expect(start).to_be_visible()
    q("#review").click()
    page.keyboard.press("Escape")
    expect(q("#review")).to_be_focused()
    q("#review").click()
    q("#seal").click()
    expect(q("dialog")).to_be_hidden()
    expect(q("#notice")).to_contain_text("Sealed")
    expect(q("#review")).to_be_disabled()
    expect(q("#try")).to_be_disabled()
    expect(water).to_have_count(0)


def standalone(page, base, phone):
    q = page.locator
    q("#setup summary").click()
    # Advance to the middle of the 500 ms pending edit deterministically.
    start = datetime(2026, 1, 1, tzinfo=timezone.utc)
    page.clock.install(time=start)
    q(f'a[href*="{DEMO}"]').click()
    page.wait_for_load_state("networkidle")
    assert page.url == base + DEMO + "index.html"
    page.clock.pause_at(start + timedelta(minutes=1))
    expect(q("#start")).to_be_disabled()
    q("#preview").click()
    expect(q("voice-pill #stop")).to_be_focused()
    page.keyboard.press("Escape")
    expect(q("#preview")).to_be_focused()

    q("#preview").click()
    page.clock.run_for(600)
    expect(q("#state")).to_have_text("Listening")
    page.clock.run_for(1400)
    expect(q("#state")).to_have_text("Checking")
    q("#mute").click()
    expect(q("#state")).to_have_text("Muted")
    page.clock.run_for(500)
    q("#mute").click()
    expect(q("#state")).to_have_text("Speaking")
    expect(q("#items li")).to_have_count(2)
    expect(q("#items")).not_to_contain_text("Water break")
    if q("#sheet").is_hidden():
        q("#captions").click()
    expect(q("#log")).to_contain_text("The draft stayed the same.")
    q("#stop").click()
    expect(q("#preview")).to_be_focused()
    expect(q("#start")).to_have_accessible_name("Start voice")
    expect(q("#log")).to_be_empty()

    q("#preview").click()
    page.clock.run_for(2500)
    expect(q("#items li").filter(has_text="Water break")).to_have_count(1)
    expect(q("voice-pill [data-action=interrupt]")).to_be_visible()
    layout(page)
    if phone:
        page.screenshot(path=phone / "standalone.png")
    # Clicking can auto-scroll past a fixed overlay. Check what a person sees first.
    for item in [q("#items li").last, q("#review")]:
        assert item.evaluate("""el => {
            const {x, y, width, height} = el.getBoundingClientRect()
            return el.contains(document.elementFromPoint(x + width/2, y + height/2))
        }"""), f"Covered or outside the reply viewport: {item.inner_text()}"
    q("#review").click()
    cancel = q("dialog button[value=cancel]")
    expect(cancel).to_be_focused()
    expect(q("#stop")).to_be_hidden()
    cancel.click()
    expect(q("#review")).to_be_focused()
    q("#review").click()
    q("dialog button[value=seal]").click()
    expect(q("#receipt")).to_be_focused()
    expect(q("#receipt")).to_contain_text("Sealed")
    expect(q("#preview")).to_be_disabled()


def check_menu(browser, relay_url, refresh, phone):
    images = {}
    for base in [relay_url, PAGES]:
        for width, height in [(1280, 800), (390, 844)]:
            with checked_page(browser, base, width, height) as page:
                for view in ["a", "b"]:
                    menu(page, base, view, images if refresh and base == PAGES and width == 1280 else None,
                         phone if base == PAGES and width == 390 else None)
                live_labels(page)
                standalone(page, base, phone if base == PAGES and width == 390 else None)
                print(f"{base} {width}x{height} passed for A, B and standalone")
    for name, data in images.items():
        (ROOT / "assets" / (name + ".png")).write_bytes(clean_png(data))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--worklets", action="store_true", help="Render synthetic worklet input in memory")
    parser.add_argument("--menu", action="store_true", help="Check both layouts on the relay and simulated Pages")
    parser.add_argument("--screenshots", action="store_true", help="Check menu and replace the four PNGs")
    parser.add_argument("--phone-dir", type=Path, help="Check menu and save 390 by 844 viewport images here")
    args = parser.parse_args()
    if not any(vars(args).values()):
        parser.error("Choose --worklets, --menu or --screenshots")
    with sync_playwright() as pw, relay() as base:
        browser = pw.chromium.launch(args=["--mute-audio"])
        try:
            if args.worklets:
                worklets(browser, base)
            if args.menu or args.screenshots or args.phone_dir:
                check_menu(browser, base, args.screenshots, args.phone_dir)
        finally:
            browser.close()


if __name__ == "__main__":
    main()
