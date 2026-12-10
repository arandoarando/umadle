"""Parallel runner for tools/glb_stage.py that safely updates site/stages/stages.json in the main process."""
import os
import sys
import json
import glob
import time
import argparse
from concurrent.futures import ProcessPoolExecutor, as_completed

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))
import glb_stage


def _worker(args):
    sid, k = args
    info = glb_stage.build(sid, k, write_listing=False)
    return sid, k, info


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--workers", type=int, default=6)
    ap.add_argument("--force", action="store_true")
    args = ap.parse_args()

    idx = json.load(open(os.path.join(ROOT, "site", "placer-models", "index.json"), encoding="utf-8"))
    ds1 = {e["file"][:-4] for e in idx if "ds1" in e}

    jobs = []
    for sp in sorted(glob.glob(os.path.join(ROOT, "Maps", "*", "stage.json"))):
        sid = os.path.basename(os.path.dirname(sp))
        if sid in ds1:
            continue
        st = json.load(open(sp, encoding="utf-8"))
        model = st.get("model") or f"site/placer-models/{sid}.glb"
        model_abs = os.path.join(ROOT, model)
        if not os.path.exists(model_abs):
            continue
        pos_list = glb_stage.positions_of(st)
        glb_stage_mtime = os.path.getmtime(os.path.join(ROOT, "tools", "glb_stage.py"))
        for k in range(len(pos_list)):
            vid = sid if k == 0 else f"{sid}-{k + 1}"
            out = os.path.join(ROOT, "site", "stages", f"{vid}.glb")
            vis = os.path.join(ROOT, "Maps", vid, "visible.json")
            vis_newer = os.path.exists(vis) and os.path.exists(out) and os.path.getmtime(vis) > os.path.getmtime(out)
            if (args.force or not os.path.exists(out) or vis_newer
                    or os.path.getmtime(sp) > os.path.getmtime(out)
                    or os.path.getmtime(model_abs) > os.path.getmtime(out)
                    or glb_stage_mtime > os.path.getmtime(out)):
                jobs.append((os.path.getsize(model_abs), sid, k))

    # Largest jobs first (classic LPT scheduling) so big CS2/CSGO/FFXIV maps don't sit in the tail
    jobs.sort(key=lambda x: -x[0])
    task_args = [(sid, k) for _, sid, k in jobs]
    print(f"Building {len(task_args)} stage positions across {args.workers} workers...", flush=True)
    if not task_args:
        return

    listing = os.path.join(ROOT, "site", "stages", "stages.json")
    lst = json.load(open(listing, encoding="utf-8")) if os.path.exists(listing) else []
    by_id = {e["id"]: e for e in lst}

    t0 = time.time()
    done = 0
    errs = []
    with ProcessPoolExecutor(max_workers=args.workers) as ex:
        futs = {ex.submit(_worker, ta): ta for ta in task_args}
        for fut in as_completed(futs):
            sid, k = futs[fut]
            try:
                _, _, info = fut.result()
                by_id[info["id"]] = info
                done += 1
                if done % 10 == 0 or done == len(task_args):
                    out_lst = sorted(by_id.values(), key=lambda e: e["name"].lower())
                    with open(listing, "w", encoding="utf-8") as fh:
                        json.dump(out_lst, fh, indent=1, ensure_ascii=False)
                        fh.write("\n")
                    elapsed = time.time() - t0
                    print(f"Progress: {done}/{len(task_args)} built ({len(errs)} errs) in {elapsed:.0f}s", flush=True)
            except Exception as e:
                errs.append((sid, k, str(e)))
                print(f"  ERROR {sid}[{k}]: {e}", flush=True)

    out_lst = sorted(by_id.values(), key=lambda e: e["name"].lower())
    with open(listing, "w", encoding="utf-8") as fh:
        json.dump(out_lst, fh, indent=1, ensure_ascii=False)
        fh.write("\n")
    print(f"DONE: {done}/{len(task_args)} built, {len(errs)} errors in {time.time() - t0:.0f}s", flush=True)
    for e in errs:
        print("  ERR:", e)


if __name__ == "__main__":
    main()
