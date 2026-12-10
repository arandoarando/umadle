"""Batch-convert Dark Souls 2: SotFS and Dark Souls 3 iconic locations using tools/souls_export/SoulsExport.exe."""
import os, re, shutil, subprocess, sys, tempfile
sys.path.insert(0, os.path.dirname(__file__))
import source_to_glb as s1
import qa_glb

EXE = os.path.join(s1.ROOT, "tools", "souls_export", "bin", "Release", "net10.0", "SoulsExport.exe")

DS2_GAME = r"F:\SteamLibrary\steamapps\common\Dark Souls II Scholar of the First Sin\Game"
DS2_MAPS = [
    ("m10_04_00_00", "Majula"),
    ("m10_31_00_00", "Heide's Tower of Flame"),
    ("m10_10_00_00", "Forest of Fallen Giants"),
    ("m10_16_00_00", "The Lost Bastille"),
    ("m10_19_00_00", "Iron Keep"),
    ("m20_21_00_00", "Drangleic Castle"),
    ("m10_27_00_00", "Dragon Aerie & Shrine"),
    ("m50_37_00_00", "Frozen Eleum Loyce"),
]

DS3_GAME = r"F:\SteamLibrary\steamapps\common\DARK SOULS III\Game"
DS3_MAPS = [
    ("m40_00_00_00", "Firelink Shrine"),
    ("m30_00_00_00", "High Wall of Lothric"),
    ("m37_00_00_00", "Irithyll & Anor Londo"),
    ("m30_01_00_00", "Lothric Castle"),
    ("m34_01_00_00", "Grand Archives"),
    ("m32_00_00_00", "Archdragon Peak"),
    ("m41_00_00_00", "Kiln of the First Flame"),
    ("m51_00_00_00", "The Ringed City"),
]


def run_game(mode, game_dir, game_title, maps, filter_ids=None):
    chosen = [(mid, name) for mid, name in maps if not filter_ids or mid in filter_ids]
    tmp_dir = os.path.join(tempfile.gettempdir(), f"souls_out_{mode}")
    os.makedirs(tmp_dir, exist_ok=True)
    cmd = [EXE, mode, game_dir, tmp_dir] + [mid for mid, _ in chosen]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace")
    spots = {}
    cur_mid = None
    for line in proc.stdout:
        print(line, end="", flush=True)
        m_id = re.match(r"==\s+\w+\s+(m\d+_\d+_\d+_\d+)", line)
        if m_id:
            cur_mid = m_id.group(1)
        m_sp = re.search(r"spot=\[([-\d.]+),\s*([-\d.]+),\s*([-\d.]+)\]", line)
        if m_sp and cur_mid:
            spots[cur_mid] = [round(float(m_sp.group(1)), 2), round(float(m_sp.group(2)), 2), round(float(m_sp.group(3)), 2)]
    rc = proc.wait()
    if rc != 0:
        raise RuntimeError(f"SoulsExport exited {rc}")

    all_ok = True
    for mid, display in chosen:
        src = os.path.join(tmp_dir, f"{mode}-{mid}.glb")
        if not os.path.exists(src):
            print(f"MISSING OUTPUT: {src}")
            all_ok = False
            continue
        fname = f"{mode}-{s1.slug(display)}.glb"
        dst = os.path.join(s1.ROOT, "site", "placer-models", fname)
        shutil.move(src, dst)
        ok = qa_glb.check_glb(dst)
        all_ok = all_ok and ok
        spot = spots.get(mid)
        s1.index_add(fname, display, game_title, f"{game_dir.replace(chr(92), '/')}/{mid}", spot)
        print(f"  indexed {fname} spot={spot}")
    shutil.rmtree(tmp_dir, ignore_errors=True)
    return all_ok


if __name__ == "__main__":
    mode = sys.argv[1].lower()
    filter_ids = set(sys.argv[2:]) if len(sys.argv) > 2 else None
    if mode == "ds2":
        ok = run_game("ds2", DS2_GAME, "Dark Souls II", DS2_MAPS, filter_ids)
    elif mode == "ds3":
        ok = run_game("ds3", DS3_GAME, "Dark Souls III", DS3_MAPS, filter_ids)
    else:
        raise SystemExit("Usage: souls_batch.py <ds2|ds3> [mapIds...]")
    sys.exit(0 if ok else 1)
