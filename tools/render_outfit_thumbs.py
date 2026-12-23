"""Render missing Mini and Tall outfit thumbnails via site/thumbs.html on localhost:8767."""
import time
from playwright.sync_api import sync_playwright

URLS = [
    ("Mini thumbs", "http://localhost:8767/thumbs.html"),
    ("Tall thumbs", "http://localhost:8767/thumbs.html?tall"),
]

with sync_playwright() as p:
    browser = p.chromium.launch(
        channel="msedge",
        headless=True,
        args=["--use-gl=angle", "--use-angle=d3d11", "--enable-webgl", "--ignore-gpu-blocklist"],
    )
    page = browser.new_page(viewport={"width": 640, "height": 480})
    for label, url in URLS:
        t0 = time.time()
        print(f"=== {label}: {url} ===", flush=True)
        page.goto(url, wait_until="domcontentloaded", timeout=60000)
        page.wait_for_function(
            "() => (document.getElementById('status')?.textContent || '').includes(' - done')",
            timeout=600000,
        )
        st = page.locator("#status").text_content()
        print(f"  {st} ({time.time() - t0:.1f}s)", flush=True)
    browser.close()
