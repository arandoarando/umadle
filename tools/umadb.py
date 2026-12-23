"""Reads Umamusume game assets the same way UmaViewer does.

Uses UmaViewer's Config.json for the game path and keys, and its bundled
sqlite3mc_x64.dll to open the encrypted asset index (a copy of it, never the original).
"""
import ctypes
import os
import json
import shutil
import sqlite3
import struct
import tempfile
from functools import cache
from pathlib import Path

import numpy as np

UMAVIEWER = Path(os.environ.get("UMAVIEWER", Path(__file__).resolve().parent.parent / "UmaViewer"))  # env: another copy
CONFIG = json.loads((UMAVIEWER / "Config.json").read_text(encoding="utf-8"))
GAME = Path(CONFIG["MainPath"])


@cache
def meta():
    """Asset name -> (hash file name, int64 bundle key)."""
    return {n: (h, e) for n, h, e, _ in query("SELECT n,h,e,d FROM a")}


@cache
def deps(name):
    """Asset names this bundle depends on (materials' textures, shared shaders...)."""
    return [d for d in (_deps().get(name) or "").split(";") if d]


@cache
def _deps():
    return {n: d for n, _, _, d in query("SELECT n,h,e,d FROM a")}


@cache
def query(sql):
    """Rows of a query on the asset index; text columns as str, integers as int."""
    lib = ctypes.CDLL(str(UMAVIEWER / "UmaViewer_Data/Plugins/x86_64/sqlite3mc_x64.dll"))
    lib.sqlite3mc_config.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_int]
    lib.sqlite3_errmsg.restype = ctypes.c_char_p
    lib.sqlite3_column_text.restype = ctypes.c_char_p
    lib.sqlite3_column_int64.restype = ctypes.c_int64

    base = bytes.fromhex(CONFIG["DBBaseKeyText"])
    db_key = CONFIG["GlobalDBKeyText"] if CONFIG["Region"] == 0 else CONFIG["DBKeyText"]
    key = bytes(b ^ base[i % 13] for i, b in enumerate(bytes.fromhex(db_key)))

    with tempfile.TemporaryDirectory() as tmp:
        copy = Path(tmp) / "meta"
        shutil.copyfile(GAME / "meta", copy)
        db, st = ctypes.c_void_p(), ctypes.c_void_p()
        assert lib.sqlite3_open_v2(str(copy).encode(), ctypes.byref(db), 1, None) == 0
        try:
            lib.sqlite3mc_config(db, b"cipher", 3)
            assert lib.sqlite3_key(db, key, len(key)) == 0
            if lib.sqlite3_prepare_v2(db, sql.encode(), -1, ctypes.byref(st), None):
                raise RuntimeError(lib.sqlite3_errmsg(db).decode())
            rows = []
            while lib.sqlite3_step(st) == 100:
                rows.append(tuple(
                    lib.sqlite3_column_int64(st, i) if lib.sqlite3_column_type(st, i) == 1
                    else (lib.sqlite3_column_text(st, i) or b"").decode()
                    for i in range(lib.sqlite3_column_count(st))))
            lib.sqlite3_finalize(st)
        finally:
            lib.sqlite3_close(db)
    return rows


CDN = "https://prd-storage-game-umamusume.akamaized.net/dl/resources/Windows/assetbundles/"


def fetch(name):
    """Download this asset's bundle into the game's dat folder if the game hasn't yet (as UmaViewer's
    DownloadMissingResources does: same CDN, same content-hashed file). True if it's there now."""
    import urllib.request
    h, _ = meta()[name]
    path = GAME / "dat" / h[:2] / h
    if path.exists():
        return True
    req = urllib.request.Request(CDN + h[:2] + "/" + h, headers={"User-Agent": "UnityPlayer"})
    try:
        data = urllib.request.urlopen(req, timeout=60).read()
    except OSError:
        return False
    if not data.startswith(b"UnityFS"):
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".part")
    tmp.write_bytes(data)
    tmp.replace(path)
    return True


def bundle(name):
    """Decrypted bytes of the asset bundle with this asset name (downloaded first if missing)."""
    if name in meta():
        fetch(name)
    h, e = meta()[name]
    data = np.frombuffer((GAME / "dat" / h[:2] / h).read_bytes(), np.uint8).copy()
    if e:
        # Same as UmaViewer's AssetBundleDecryptor: XOR from byte 256 with the per-file key.
        kb = np.frombuffer(struct.pack("<q", e), np.uint8)
        k = (np.frombuffer(bytes.fromhex(CONFIG["ABKeyText"]), np.uint8)[:, None] ^ kb).ravel()
        data[256:] ^= np.resize(k, len(data))[256:]
    return data.tobytes()


@cache
def master():
    """The game's master database (plain SQLite), opened from a temporary copy."""
    copy = Path(tempfile.gettempdir()) / "uma3d_master.mdb"
    shutil.copyfile(GAME / "master" / "master.mdb", copy)
    return sqlite3.connect(copy)


def find(prefix):
    return sorted(n for n in meta() if n.startswith(prefix))
