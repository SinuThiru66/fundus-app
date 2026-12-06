"""Static preview of Fundus Review (review-app/public) with a fake Firebase – never the real project.

Serves review-app/public on 127.0.0.1, routes the Firebase SDK URLs to tests/review_app/fake-firebase/ (an in-memory demo
review with 3 slides) and /r/<token> to index.html, then drives the app in headless Chromium: screenshots at iPad landscape
and portrait and desktop, light and dark, English and German, plus the Pencil rule (pen always draws, touch only with a chosen tool), a
multi-stroke sketch, a text pin and the write that would go to Firestore (checked against the firestore.rules stroke format).

    .venv/bin/python tests/review_app/preview.py --out <dir>       # run review-app/build.sh first (public/vendor/)
"""
from __future__ import annotations

import argparse
import functools
import http.server
import json
import re
import sys
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PUBLIC = ROOT / "review-app" / "public"
FAKE = Path(__file__).resolve().parent / "fake-firebase"
TOKEN = "demo_token_abcdefghijklmnop"


def demo_png(n: int) -> bytes:
    """A placeholder slide (1600×900): navy title bars and a bar chart."""
    import io
    from PIL import Image, ImageDraw
    im = Image.new("RGB", (1600, 900), "white")
    d = ImageDraw.Draw(im)
    d.rectangle([60, 50, 1100, 95], fill=(28, 45, 90))
    d.rectangle([60, 115, 950, 150], fill=(28, 45, 90))
    d.rectangle([60, 175, 700, 185], fill=(200, 205, 212))
    hs = [[220, 340, 300, 420, 540, 480], [480, 380, 300, 260, 220, 200], [300, 300, 300, 300, 300, 300]][n - 1]
    for i, h in enumerate(hs):
        x = 160 + i * 220
        d.rectangle([x, 780 - h, x + 140, 780], fill=(28, 45, 90) if i == 4 else (154, 162, 175))
    d.line([120, 782, 1480, 782], fill=(140, 140, 140), width=3)
    d.rectangle([60, 830, 900, 842], fill=(200, 205, 212))
    b = io.BytesIO()
    im.save(b, "PNG")
    return b.getvalue()


def serve() -> tuple[http.server.ThreadingHTTPServer, int]:
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a):
            pass
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(PUBLIC)))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, srv.server_address[1]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    if not (PUBLIC / "vendor" / "review-kit" / "draw.js").exists():
        print("review-app/public/vendor/review-kit fehlt – zuerst review-app/build.sh laufen lassen", file=sys.stderr)
        return 2
    from playwright.sync_api import sync_playwright
    srv, port = serve()
    base = f"http://127.0.0.1:{port}"
    pngs = {n: demo_png(n) for n in (1, 2, 3)}
    index = (PUBLIC / "index.html").read_bytes()
    stroke_re = None
    rules = (ROOT / "review-app" / "firestore.rules").read_text()
    m = re.search(r"matches\('([^']+)'\)", rules)
    if m:
        stroke_re = re.compile(f"^(?:{m.group(1)})$")
    errors: list[str] = []
    report: dict = {"shots": [], "checks": {}}

    def setup(ctx, lang):
        ctx.add_init_script(f"try {{ localStorage.setItem('fundus-review-lang', '{lang}'); }} catch (e) {{}}")

        def sdk(route):
            name = route.request.url.rsplit("/", 1)[-1]
            route.fulfill(status=200, body=(FAKE / name).read_bytes(), headers={"content-type": "text/javascript",
                                                                                  "access-control-allow-origin": "*"})
        ctx.route("https://www.gstatic.com/firebasejs/**", sdk)
        ctx.route(f"{base}/r/**", lambda r: r.fulfill(status=200, body=index, headers={"content-type": "text/html"}))
        ctx.route(f"{base}/demo/*", lambda r: r.fulfill(status=200, body=pngs[int(r.request.url.rsplit("/s", 1)[1][0])],
                                                          headers={"content-type": "image/png"}))
        # anything else off-machine is refused (no real Firebase, no fonts from the web)
        ctx.route(re.compile(r"^https?://(?!127\.0\.0\.1)(?!www\.gstatic\.com/firebasejs/).*"), lambda r: r.abort())

    def open_app(b, w, h, scheme, lang, touch=False):
        ctx = b.new_context(viewport={"width": w, "height": h}, color_scheme=scheme, device_scale_factor=1, has_touch=touch)
        setup(ctx, lang)
        page = ctx.new_page()
        page.on("pageerror", lambda e: errors.append(f"{w}x{h} {scheme} {lang}: {e}"))
        page.on("console", lambda m: errors.append(f"console {m.type}: {m.text}") if m.type == "error" else None)
        page.goto(f"{base}/r/{TOKEN}")
        page.wait_for_selector(".rk-frame img[src]", timeout=15000)
        page.wait_for_timeout(400)
        return ctx, page

    with sync_playwright() as p:
        b = p.chromium.launch()
        sizes = [("ipad-landscape", 1180, 820, True), ("ipad-portrait", 820, 1180, True), ("desktop", 1440, 900, False)]
        for name, w, h, touch in sizes:
            for scheme in ("light", "dark"):
                for lang in ("de", "en"):
                    ctx, page = open_app(b, w, h, scheme, lang, touch)
                    f = out / f"{name}-{scheme}-{lang}.png"
                    page.screenshot(path=str(f))
                    mode = page.evaluate("document.querySelector('.rva-panel').classList.contains('rk-panel--side') ? 'side' : 'dock'")
                    report["shots"].append({"file": f.name, "layout": mode})
                    ctx.close()

        # interactions on iPad landscape (light, de)
        ctx, page = open_app(b, 1180, 820, "light", "de", True)
        fr = page.locator(".rk-frame")
        box = fr.bounding_box()

        def ptr(kind, typ, fx, fy, pid=7):
            page.evaluate("""([kind, typ, x, y, pid]) => {
              const f = document.querySelector('.rk-frame');
              f.dispatchEvent(new PointerEvent(kind, { bubbles: true, cancelable: true, pointerType: typ, pointerId: pid, isPrimary: true,
                clientX: x, clientY: y, button: 0, buttons: kind === 'pointerup' ? 0 : 1 }));
            }""", [kind, typ, box["x"] + fx * box["width"], box["y"] + fy * box["height"], pid])

        def stroke(typ, pts):
            ptr("pointerdown", typ, *pts[0])
            for q in pts[1:]:
                ptr("pointermove", typ, *q)
            ptr("pointerup", typ, *pts[-1])

        # touch without a tool scrolls (no drawing); with a tool chosen it draws (reviewers without a stylus)
        page.keyboard.press("v")
        stroke("touch", [(0.2, 0.3), (0.3, 0.35), (0.4, 0.4)])
        report["checks"]["touch_draws_without_tool"] = page.evaluate("document.querySelectorAll('.rk-layer .rk-draft').length") > 0
        page.keyboard.press("p")
        stroke("touch", [(0.2, 0.3), (0.3, 0.35), (0.4, 0.4)])
        page.wait_for_timeout(100)
        report["checks"]["touch_draws_with_pen"] = page.evaluate("document.querySelectorAll('.rk-layer .rk-draft').length") > 0
        page.locator(".rk-sk-btn--discard").click()
        page.keyboard.press("v")
        # the Pencil draws without a tool: two strokes, then the floating bar
        stroke("pen", [(0.15, 0.25), (0.25, 0.22), (0.35, 0.26), (0.45, 0.24)])
        stroke("pen", [(0.15, 0.31), (0.45, 0.31)])
        page.wait_for_timeout(150)
        report["checks"]["pen_drafts"] = page.evaluate("document.querySelectorAll('.rk-layer .rk-draft').length")
        report["checks"]["sketch_bar"] = page.locator(".rk-sk-bar").count() == 1
        page.screenshot(path=str(out / "ipad-landscape-pencil-sketch.png"))
        page.locator(".rk-sk-btn--done").click()
        page.wait_for_timeout(150)
        report["checks"]["chip_after_done"] = page.locator(".rk-field__chip:not([hidden])").inner_text()
        page.locator(".rk-field__ta").fill("Bitte den Titel auf „Erholung seit 2025“ zuspitzen – nur der hervorgehobene Balken wächst.")
        page.wait_for_timeout(100)
        page.screenshot(path=str(out / "ipad-landscape-sketch-ready.png"))
        page.locator(".rk-field__save").click()
        page.wait_for_timeout(300)
        w = page.evaluate("window.__writes.filter(x => x.op === 'add').pop()")
        report["checks"]["write"] = w
        sh = (w or {}).get("data", {}).get("shape", {})
        report["checks"]["write_strokes_ok"] = bool(stroke_re and sh.get("tool") == "pen" and 1 <= len(sh.get("strokes", [])) <= 20
                                                    and stroke_re.match(";".join(sh["strokes"])))
        # text pin with the mouse (tool T), the pin label follows the field
        page.keyboard.press("t")
        ptr("pointerdown", "mouse", 0.7, 0.6, 1)
        ptr("pointerup", "mouse", 0.7, 0.6, 1)
        page.locator(".rk-field__ta").fill("Quelle: Ausgabe 2026, Tabelle 4 ergänzen")
        page.wait_for_timeout(150)
        report["checks"]["text_label"] = page.locator(".rk-plabel.rva-pin--pending").inner_text()
        page.screenshot(path=str(out / "ipad-landscape-text-pin.png"))
        page.keyboard.press("Meta+Enter")
        page.wait_for_timeout(300)
        report["checks"]["text_write"] = page.evaluate("window.__writes.filter(x => x.op === 'add').pop().data.shape")
        # J goes to the next slide (focus out of the field first), K back
        page.locator(".rva-bar").click(position={"x": 5, "y": 5})
        page.keyboard.press("j")
        page.wait_for_timeout(200)
        report["checks"]["after_j"] = page.locator(".rva-pos").inner_text()
        page.keyboard.press("k")
        page.wait_for_timeout(200)
        # sources tab and side layout (L)
        page.locator(".rk-tabs > span").nth(1).click()
        page.keyboard.press("l")
        page.wait_for_timeout(250)
        report["checks"]["layout_after_l"] = page.evaluate("document.querySelector('.rva-panel').className")
        page.screenshot(path=str(out / "ipad-landscape-side-sources.png"))
        page.keyboard.press("l")
        # fullscreen in the window (F) and Esc back
        page.keyboard.press("f")
        page.wait_for_timeout(250)
        page.screenshot(path=str(out / "ipad-landscape-fullscreen.png"))
        page.evaluate("document.fullscreenElement && document.exitFullscreen()")
        page.keyboard.press("Escape")
        page.wait_for_timeout(200)
        report["checks"]["full_after_esc"] = page.evaluate("document.getElementById('app').classList.contains('rva--full')")
        ctx.close()

        # desktop: notes dragged to "large" (double-click on the handle), dark
        ctx, page = open_app(b, 1440, 900, "dark", "en")
        page.locator(".rk-handle").dblclick()
        page.wait_for_timeout(200)
        page.screenshot(path=str(out / "desktop-dark-en-notes-large.png"))
        ctx.close()
        b.close()
    srv.shutdown()
    report["errors"] = errors
    print(json.dumps(report, indent=1, ensure_ascii=False, default=str))
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
