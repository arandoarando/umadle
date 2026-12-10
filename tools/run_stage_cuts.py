"""Run site/stage-cut.html?id=<vid> headlessly via Playwright/Edge in parallel across multiple
processes for every uncut stage (Maps/<vid>/full.glb exists without Maps/<vid>/visible.json).
"""
import os
import sys
import glob
import time
import argparse
from concurrent.futures import ProcessPoolExecutor, as_completed
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _worker_batch(worker_id, vids, url):
    """Run one headless Edge browser over a shard of stage IDs."""
    ok = 0
    errs = []
    with sync_playwright() as p:
        browser = p.chromium.launch(
            channel="msedge",
            headless=True,
            args=["--use-gl=angle", "--use-angle=d3d11", "--enable-webgl", "--ignore-gpu-blocklist"],
        )
        page = browser.new_page(viewport={"width": 800, "height": 400})
        for i, vid in enumerate(vids, 1):
            try:
                page.goto(f"{url}/stage-cut.html?id={vid}", wait_until="domcontentloaded", timeout=120000)
                page.wait_for_function("document.title === 'done'", timeout=600000)
                msg = page.evaluate("window.cutResult || ''")
                ok += 1
                print(f"[W{worker_id} {i}/{len(vids)}] {msg}", flush=True)
            except Exception as e:
                errs.append((vid, str(e)))
                print(f"[W{worker_id} {i}/{len(vids)}] ERROR {vid}: {e}", flush=True)
                try:
                    page.close()
                except Exception:
                    pass
                page = browser.new_page(viewport={"width": 800, "height": 400})
        browser.close()
    return ok, errs


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default="http://localhost:8767")
    ap.add_argument("--workers", type=int, default=6)
    ap.add_argument("--min-mb", type=float, default=0.0)
    ap.add_argument("--only", nargs="*")
    ap.add_argument("--force", action="store_true")
    args = ap.parse_args()

    todo = []
    for fp in sorted(glob.glob(os.path.join(ROOT, "Maps", "*", "full.glb"))):
        d = os.path.dirname(fp)
        vid = os.path.basename(d)
        if args.only and vid not in args.only:
            continue
        vis = os.path.join(d, "visible.json")
        if not args.force and os.path.exists(vis):
            continue
        out = os.path.join(ROOT, "site", "stages", f"{vid}.glb")
        sz = os.path.getsize(out) if os.path.exists(out) else os.path.getsize(fp)
        if sz / 1e6 < args.min_mb:
            continue
        todo.append((sz, vid))

    # Largest first, round-robin into worker shards so every worker has balanced load
    todo.sort(reverse=True)
    print(f"Running stage-cut.html on {len(todo)} uncut stages across {args.workers} workers...", flush=True)
    if not todo:
        return

    n_workers = min(args.workers, len(todo))
    shards = [[] for _ in range(n_workers)]
    for idx, (_, vid) in enumerate(todo):
        shards[idx % n_workers].append(vid)

    t0 = time.time()
    total_ok = 0
    total_errs = []
    with ProcessPoolExecutor(max_workers=n_workers) as ex:
        futs = [ex.submit(_worker_batch, wi + 1, shard, args.url) for wi, shard in enumerate(shards)]
        for fut in as_completed(futs):
            ok, errs = fut.result()
            total_ok += ok
            total_errs.extend(errs)

    print(f"DONE cuts: {total_ok}/{len(todo)} ok, {len(total_errs)} errs in {time.time()-t0:.0f}s", flush=True)
    for e in total_errs:
        print("  ERR:", e)


if __name__ == "__main__":
    main()
