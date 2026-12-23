"""Builds full-size ("tall") character models from the game's asset bundles, for free mode's Tall toggle.

    tools/.venv/Scripts/python tools/tall.py [chara id | fnmatch pattern ...]
        -> site/tall/<chara id> <Name> - <Outfit>.glb  (no arguments: every chara), site/tall/index.json
    tools/.venv/Scripts/python tools/tall.py --outfits [chara id | fnmatch pattern ...]
        -> the charas' other outfits that have their own full-size body in the game and a mini on the
           site (same name, so they share its thumbnail; the page groups tall/index.json by chara id)
    tools/.venv/Scripts/python tools/tall.py --uniforms [chara id | fnmatch pattern ...]
        -> summer and winter Tracen uniforms for the Tall roster
    tools/.venv/Scripts/python tools/tall.py --basics [chara id | dress id | fnmatch pattern ...]
        -> gym uniform, summer and winter tracksuits (including alternate cuts), school swimsuit and swimsuit
    tools/.venv/Scripts/python tools/tall.py --extras [chara id | fnmatch pattern ...]
        -> tall-only models with no mini: the casual clothes (dress 9010xx, body bdy<id>_90) and the
           NPCs (chara 9001-9052, e.g. Tazuna, Speed Symboli; humans have no tail). thumbs.html?tall
           renders their thumbnails.
    tools/.venv/Scripts/python tools/tall.py --coat [chara id | fnmatch pattern ...]
        -> the shared winter coat (dress 26, body bdy0010_00) for the Tall roster; tall-only, no mini
    tools/.venv/Scripts/python tools/tall.py --yukata [chara id | fnmatch pattern ...]
        -> the shared Hot Springs Yukata (dress 33, body bdy0012_00) for the Tall roster, with each
           chara's bathing hair (head chr<id>_80) where the game has one; tall-only, no mini
    tools/.venv/Scripts/python tools/tall.py --shared [chara id | dress id | fnmatch pattern ...]
        -> the outfits every uma shares that aren't above (SHARED): the live and anniversary ones the
           minis have too, and the formal wear, each in the colour set nearest the uma's own colour
    tools/.venv/Scripts/python tools/tall.py --pajamas [chara id | fnmatch pattern ...]
        -> the shared pullover pajamas (dress 42, body bdy0014_00), tinted with a chara_dress_color_set
           (PAJAMA_COLOR_SET) the way the game's _MaskColorTex area map does it
    tools/.venv/Scripts/python tools/tall.py --refresh-materials [chara id | fnmatch pattern ...]
        -> updates the corrected textures in existing Tall GLBs without rebuilding their rigs
    tools/.venv/Scripts/python tools/tall.py --faces [fnmatch pattern ...]
        -> rewrites only the facialTargets of existing Tall GLBs (e.g. after a facial_targets change)

Each export combines the selected outfit body, the chara's own head (face, hair, eyes, brows,
cheek) and tail when present, merged by bone name the way mini.py does it. Full-size faces have
no expression atlas; they pose facial bones instead. The head's facial target asset gives every
eye/brow/mouth expression as bone offsets, and FACES maps the mini atlas cells the dances use
(tools/expressions.json, fortnite/tools/add_faces.py) to those expressions, so the same clips
drive both sizes. The offsets go in the GLB's extras as facialTargets (see site/umac.js).
"""
import fnmatch
import io
import json
import os
import struct
import sys
from collections import Counter
from functools import lru_cache
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
from PIL import Image

import convert
import mini
import umadb
import webp_models
from mini import Model, env, model_name

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "site" / "tall"
BASICS = [1, 3, 4, 6, 25]

# Gallop.Live.Cutt.LiveTimelineDefine enums: the order of the facial target asset's lists.
EYE = ("Base HalfA CloseA HalfB HalfC WaraiA WaraiB WaraiC WaraiD IkariA KanasiA DereA OdorokiA OdorokiB OdorokiC "
       "JitoA KusyoA UreiA RunA DrivenA XRange YRange EyeHideA SeriousA PupilA PupilB PupilC EyelidHideA EyelidHideB").split()
BROW = ("Base WaraiA WaraiB WaraiC WaraiD IkariA KanasiA DoyaA DereA OdorokiA OdorokiB JitoA KomariA KusyoA UreiA "
        "RunA RunB SeriousA SeriousB ShiwaA ShiwaB Offset_U Offset_D Offset_L Offset_R").split()
MOUTH = ("Base Normal CheekA_L CheekA_R WaraiA WaraiB WaraiC WaraiD WaraiE IkariA IkariB KanasiA DoyaA DereA "
         "OdorokiA OdorokiB JitoA KomariA KusyoA_L KusyoA_R KusyoB_L KusyoB_R UreiA TalkA_A_S TalkA_A_L TalkA_I_S "
         "TalkA_I_L TalkA_U_S TalkA_U_L TalkA_E_S TalkA_E_L TalkA_O_S TalkA_O_L TalkB_A_S TalkB_A_L TalkB_I_S "
         "TalkB_I_L TalkB_E_S TalkB_E_L RunA RunB DrivenA ToothHide TalkC_I TanA TanB TanC_L TanD_L TanC_R TanD_R "
         "Offset_U Offset_D Offset_L Offset_R Scale_U Scale_D LowAngle").split()

# Mini atlas cell -> full-size expression ({target: weight}), per part, matched by eye against the
# game's own targets (render them with a debug build that maps cell i to target i). Pairs the master
# database confirms (mini_face_type_data and face_type_data share labels) agree with these.
FACES = {
    "eye": {0: {}, 1: {"OdorokiA": 1}, 2: {"HalfA": 1}, 3: {"HalfB": 1}, 4: {"OdorokiA": 0.5},
            5: {"OdorokiA": 0.5}, 6: {"IkariA": 1}, 7: {"WaraiD": 1}, 8: {"CloseA": 1}, 9: {"WaraiA": 1},
            10: {"KusyoA": 1}, 11: {"CloseA": 1}, 12: {"OdorokiB": 1}, 13: {"OdorokiA": 1}, 14: {"EyeHideA": 1}},
    "brow": {0: {"WaraiA": 1}, 1: {}, 2: {"KomariA": 1}, 3: {"KanasiA": 1}, 4: {"JitoA": 1},
             5: {"IkariA": 1}, 6: {}, 7: {"OdorokiA": 1}, 8: {"DereA": 1}},
    "mouth": {0: {}, 1: {"WaraiA": 1}, 2: {"WaraiB": 1}, 3: {"IkariA": 1}, 4: {"KanasiA": 1},
              5: {"OdorokiA": 1}, 6: {"WaraiE": 1}, 7: {"WaraiE": 1}, 8: {"KusyoA_L": 1}, 9: {"WaraiD": 1},
              10: {"TalkA_O_S": 1}, 11: {"OdorokiB": 1}, 12: {"WaraiB": 1}, 13: {"KomariA": 1}, 14: {"JitoA": 1},
              15: {"WaraiA": 1}, 16: {"TalkA_A_S": 1}, 17: {"OdorokiB": 1}, 18: {"WaraiE": 0.6}},
}


def charas():
    """[(chara id, parts)] for every chara with a full-size head, racewear body and tail.

    The racewear (dress <id>01) picks its body and head variant: most are _00, but some charas'
    only racewear body is _01, with an _01 head to match (dress_data body_type_sub, head_sub_id)."""
    meta = umadb.meta()
    out = []
    for c, tail_id, b, h in umadb.master().execute(
            "select c.id, c.tail_model_id, coalesce(d.body_type_sub, 0), coalesce(d.head_sub_id, 0) from chara_data c "
            "left join dress_data d on d.id = c.id * 100 + 1 where c.id between 1001 and 2999 order by c.id"):
        tail = f"tail{tail_id:04}_00"
        body, head = f"bdy{c}_{b:02}", f"chr{c}_{h:02}"
        parts = {"body": f"3d/chara/body/{body}/pfb_{body}", "head": f"3d/chara/head/{head}/pfb_{head}",
                 "tail": f"3d/chara/tail/{tail}/pfb_{tail}",
                 "tailTexture": f"3d/chara/tail/{tail}/textures/tex_{tail}_{c}_diff"}
        if all(p in meta for p in parts.values()):
            out.append((c, parts))
    return out


def outfits():
    """[(chara id, dress id, parts)] for each non-racewear outfit with its own full-size body and head
    (bdy<id>_<sub>, chr<id>_<sub>) whose mini is on the site. Shared bodies (uniforms) aren't built."""
    meta = umadb.meta()
    site = set(json.loads((ROOT / "site" / "models" / "index.json").read_text(encoding="utf-8")))
    tails = dict(umadb.master().execute("select id, tail_model_id from chara_data"))
    out = []
    for d, c, b, h, tail_model, tail_sub in umadb.master().execute(
            "select id, chara_id, body_type_sub, head_sub_id, tail_model_id, tail_model_sub_id from dress_data "
            "where chara_id between 1001 and 1999 and id != chara_id * 100 + 1 order by chara_id, id"):
        if model_name(c, d) not in site or c not in tails:
            continue
        tail = f"tail{tail_model:04}_{tail_sub:02}" if tail_model > 0 else f"tail{tails[c]:04}_00"
        body, head = f"bdy{c}_{b:02}", f"chr{c}_{h:02}"
        parts = {"body": f"3d/chara/body/{body}/pfb_{body}", "head": f"3d/chara/head/{head}/pfb_{head}",
                 "tail": f"3d/chara/tail/{tail}/pfb_{tail}"}
        # Exclusive tails carry their own diffuse in the material bundle.
        if tail_model <= 0:
            parts["tailTexture"] = f"3d/chara/tail/{tail}/textures/tex_{tail}_{c}_diff"
        if all(p in meta for p in parts.values()):
            out.append((c, d, parts))
    return out


def uniforms(dress_ids=mini.UNIFORMS):
    """Resolve shared bodies with each character's proportions, textures and accessories."""
    db = umadb.master()
    meta = umadb.meta()
    roster = {int(p.name.split(" ", 1)[0]) for p in OUT.glob("*.glb")}
    slots = ", ".join("?" for _ in dress_ids)
    dresses = db.execute(
        f"select id, body_type, body_type_sub, body_setting, head_sub_id from dress_data where id in ({slots}) order by id",
        dress_ids).fetchall()
    out = []
    for c, height, shape, bust, skin, tail_id, attach_id in db.execute(
            "select id, height, shape, bust, skin, tail_model_id, attachment_model_id "
            "from chara_data where tail_model_id > 0 order by id"):
        if c not in roster:
            continue
        tail = f"tail{tail_id:04}_00"
        for d, kind, sub, setting, head_sub in dresses:
            if d in BASICS and not 1001 <= c <= 2999:
                continue
            body, head = f"bdy{kind:04}_{sub:02}", f"chr{c}_{head_sub:02}"
            base = f"3d/chara/body/{body}"
            # These outfits use separate prefab and diffuse variants in the asset index.
            variant = 1 if d in (3, 6) else 0 if d == 25 else setting
            tex_dir = "textures/offline" if d == 1 else "textures"
            tex_variant = 0 if d in BASICS else setting
            color = "_00" if d in (1, 25, 50) else ""
            if d in SHARED:
                variant = tex_variant = 0
            parts = {
                "body": f"{base}/pfb_{body}_{variant:02}_{height}_{shape}_{bust}",
                "bodyTexture": f"{base}/{tex_dir}/tex_{body}_{tex_variant:02}_{skin}_{bust}{color}_diff",
                "bodyBustCloth": f"{base}/clothes/pfb_{body}_bust{bust}_cloth00",
                "head": f"3d/chara/head/{head}/pfb_{head}",
                "tail": f"3d/chara/tail/{tail}/pfb_{tail}",
                "tailTexture": f"3d/chara/tail/{tail}/textures/tex_{tail}_{c}_diff",
            }
            attach = f"attach{c}_{attach_id:02}"
            accessory = f"3d/chara/attach/{attach}/pfb_{attach}_{kind:04}_{sub:02}"
            if attach_id >= 0 and accessory in meta:
                parts["attach"] = accessory
            if d in FORMAL:
                parts["colorSet"] = formal_color(c, d)
            if d == YUKATA_DRESS and parts["head"] not in meta: # no bathing hair of her own: her usual
                parts["head"] = f"3d/chara/head/chr{c}_00/pfb_chr{c}_00"
            out.append((c, d, parts))
            if d in mini.ALT_OUTFIT_NAMES:
                alternate = f"{base}/pfb_{body}_{mini.ALT_BODY_VARIANT:02}_{height}_{shape}_{bust}"
                if alternate in meta:
                    out.append((c, d, {**parts, "body": alternate, "bodyVariant": mini.ALT_BODY_VARIANT}))
    return out


COAT_DRESS = 26  # winter coat over the winter uniform skirt (bdy0010_00), same file layout as the uniforms
# Formal wear ships white, with colour sets in chara_dress_color_set: which of a set's colours shows most.
FORMAL = {34: "color_b1", 35: "color_b2", 37: "color_g2", 38: "color_b2", 39: "color_b2", 40: "color_g2"}
SHARED = (31, 32, 50, 51, 52, 56, 57, 58, *range(101, 114), *FORMAL)
YUKATA_DRESS = 33  # hot spring yukata (bdy0012_00)
PAJAMA_DRESS = 42
PAJAMA_COLOR_SET = 420100  # yellow top, checked pants (area map 01), carrot emblem


def pajamas(color_set=PAJAMA_COLOR_SET):
    """[(chara id, dress id, parts)] for the shared pajamas on the Tall roster, with each chara's
    body size, skin and ear attachment (dress_data body_setting doesn't pick the prefab here: only _00 ships)."""
    db = umadb.master()
    meta = umadb.meta()
    roster = {int(p.name.split(" ", 1)[0]) for p in OUT.glob("*.glb")}
    kind, sub, head_sub = db.execute("select body_type, body_type_sub, head_sub_id from dress_data where id = ?",
                                     (PAJAMA_DRESS,)).fetchone()
    body = f"bdy{kind:04}_{sub:02}"
    base = f"3d/chara/body/{body}"
    out = []
    for c, height, shape, bust, skin, tail_id, attach_id in db.execute(
            "select id, height, shape, bust, skin, tail_model_id, attachment_model_id "
            "from chara_data where tail_model_id > 0 and id between 1001 and 2999 order by id"):
        if c not in roster:
            continue
        tail, head = f"tail{tail_id:04}_00", f"chr{c}_{head_sub:02}"
        parts = {
            "body": f"{base}/pfb_{body}_00_{height}_{shape}_{bust}",
            "bodyTexture": f"{base}/textures/tex_{body}_00_{skin}_{bust}_diff",
            "bodyBustCloth": f"{base}/clothes/pfb_{body}_bust{bust}_cloth00",
            "head": f"3d/chara/head/{head}/pfb_{head}",
            "tail": f"3d/chara/tail/{tail}/pfb_{tail}",
            "tailTexture": f"3d/chara/tail/{tail}/textures/tex_{tail}_{c}_diff",
            "colorSet": color_set,
        }
        attach = f"3d/chara/attach/attach{c}_{attach_id:02}/pfb_attach{c}_{attach_id:02}_{kind:04}_{sub:02}"
        if attach_id >= 0 and attach in meta:
            parts["attach"] = attach
        if all(p in meta for k, p in parts.items() if isinstance(p, str)):
            out.append((c, PAJAMA_DRESS, parts))
    return out


def formal_color(c, d):
    """The colour set of formal dress `d` nearest chara `c`'s own colour (by hue and strength more than by lightness)."""
    def lab(h):
        r = np.array([int(h.lstrip("#")[i:i + 2], 16) / 255 for i in (0, 2, 4)])
        r = np.where(r > 0.04045, ((r + 0.055) / 1.055) ** 2.4, r / 12.92)
        x = np.cbrt(np.array([[.4122, .5363, .0515], [.2119, .6807, .1074], [.0883, .2817, .6300]]) @ r)
        return np.array([[.2105, .7936, -.0041], [1.9780, -2.4286, .4506], [.0259, .7828, -.8087]]) @ x * [0.3, 1, 1]
    db = umadb.master()
    own = lab(db.execute("select image_color_main from chara_data where id = ?", (c,)).fetchone()[0])
    return min(db.execute(f"select id, {FORMAL[d]} from chara_dress_color_set where dress_id = ? order by id", (d,)),
               key=lambda row: np.linalg.norm(lab(row[1]) - own))[0]


def dress_tint(parts):
    """(name, image): the body diffuse multiplied by its chara_dress_color_set through the area map.

    Each area map channel picks a colour pair: 0.5 leaves the texel alone, 1 multiplies by color_?1,
    0 by color_?2 (values between blend toward white, which draws the plaid on the pants)."""
    row = umadb.master().execute("select area_map_id, color_r1, color_r2, color_g1, color_g2, color_b1, color_b2 "
                                 "from chara_dress_color_set where id = ?", (parts["colorSet"],)).fetchone()
    area, colors = row[0], [np.array([int(h[i:i + 2], 16) / 255 for i in (1, 3, 5)]) for h in row[1:]]
    path = parts["bodyTexture"]
    body = path.split("/")[3]
    diffuse = mini.texture(path).convert("RGBA")
    mask = mini.texture(f"3d/chara/body/{body}/textures/tex_{body}_00_0_0_{area:02}_area").convert("RGB")
    mask = np.asarray(mask.resize(diffuse.size, Image.Resampling.BILINEAR), np.float32) / 255
    rgba = np.asarray(diffuse, np.float32) / 255
    tint = np.ones(mask.shape, np.float32)
    for ch in range(3):
        m = mask[..., ch:ch + 1]
        hi, lo = np.clip(2 * m - 1, 0, 1), np.clip(1 - 2 * m, 0, 1)
        tint *= (1 - hi + hi * colors[2 * ch]) * (1 - lo + lo * colors[2 * ch + 1])
    # The chest patch (green channel 0) carries a print: the _base map's blue channel draws the carrot.
    # The game shows it as the top's colour (b1) with the carrot in g1, not as a plain color_g2 block.
    patch = (mask[..., 1] < 0.25)[..., None]
    if parts["colorSet"] // 10000 == PAJAMA_DRESS and patch.any():
        # Only skin 0 ships a _base map per bust; the print is the same for every skin.
        bust = path.rsplit("_", 2)[-2]
        print_ = np.asarray(mini.texture(f"3d/chara/body/{body}/textures/tex_{body}_00_0_{bust}_base").convert("RGBA")
                            .resize(diffuse.size, Image.Resampling.BILINEAR), np.float32)[..., 2:3] / 255
        tint = np.where(patch, colors[4] * (1 - print_) + colors[2] * print_, tint)
    rgba[..., :3] *= tint
    image = Image.fromarray(np.rint(rgba * 255).astype(np.uint8), "RGBA")
    return f"{path.rsplit('/', 1)[-1]}_{parts['colorSet']}", image


def extras():
    """[(chara id, dress id, parts)] for the tall-only outfits: casual clothes and NPCs (see the docstring)."""
    meta = umadb.meta()
    tails = dict(umadb.master().execute("select id, tail_model_id from chara_data"))
    out = []
    for d, c, b, h in umadb.master().execute(
            "select id, chara_id, body_type_sub, head_sub_id from dress_data where id between 901000 and 901999 "
            "or (chara_id between 9001 and 9099 and id = chara_id * 100 + 1) order by chara_id, id"):
        body, head = f"bdy{c}_{b:02}", f"chr{c}_{h:02}"
        parts = {"body": f"3d/chara/body/{body}/pfb_{body}", "head": f"3d/chara/head/{head}/pfb_{head}"}
        if tails.get(c, -1) > 0:
            tail = f"tail{tails[c]:04}_00"
            parts |= {"tail": f"3d/chara/tail/{tail}/pfb_{tail}",
                      "tailTexture": f"3d/chara/tail/{tail}/textures/tex_{tail}_{c}_diff"}
        if all(p in meta for p in parts.values()):
            out.append((c, d, parts))
    return out


MOUTH_BASE_LIMIT = 0.02  # metres: a Base pose further than this from the bind pose is a reparented bone, not a pose


def mouth_base(targets, rest):
    """The mouth's Base pose as offsets from the bind pose, one {bone: v} per face group.

    The game puts every facial bone in its Base pose (absolute values) before it adds an expression's
    offsets, and sums Euler angles before turning them into a rotation. Base mostly equals the bind
    pose, but not for the fang bone (Mouth_sub_01*: about 7 mm further back, so fangs sat in front of
    the lip on open mouths) or the tongue. rest: {bone: (Unity local position, rotation is identity)}."""
    groups = []
    for group in targets[MOUTH.index("Base")]["_faceGroupInfo"]:
        g = {}
        for t in group["_trsArray"]:
            if t["_path"] not in rest:
                continue
            pos, plain = rest[t["_path"]]
            dp = np.array([t["_position"][k] for k in "xyz"]) - pos
            rot = np.array([t["_rotation"][k] for k in "xyz"]) if plain else np.zeros(3)
            if np.abs(dp).max() < MOUTH_BASE_LIMIT and max(np.abs(dp).max(), np.abs(rot).max()) > 1e-6:
                g[t["_path"]] = np.concatenate([dp, rot, np.zeros(3)])
        groups.append(g)
    return groups


def facial_targets(head, rest=None):
    """{eye|brow|mouth: {cell: [[bone, dx, dy, dz, rx, ry, rz, sx, sy, sz] ...] or [L list, R list]}}.

    Positions are glTF-space offsets from the bone's rest position; rotations are Maya euler degrees
    in Unity space (umac.js turns them like the ears); scales add to the rest scale. With rest (see
    mouth_base), mouth cells include the mouth's Base pose, as in the game."""
    data = next(t for o in env(head).objects if o.type.name == "MonoBehaviour"
                for t in [o.read_typetree()] if "_eyeTarget" in t)
    lists = {"eye": (data["_eyeTarget"], EYE), "brow": (data["_eyebrowTarget"], BROW), "mouth": (data["_mouthTarget"], MOUTH)}
    out = {}
    for part, (targets, names) in lists.items():
        out[part] = {}
        base = mouth_base(targets, rest) if part == "mouth" and rest else None
        for cell, mix in FACES[part].items():
            groups = [dict(g) for g in base] if base else None
            for name, w in mix.items():
                info = targets[names.index(name)]["_faceGroupInfo"]
                if groups is None:
                    groups = [{} for _ in info]
                for g, group in zip(groups, info):
                    for t in group["_trsArray"]:
                        v = np.array([t["_position"][k] for k in "xyz"] + [t["_rotation"][k] for k in "xyz"]
                                     + ([t["_scale"][k] for k in "xyz"] if t["_isValidScaleTransform"] else [0, 0, 0]))
                        g[t["_path"]] = g.get(t["_path"], 0) + v * w
            # Groups are right then left for eyes and brows; the mouth has one.
            sides = [[[bone, -v[0], *v[1:]] for bone, v in g.items() if np.abs(v).max() > 1e-7]
                     for g in (groups or [{}])]
            out[part][cell] = [[[b, *map(float, v)] for b, *v in s] for s in sides]
    return out


def cloth(c, parts):
    """The game's spring bones for the full-size model (see mini.cloth_data)."""
    body, head = (parts[k].split("/")[3] for k in ("body", "head"))
    tail = parts["tail"].split("/")[3] if "tail" in parts else None
    return mini.cloth_data([f"3d/chara/body/{body}/clothes/pfb_{body}_cloth00",
                            f"3d/chara/head/{head}/clothes/pfb_{head}_cloth00"]
                           + ([f"3d/chara/tail/{tail}/clothes/pfb_{tail}_cloth00"] if tail else [])
                           # Shared bodies have one bust spring prefab per bust size; a character's own body has one.
                           + [parts.get("bodyBustCloth") or f"3d/chara/body/{body}/clothes/pfb_{body}_bust_cloth00"],
                           f"3d/chara/body/{body}/clothes/ast_{body}_skirt00")


MOUTH_PUSH = 0.03  # how much further back the mouth's inside is depth-tested (view units, like the brows' pull)


def material_maps(material, bundles):
    """Resolve a material's texture PPtrs, including maps stored in sibling bundles."""
    objects = {obj.path_id: obj for bundle in bundles for obj in bundle.objects if obj.type.name == "Texture2D"}
    return {slot: objects[ref["m_Texture"]["m_PathID"]]
            for slot, ref in material["m_SavedProperties"]["m_TexEnvs"]
            if ref["m_Texture"]["m_PathID"] in objects}


def sample_mask(mask, uv):
    """Bilinear sampling at Unity UVs, with clamp addressing for the eye masks."""
    xy = uv * [mask.shape[1], -mask.shape[0]] + [-0.5, mask.shape[0] - 0.5]
    low = np.floor(xy).astype(int)
    frac = xy - low
    x, y = low.T
    tx, ty = frac.T
    x0, x1 = x.clip(0, mask.shape[1] - 1), (x + 1).clip(0, mask.shape[1] - 1)
    y0, y1 = y.clip(0, mask.shape[0] - 1), (y + 1).clip(0, mask.shape[0] - 1)
    return (1 - ty) * ((1 - tx) * mask[y0, x0] + tx * mask[y0, x1]) + ty * (
        (1 - tx) * mask[y1, x0] + tx * mask[y1, x1])


@lru_cache(maxsize=None)
def eye_texture(prefab):
    """Bake Gallop's two neutral catchlights onto the diffuse atlas using the eye submesh's UV1."""
    materials = mini.materials(prefab)
    for obj in env(prefab).objects:
        if obj.type.name != "SkinnedMeshRenderer":
            continue
        renderer = obj.read()
        for slot, ptr in enumerate(renderer.m_Materials):
            material, bundle = materials.get(ptr.path_id, ({}, None))
            if not material.get("m_Name", "").endswith("_eye"):
                continue
            maps = material_maps(material, [bundle, *(me for _, me in materials.values()),
                                            *(env(dep) for dep in umadb.deps(prefab) if "/textures/" in dep)])
            mask_slots = [maps[key] for key in ("_High0Tex", "_High1Tex") if key in maps]
            if not mask_slots or "_MainTex" not in maps:
                return {}
            masks = [np.asarray(obj.read().image.getchannel("R")) for obj in mask_slots]
            diffuse = maps["_MainTex"].read().image.convert("RGBA")
            cutoff = dict(material["m_SavedProperties"]["m_Floats"]).get("_Limit", 0.5) * 255
            mesh = mini.MeshHandler(renderer.m_Mesh.read())
            mesh.process()
            if mesh.m_UV1 is None:
                return {}
            uv0 = np.asarray(mesh.m_UV0)[:, :2]
            uv1 = np.asarray(mesh.m_UV1)[:, :2]
            uv0 = uv0 * [0.25 * diffuse.width, -diffuse.height] + [0, diffuse.height]
            pixels = np.array(diffuse)
            for tri in mesh.get_triangles()[slot]:
                # Work in atlas pixels so the distinct highlight placement in each iris is preserved.
                a, b, c = uv0[list(tri)]
                axes = np.column_stack((b - a, c - a))
                if abs(np.linalg.det(axes)) < 1e-8:
                    continue
                lo = np.maximum(np.floor(np.minimum(np.minimum(a, b), c)).astype(int), 0)
                hi = np.minimum(np.ceil(np.maximum(np.maximum(a, b), c)).astype(int), diffuse.size)
                y, x = np.mgrid[lo[1]:hi[1], lo[0]:hi[0]]
                coords = np.column_stack((x.ravel(), y.ravel()))
                bary = (coords + 0.5 - a) @ np.linalg.inv(axes).T
                inside = (bary >= -1e-6).all(axis=1) & (bary.sum(axis=1) <= 1 + 1e-6)
                x, y = coords[inside].T
                u, v, w = uv1[list(tri)]
                uv = u + bary[inside] @ np.stack((v - u, w - u))
                white = np.logical_or.reduce([sample_mask(mask, uv) > cutoff for mask in masks])
                pixels[y[white], x[white], :3] = 255
            name = material["m_Name"]
            return {name: (f'{name.removeprefix("mtl_")}_catchlights', Image.fromarray(pixels))}
    return {}


@lru_cache(maxsize=None)
def curren_sleeves(prefab):
    materials = mini.materials(prefab)
    name = "mtl_bdy1038_90_Alpha0"
    material, bundle = next((m, e) for m, e in materials.values() if m["m_Name"] == name)
    maps = material_maps(material, [bundle, *(me for _, me in materials.values())])
    diffuse = maps["_MainTex"].read().image.convert("RGBA")
    mask = maps["_TripleMaskMap"].read().image.getchannel("B")
    mask = mask.resize(diffuse.size, Image.Resampling.LANCZOS)
    cutoff = dict(material["m_SavedProperties"]["m_Floats"])["_Cutoff"]
    # The body's alpha shader discards below cutoff and remaps the surviving blue mask to 0..1.
    opacity = np.clip((np.asarray(mask) / 255 - cutoff) / (1 - cutoff), 0, 1)
    diffuse.putalpha(Image.fromarray(np.rint(np.asarray(diffuse.getchannel("A")) * opacity).astype(np.uint8)))
    return {name: ("tex_bdy1038_90_sheer", diffuse)}


@lru_cache(maxsize=None)
def named_texture(path):
    return path.rsplit("/", 1)[-1], mini.texture(path)


@lru_cache(maxsize=None)
def glow_textures(prefab):
    """{material: (name, diffuse with its emission map added)}: the minis' textures have their neon and lights
    painted in, but full-size materials keep them in _EmissiveTex, which the game's shader adds on top."""
    materials = mini.materials(prefab)
    bundles = [*(me for _, me in materials.values()), *(env(d) for d in umadb.deps(prefab) if "/textures/" in d)]
    out = {}
    for material, _ in materials.values():
        maps = material_maps(material, bundles)
        if "_EmissiveTex" not in maps:
            continue
        name = material["m_Name"]
        diffuse = maps.get("_MainTex")
        if diffuse is None and name.endswith("_face"):  # set at runtime (see build)
            diffuse = next((o for b in bundles for o in b.objects if o.type.name == "Texture2D"
                            and o.read().m_Name == f"tex_{name.removeprefix('mtl_')}_diff"), None)
        glow = maps["_EmissiveTex"].read().image.convert("RGB")
        if diffuse is None or np.asarray(glow).max() <= 8:
            continue
        diffuse = diffuse.read()
        image = diffuse.image.convert("RGBA")
        color = dict(material["m_SavedProperties"]["m_Colors"]).get("_EmissiveColor", dict.fromkeys("rgb", 1))
        pixels = np.array(image).astype(np.float32)
        pixels[..., :3] += np.asarray(glow.resize(image.size, Image.Resampling.BILINEAR)) * np.float32([color[k] for k in "rgb"])
        out[name] = (f"{diffuse.m_Name}_glow", Image.fromarray(np.rint(pixels.clip(0, 255)).astype(np.uint8)))
    return out


def corrected_textures(parts, dress):
    textures = {**glow_textures(parts["body"]), **glow_textures(parts["head"]), **eye_texture(parts["head"])}
    if "colorSet" in parts:
        textures[f"mtl_{parts['body'].split('/')[3]}"] = dress_tint(parts)
    if dress == 901038:
        textures.update(curren_sleeves(parts["body"]))
    if dress == 1:
        body = parts["body"].split("/")[3]
        bust = parts["body"].rsplit("_", 1)[-1]
        base = f"3d/chara/body/{body}/textures"
        # Waku (trim) and zekken (bib) use separate UV atlases from the shirt and skin.
        textures[f"mtl_{body}_0"] = named_texture(f"{base}/offline/tex_{body}_00_waku0_diff")
        textures[f"mtl_{body}_2"] = named_texture(f"{base}/zekken/tex_{body}_zekken0_{bust}_diff")
    return textures


def build(c, parts, out_path, dress=None):
    head = parts["head"].split("/")[3]  # chr<id>_<variant>
    textures = {}
    # The face's diffuse usually lives in the brow material's bundle (the game sets it at runtime),
    # or in a standalone /textures/ dependency bundle when the head has no separate brow material.
    for menv in (en for group in ((me for _, me in mini.materials(parts["head"]).values()),
                                  (env(d) for d in umadb.deps(parts["head"]) if "/textures/" in d)) for en in group):
        for o in menv.objects:
            if o.type.name == "Texture2D" and o.read().m_Name == f"tex_{head}_face_diff":
                textures[f"mtl_{head}_face"] = (o.read().m_Name, o.read().image)
                break
        if f"mtl_{head}_face" in textures:
            break
    if "bodyTexture" in parts:
        body = parts["body"].split("/")[3]
        slots = ("_1",) if dress == 1 else ("", "_Alpha0") if dress == 25 else ("",)
        for slot in slots:
            textures[f"mtl_{body}{slot}"] = parts["bodyTexture"]
    if "tailTexture" in parts:
        tail = parts["tail"].split("/")[3]
        textures[f"mtl_{tail}"] = parts["tailTexture"]
    textures.update(corrected_textures(parts, dress))

    model = Model()
    for prefab in (parts[k] for k in ("body", "head", "tail", "attach") if k in parts):
        model.add(prefab, textures)
    meshes = []
    for m in model.meshes:
        if m[0].startswith("M_Tear"):
            continue  # tears only show in crying scenes
        if m[7].endswith("_eye"):
            # The eye texture is a 4-column atlas of iris variants; the game's eye shader squeezes the
            # UVs into one column (column 0 is the default iris).
            uv = m[3].copy()
            idx = np.unique(m[6])
            uv[idx, 0] *= 0.25
            m = m[:3] + (uv,) + m[4:]
        if m[0] == "M_Face" and m[7].endswith("_face"):
            # The mouth's inside (tongue, teeth, cavity) is part of the face mesh. The game masks it
            # to the mouth's opening, so a tongue its expressions push forward (the "O" mouth) never
            # pokes through the lips; umac.js gets the same by drawing it as if further back.
            joints, w, tris = m[4], m[5], m[6]
            dom = joints[np.arange(len(w)), w.argmax(1)]
            inner = np.array([str(d).startswith(("Tongue", "Tooth", "Mouth_In")) for d in dom])
            mouth = inner[tris].any(1)
            if mouth.any():
                meshes.append(m[:6] + (tris[mouth], f"mtl_{head}_mouth") + m[8:])
                m = m[:6] + (tris[~mouth],) + m[7:]
        meshes.append(m)
    model.meshes = meshes
    ears = f"sourceresources/3d/chara/head/{head}/facial/ast_{head}_ear_target"
    if ears not in umadb.meta():  # casual heads (chr<id>_90) share the chara's main head's ears
        ears = f"sourceresources/3d/chara/head/chr{c}_00/facial/ast_chr{c}_00_ear_target"
    model.write(out_path, {"earTargets": convert.ear_targets(name=ears),
                           "facialTargets": facial_targets(parts["head"], model_rest(model)), "cloth": cloth(c, parts),
                           "chara": c, "dress": dress or c * 100 + 1, "parts": parts, "tall": True},
                # The game draws brows over the fringe; umac.js pulls their depth toward the camera.
                {f"mtl_{head}_mayu": {"depthPull": 0.05}, f"mtl_{head}_mouth": {"depthPull": -MOUTH_PUSH}})
    return model


def model_rest(model):
    """{bone: (Unity local position, rotation is identity)} from a Model's skeleton (see mouth_base)."""
    return {n: (local[:3, 3].copy(), bool(np.allclose(local[:3, :3] / np.linalg.norm(local[:3, :3], axis=0), np.eye(3), atol=1e-5)))
            for n, (_, local) in model.bones.items()}


def glb_rest(gltf):
    """model_rest from a built GLB's nodes (glTF mirrors X)."""
    return {n["name"]: (np.array(n.get("translation", [0, 0, 0])) * [-1, 1, 1],
                        bool(np.allclose(np.abs(n.get("rotation", [0, 0, 0, 1])[3]), 1, atol=1e-6)))
            for n in gltf["nodes"] if "name" in n}


def patch_extras(path, update):
    """Rewrite a GLB's JSON chunk only: update(gltf) edits it in place. Whole, then swapped in."""
    data = path.read_bytes()
    js_len, = struct.unpack_from("<I", data, 12)
    gltf = json.loads(data[20:20 + js_len])
    update(gltf)
    js = json.dumps(gltf, separators=(",", ":"), ensure_ascii=False).encode()
    js += b" " * (-len(js) % 4)
    rest = data[20 + js_len:]
    tmp = path.with_name(path.name + ".tmp")  # a failed write leaves the model as it was
    tmp.write_bytes(struct.pack("<III", 0x46546C67, 2, 12 + 8 + len(js) + len(rest))
                    + struct.pack("<II", len(js), 0x4E4F534A) + js + rest)
    os.replace(tmp, path)


def write_indexes():
    files = sorted(p.stem for p in OUT.glob("*.glb"))
    (OUT / "index.json").write_text(json.dumps(files, indent=1, ensure_ascii=False), encoding="utf-8")
    # The master database stores centimeters in scale. Its height column selects a body prefab size.
    roster = {int(name.split(" ", 1)[0]) for name in files}
    heights = {c: cm for c, cm in umadb.master().execute("select id, scale from chara_data order by id")
               if c in roster and cm > 0}
    (OUT / "heights.json").write_text(json.dumps(heights, indent=1) + "\n", encoding="utf-8")


def material_webp(image):
    output = io.BytesIO()
    image.save(output, "WEBP", lossless=True, exact=True)
    return output.getvalue()


def refresh_materials(path, encoded):
    """Replace only affected images, preserving the shipped mesh, rig and facial pose data."""
    doc, binary = webp_models.read_glb(path)
    metadata = doc["extras"]
    corrections = corrected_textures(metadata["parts"], metadata["dress"])
    materials = doc["materials"]
    maps = [m["pbrMetallicRoughness"].get("baseColorTexture") for m in materials]
    usage = Counter(t["index"] for t in maps if t is not None)
    images, textures, views = (doc[key] for key in ("images", "textures", "bufferViews"))
    replacements, split = {}, {}
    for material, old_map in zip(materials, maps):
        if old_map is None or material["name"] not in corrections:
            continue
        name, image = corrections[material["name"]]
        texture_index = old_map["index"]
        texture = textures[texture_index]
        source = texture.get("source") if "source" in texture else texture["extensions"][webp_models.EXT]["source"]
        if images[source].get("name") == name:
            continue
        # Materials that share an image and all get the same new one can keep sharing it.
        kept = any(m is not None and m["index"] == texture_index and corrections.get(other["name"], ("",))[0] != name
                   for other, m in zip(materials, maps))
        if name in split:
            old_map["index"] = split[name]
            continue
        if usage[texture_index] > 1 and kept:
            # Body/sleeves and the gym pieces used to share an image. Keep the original body map.
            texture_index, source = len(textures), len(images)
            textures.append({"sampler": texture["sampler"]})
            images.append({"bufferView": len(views)})
            views.append({"buffer": 0})
            old_map["index"] = split[name] = texture_index
        else:
            texture.pop("source", None)
        textures[texture_index].setdefault("extensions", {})[webp_models.EXT] = {"source": source}
        images[source].update(name=name, mimeType="image/webp")
        if name not in encoded:
            encoded[name] = material_webp(image)
        replacements[images[source]["bufferView"]] = encoded[name]
        if not name.endswith("_glow"):  # a glow keeps its diffuse's transparency
            material["alphaMode"] = "BLEND" if name == "tex_bdy1038_90_sheer" else "OPAQUE"
            material.pop("alphaCutoff", None)
    if not replacements:
        return False
    for key in ("extensionsUsed", "extensionsRequired"):
        doc[key] = sorted(set(doc.get(key, [])) | {webp_models.EXT})
    output = bytearray()
    for index, view in enumerate(views):
        if index in replacements:
            data = replacements[index]
        else:
            start = view.get("byteOffset", 0)
            data = binary[start:start + view["byteLength"]]
        output += b"\0" * (-len(output) % 4)
        view.update(byteOffset=len(output), byteLength=len(data))
        output += data
    doc["buffers"][0]["byteLength"] = len(output)
    webp_models.write_glb(path, doc, bytes(output))
    return True


def main():
    if sys.argv[1:2] == ["--cloth"]:  # only (re)write the spring bones of models already built
        for i, path in enumerate(p for p in sorted(OUT.glob("*.glb"))
                                 if not sys.argv[2:] or any(fnmatch.fnmatch(p.stem, a) for a in sys.argv[2:])):
            data = path.read_bytes()
            js_len, = struct.unpack_from("<I", data, 12)
            gltf = json.loads(data[20:20 + js_len])
            gltf["scenes"][0].setdefault("extras", {})["cloth"] = cloth(gltf["extras"]["chara"], gltf["extras"]["parts"])
            js = json.dumps(gltf, separators=(",", ":"), ensure_ascii=False).encode()
            js += b" " * (-len(js) % 4)
            rest = data[20 + js_len:]
            tmp = path.with_name(path.name + ".tmp")  # whole, then swapped in: a failed write leaves the model as it was
            tmp.write_bytes(struct.pack("<III", 0x46546C67, 2, 12 + 8 + len(js) + len(rest))
                            + struct.pack("<II", len(js), 0x4E4F534A) + js + rest)
            os.replace(tmp, path)
            print(f"[{i + 1}] {path.name}", flush=True)
        return
    if sys.argv[1:2] == ["--faces"]:  # only (re)write the facial targets of models already built
        for i, path in enumerate(p for p in sorted(OUT.glob("*.glb"))
                                 if not sys.argv[2:] or any(fnmatch.fnmatch(p.stem, a) for a in sys.argv[2:])):
            def update(gltf):
                extras = gltf.get("extras", {})
                head = (extras.get("parts") or gltf["scenes"][0]["extras"]["parts"])["head"]
                gltf["scenes"][0]["extras"]["facialTargets"] = facial_targets(head, glb_rest(gltf))
            patch_extras(path, update)
            print(f"[{i + 1}] {path.name}", flush=True)
        return
    if "--refresh-materials" in sys.argv[1:]:
        args = [a for a in sys.argv[1:] if a != "--refresh-materials"]
        paths = [p for p in sorted(OUT.glob("*.glb")) if not args or
                 any(p.name.split(" ", 1)[0] == a or fnmatch.fnmatch(p.stem, a) for a in args)]
        failures, updated = [], 0
        encoded = {}
        for path in paths:
            try:
                updated += refresh_materials(path, encoded)
            except Exception as e:
                failures.append(path.name)
                print(f"{path.name}: {type(e).__name__}: {e}", flush=True)
        print(f"{updated}/{len(paths)} materials refreshed, {len(failures)} failed", flush=True)
        if failures:
            sys.exit(1)
        return
    OUT.mkdir(parents=True, exist_ok=True)
    mini.face_parts = lambda go, tris, pos, uv: [(tris, None)]  # no expression atlas here
    basics = "--basics" in sys.argv[1:]
    args = [a for a in sys.argv[1:] if a not in ("--outfits", "--extras", "--uniforms", "--basics", "--pajamas", "--coat", "--yukata", "--shared")]
    todo = (outfits() if "--outfits" in sys.argv[1:] else extras() if "--extras" in sys.argv[1:]
            else uniforms() if "--uniforms" in sys.argv[1:]
            else pajamas() if "--pajamas" in sys.argv[1:]
            else uniforms([COAT_DRESS]) if "--coat" in sys.argv[1:]
            else uniforms([YUKATA_DRESS]) if "--yukata" in sys.argv[1:]
            else uniforms(SHARED) if "--shared" in sys.argv[1:]
            else uniforms(BASICS) if basics
            else [(c, c * 100 + 1, parts) for c, parts in charas()])
    if args:
        todo = [(c, d, parts) for c, d, parts in todo
                if any(a == str(c) or ((basics or "--shared" in sys.argv[1:]) and a == str(d)) or fnmatch.fnmatch(model_name(c, d, parts), a)
                       for a in args)]
    for i, (c, d, parts) in enumerate(todo, 1):
        out = OUT / (model_name(c, d, parts) + ".glb")
        try:
            with TemporaryDirectory(dir=OUT) as tmp:
                staged = Path(tmp) / out.name
                model = build(c, parts, staged, d)
                staged.replace(out)
        except Exception as e:  # a bundle the game hasn't downloaded, or an asset this builder can't read
            print(f"[{i}/{len(todo)}] {out.name}: skipped ({type(e).__name__}: {e})", flush=True)
            continue
        print(f"[{i}/{len(todo)}] {out.name}: {len(model.bones)} bones, {out.stat().st_size / 1e6:.1f} MB", flush=True)
    write_indexes()


if __name__ == "__main__":
    main()
