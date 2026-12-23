"""Local server for the uma site that always reflects the current folders.

    python serve.py [port]

Serves ./site with /manifest.json built on every request, so songs dragged into
./site/music join the rotation on the next refresh. Also takes PUTs of .webp files
under /thumbs/, which is how site/thumbs.html saves the picker's preview images, and
GET/PUT /dance-tags.json for site/tag.html (style tags for new dances, saved to
tools/dance-tags-pending.json until they're merged into tools/score-overrides.json).
GET /stage/ lists the placed map ids (for the placer's "unplaced only" list).
GET/PUT /stage/<id> reads and writes maps/<id>/stage.json for site/placer.html (each save
overwrites the last). For site/stage-cut.html: GET /stage-source/<id>.glb serves maps/<id>/full.glb
(written by tools/ds1_stage.py) and PUT /stage-cut/<id> saves maps/<id>/visible.json.
PUT /dance-hit.json ({"dance", "hit": bounce or null}) is site/hits.html picking a dance's big move by
hand, and PUT /dance-speed.json ({"dance", "slower", "faster": fractions, or null for the default}) is
site/speed.html setting how far beat sync may stretch it: both saved to tools/dance-sync-overrides.json,
then node tools/dance_sync.mjs rewrites site/dance-sync.json.
(For a static host, run `node build.mjs` and upload ./site instead.)
"""
import datetime
import filecmp
import json
import re
import subprocess
import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse

ROOT = Path(__file__).resolve().parent
SITE = ROOT / "site"
MUSIC = SITE / "music"
AUDIO_EXT = {".mp3", ".ogg", ".wav", ".m4a", ".flac", ".opus", ".aac"}
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8767
OVERRIDES = ROOT / "tools" / "score-overrides.json"
TAGS = ROOT / "tools" / "dance-tags-pending.json"
SYNC_OVERRIDES = ROOT / "tools" / "dance-sync-overrides.json"
REJECTED_STAGES = ROOT / "tools" / "stage-rejected.json"
MAPS = ROOT / "Maps" if (ROOT / "Maps").exists() else ROOT / "maps"
STAGE_PATH = re.compile(r"^/stage/([a-z0-9][a-z0-9-]{0,63})$")
REJECT_PATH = re.compile(r"^/stage-rejected/([a-z0-9][a-z0-9-]{0,63})$")
SOURCE_PATH = re.compile(r"^/stage-source/([a-z0-9][a-z0-9-]{0,63})\.glb$")
CUT_PATH = re.compile(r"^/stage-cut/([a-z0-9][a-z0-9-]{0,63})$")
STYLES = ["headbang", "hype", "groove", "idol", "cute", "calm", "swagger", "retro", "rave", "goofy", "sassy", "bouncy"]


def dance_tags():
    """For site/tag.html: the dances on the site with no style tags in score-overrides.json, with any
    tags saved for them so far (tools/dance-tags-pending.json), plus the tagged ones as examples."""
    o = json.loads(OVERRIDES.read_text(encoding="utf-8"))
    saved = json.loads(TAGS.read_text(encoding="utf-8")) if TAGS.exists() else {}
    anims = [a for a in json.loads((SITE / "anims" / "index.json").read_text(encoding="utf-8")) if a.endswith("_loop")]
    # Dances added in the last week were tagged by an agent: listed too, its guess filled in, until checked.
    changelog = SITE / "dance-changelog.json"
    since = (datetime.date.today() - datetime.timedelta(days=7)).isoformat()
    recent = {d for day, ids in (json.loads(changelog.read_text(encoding="utf-8")) if changelog.exists() else {}).items()
              if day >= since for d in ids}
    todo = [a for a in anims if a not in o["dance_styles"] or (a in recent and a not in saved)] + [a for a in anims if a in saved and a in o["dance_styles"]]
    todo = list(dict.fromkeys(todo))
    guess = lambda a: {"styles": list(o["dance_styles"].get(a, [])), "looks": o.get("dance_looks", {}).get(a, ""), "guess": True}
    return {"styles": STYLES, "todo": {a: saved.get(a) or (guess(a) if a in o["dance_styles"] else {"styles": [], "looks": ""}) for a in todo},
            "examples": {a: o["dance_styles"][a] for a in anims if a in o["dance_styles"]}}


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(SITE), **kw)

    def log_message(self, *a):
        pass

    def end_headers(self):
        # Revalidate every file, so re-converted models/anims show up on refresh.
        if self.command == "GET" and urlparse(self.path).path != "/manifest.json":
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def send_json(self, data, status=200):
        body = json.dumps(data, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if m := SOURCE_PATH.match(urlparse(self.path).path):
            f = MAPS / m[1] / "full.glb"
            if not f.exists():
                self.send_error(404)
                return
            body = f.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "model/gltf-binary")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if urlparse(self.path).path == "/stage/":  # placed maps: a saved stage.json or a built site/stages glb
            self.send_json(sorted({p.parent.name for p in MAPS.glob("*/stage.json")}
                                  | {p.stem for p in (SITE / "stages").glob("*.glb")}))
            return
        if urlparse(self.path).path == "/stage-rejected/":
            items = json.loads(REJECTED_STAGES.read_text(encoding="utf-8")) if REJECTED_STAGES.exists() else []
            self.send_json(sorted(set(items)))
            return
        if m := STAGE_PATH.match(urlparse(self.path).path):
            f = MAPS / m[1] / "stage.json"
            if not f.exists():
                self.send_error(404)
                return
            self.send_json(json.loads(f.read_text(encoding="utf-8")))
            return
        if urlparse(self.path).path == "/dance-tags.json":
            self.send_json(dance_tags())
            return
        if urlparse(self.path).path == "/manifest.json":
            renames = ROOT / "tools" / "song-renames.json"
            duplicate_map = json.loads((ROOT / "tools" / "song-duplicates.json").read_text(encoding="utf-8"))
            body = json.dumps({
                "umas": sorted(p.name for p in (SITE / "umas").glob("*.webp")),
                "music": sorted(p.name for p in MUSIC.iterdir() if p.suffix.lower() in AUDIO_EXT),
                "art": sorted(p.name for p in (SITE / "art").glob("*.jpg")),
                "renamed": json.loads(renames.read_text(encoding="utf-8")) if renames.exists() else {},
                "duplicates": {alias: song for alias, song in duplicate_map.items()
                               if (MUSIC / alias).is_file() and (MUSIC / song).is_file()
                               and filecmp.cmp(MUSIC / alias, MUSIC / song, shallow=False)},
                "umaSongs": [n for n in (json.loads((SITE / "uma-songs.json").read_text(encoding="utf-8"))
                             if (SITE / "uma-songs.json").exists() else []) if (MUSIC / n).exists()],
            }).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        super().do_GET()

    def read_body(self):
        raw = self.headers.get("Content-Length")
        if raw is None or not raw.isdigit():
            self.send_error(411)
            return None
        return self.rfile.read(int(raw))

    def do_PUT(self):
        if m := CUT_PATH.match(urlparse(self.path).path):
            body = self.read_body()
            if body is None:
                return
            out = MAPS / m[1] / "visible.json"
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_bytes(body)
            self.send_json({"path": out.relative_to(ROOT).as_posix()})
            return
        if m := STAGE_PATH.match(urlparse(self.path).path):
            body = self.read_body()
            if body is None:
                return
            data = json.loads(body)
            out = MAPS / m[1] / "stage.json"
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
            self.send_json({"path": out.relative_to(ROOT).as_posix()})
            return
        if m := REJECT_PATH.match(urlparse(self.path).path):
            body = self.read_body()
            if body is None:
                return
            req = json.loads(body) if body else {"rejected": True}
            items = set(json.loads(REJECTED_STAGES.read_text(encoding="utf-8")) if REJECTED_STAGES.exists() else [])
            if req.get("rejected", True):
                items.add(m[1])
            else:
                items.discard(m[1])
            out_list = sorted(items)
            REJECTED_STAGES.write_text(json.dumps(out_list, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
            self.send_json({"id": m[1], "rejected": m[1] in items, "all": out_list})
            return
        if urlparse(self.path).path == "/dance-tags.json":
            body = self.read_body()
            if body is None:
                return
            data = json.loads(body)
            TAGS.write_text(json.dumps(data, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
            self.send_response(204)
            self.end_headers()
            return
        if urlparse(self.path).path in ("/dance-hit.json", "/dance-speed.json"):
            body = self.read_body()
            if body is None:
                return
            req = json.loads(body)
            dance = req.get("dance", "")
            if urlparse(self.path).path == "/dance-hit.json":
                fields = {"hit": req.get("hit")}
                ok = fields["hit"] is None or isinstance(fields["hit"], int)
            else:
                fields = {"slower": req.get("slower"), "faster": req.get("faster")}
                ok = all(v is None or (isinstance(v, (int, float)) and 0 <= v <= 1.5) for v in fields.values())
            if not isinstance(dance, str) or not re.fullmatch(r"[a-z0-9_]+", dance) or not ok:
                self.send_error(400)
                return
            o = json.loads(SYNC_OVERRIDES.read_text(encoding="utf-8")) if SYNC_OVERRIDES.exists() else {}
            entry = o.get(dance, {})
            entry = dict(entry) if isinstance(entry, dict) else {"hit": entry}
            for k, v in fields.items():
                if v is None:
                    entry.pop(k, None)
                else:
                    entry[k] = round(v, 3) if isinstance(v, float) else v
            if entry:
                o[dance] = entry
            else:
                o.pop(dance, None)
            SYNC_OVERRIDES.write_text(json.dumps(o, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
            run = subprocess.run(["node", "tools/dance_sync.mjs"], cwd=ROOT, capture_output=True, text=True)
            if run.returncode:
                self.send_error(500, run.stderr[-300:])
                return
            self.send_json(json.loads((SITE / "dance-sync.json").read_text(encoding="utf-8"))["dances"].get(dance))
            return
        out = (SITE / unquote(urlparse(self.path).path).lstrip("/")).resolve()
        if not out.is_relative_to(SITE / "thumbs") or out.suffix != ".webp":
            self.send_error(403)
            return
        body = self.read_body()
        if body is None:
            return
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(body)
        self.send_response(204)
        self.end_headers()


if __name__ == "__main__":
    print(f"Uma3d running at http://localhost:{PORT} - close this window to stop it.")
    # The page asks for dozens of files at once; the default backlog of 5 refused some of them
    # (ERR_CONNECTION_REFUSED on a module, and the page never started).
    ThreadingHTTPServer.request_queue_size = 128
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
