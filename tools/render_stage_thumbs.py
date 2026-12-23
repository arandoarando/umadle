"""Generate missing or outdated stage picker thumbnails (site/thumbs/stages/<id>.webp)
by calling site/index.html's built-in window.stageThumb(id) via headless Edge/Playwright.
"""
import os
import sys
import json
import time
import argparse
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STAGES_JSON = os.path.join(ROOT, "site", "stages", "stages.json")
THUMBS_DIR = os.path.join(ROOT, "site", "thumbs", "stages")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default="http://localhost:8767/")
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--only", nargs="*")
    args = ap.parse_args()

    os.makedirs(THUMBS_DIR, exist_ok=True)
    stages = json.load(open(STAGES_JSON, encoding="utf-8"))
    todo = []
    for st in stages:
        sid = st["id"]
        if args.only and sid not in args.only:
            continue
        thumb = os.path.join(THUMBS_DIR, f"{sid}.webp")
        glb = os.path.join(ROOT, "site", st["file"])
        if args.force or not os.path.exists(thumb) or (os.path.exists(glb) and os.path.getmtime(glb) > os.path.getmtime(thumb)):
            todo.append(sid)

    print(f"Rendering {len(todo)} stage thumbnails (of {len(stages)} total)...", flush=True)
    if not todo:
        return

    t0 = time.time()
    ok = 0
    errs = []
    with sync_playwright() as p:
        browser = p.chromium.launch(
            channel="msedge",
            headless=True,
            args=["--use-gl=angle", "--use-angle=d3d11", "--enable-webgl", "--ignore-gpu-blocklist"],
        )
        page = browser.new_page(viewport={"width": 1024, "height": 576})
        page.goto(args.url, wait_until="domcontentloaded", timeout=60000)
        page.wait_for_function("typeof window.stageThumb === 'function'", timeout=60000)
        # Small settle for initial scene load
        page.wait_for_timeout(1500)

        for i, sid in enumerate(todo, 1):
            try:
                res = page.evaluate("async id => await window.stageThumb(id)", sid)
                ok += 1
                if i % 10 == 0 or i == len(todo):
                    print(f"Progress: {i}/{len(todo)} ({ok} ok, {len(errs)} err) in {time.time()-t0:.0f}s — last: {res}", flush=True)
            except Exception as e:
                errs.append((sid, str(e)))
                print(f"  ERROR thumb {sid}: {e}", flush=True)

        browser.close()

    print(f"DONE thumbnails: {ok}/{len(todo)} ok, {len(errs)} errs in {time.time()-t0:.0f}s", flush=True)
    for e in errs:
        print("  ERR:", e)


if __name__ == "__main__":
    main()
