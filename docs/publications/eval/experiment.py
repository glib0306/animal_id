"""ABIS baseline evaluation on distinct animals (Wikimedia Commons photos) with synthetic perturbations.

usage: python -I experiment.py <abis_root> <photos_dir> <out.json>

What it measures (and what it does not):
* Impostor scores: cosine similarity between DIFFERENT photographed animals of the same species
  (distinct Commons photos; near-duplicates removed by dHash). Real, not simulated.
* Perturbation scores: similarity between a photo and edited copies of the same photo
  (crop, light, rotation, blur, JPEG). This is an UPPER BOUND on real genuine performance:
  a second real photo of the same animal (new pose, day, background) is much harder.
* Open-set simulation with the ABIS decision rule (accept 0.92, review 0.82, margin 0.03).
* Detection acceptance and CPU timing of the full pipeline.
"""
import io
import json
import os
import random
import sys
import time

import numpy as np
from PIL import Image, ImageEnhance, ImageFilter

ROOT, PHOTOS, OUT = sys.argv[1:4]
sys.path.insert(0, os.path.join(ROOT, "ai_engine"))
from abis_ai import pipeline, quality  # noqa: E402

random.seed(7)
ACCEPT, REVIEW, MARGIN = 0.92, 0.82, 0.03
meta = json.load(open(os.path.join(PHOTOS, "meta.json"), encoding="utf8"))


def jpeg(img, q=92):
    b = io.BytesIO()
    img.convert("RGB").save(b, "JPEG", quality=q)
    return b.getvalue()


def perturb(img, kind):
    w, h = img.size
    if kind == "crop":
        f = random.uniform(0.85, 0.93)
        cw, ch = int(w * f), int(h * f)
        x, y = random.randint(0, w - cw), random.randint(0, h - ch)
        return jpeg(img.crop((x, y, x + cw, y + ch)))
    if kind == "light":
        im = ImageEnhance.Brightness(img).enhance(random.choice([0.7, 0.8, 1.2, 1.3]))
        return jpeg(ImageEnhance.Contrast(im).enhance(random.uniform(0.8, 1.2)))
    if kind == "rotate":
        return jpeg(img.rotate(random.choice([-8, -5, 5, 8]), resample=Image.BILINEAR, expand=False, fillcolor=(128, 128, 128)))
    if kind == "blur":
        return jpeg(img.filter(ImageFilter.GaussianBlur(1.5)))
    if kind == "jpeg":
        return jpeg(img, 40)
    if kind == "combined":
        f = random.uniform(0.85, 0.93)
        cw, ch = int(w * f), int(h * f)
        x, y = random.randint(0, w - cw), random.randint(0, h - ch)
        im = img.crop((x, y, x + cw, y + ch)).rotate(random.choice([-5, 5]), resample=Image.BILINEAR, fillcolor=(128, 128, 128))
        im = ImageEnhance.Brightness(im).enhance(random.choice([0.8, 1.2]))
        return jpeg(im.filter(ImageFilter.GaussianBlur(1.0)), 60)
    raise ValueError(kind)


KINDS = ["crop", "light", "rotate", "blur", "jpeg", "combined"]


def one_subject(data):
    t = time.time()
    r = pipeline.analyze(data, "body")
    dt = time.time() - t
    if not r["quality"]["ok"]:
        return None, "quality", dt, r
    if not r["subjects"]:
        return None, "no_animal", dt, r
    if len(r["subjects"]) > 1:
        return None, "several", dt, r
    return np.asarray(r["subjects"][0]["embedding"], dtype=np.float32), "ok", dt, r


items, status, times, coco = [], {}, [], {}
keys = sorted(meta)
for i, k in enumerate(keys):
    m = meta[k]
    data = open(os.path.join(PHOTOS, m["file"]), "rb").read()
    e, st, dt, r = one_subject(data)
    times.append(dt)
    s = status.setdefault(m["species"], {"ok": 0, "no_animal": 0, "several": 0, "quality": 0})
    s[st] += 1
    if e is None:
        continue
    det = r["subjects"][0].get("detection") or {}
    lab = det.get("label") or det.get("coco_class") or "?"
    coco.setdefault(m["species"], {}).setdefault(str(lab), 0)
    coco[m["species"]][str(lab)] += 1
    items.append({"key": k, "species": m["species"], "author": m["author"], "dhash": r["dhash"], "emb": e,
                  "img": Image.open(io.BytesIO(data)).convert("RGB")})
    if i % 25 == 0:
        print(i, "/", len(keys), flush=True)

# Drop near-duplicate photos (same picture uploaded twice): dHash distance <= 6.
def ham(a, b):
    return bin(int(a, 16) ^ int(b, 16)).count("1")

kept = []
for it in items:
    if any(ham(it["dhash"], o["dhash"]) <= 6 for o in kept):
        continue
    kept.append(it)
items = kept

# Perturbed copies (two random kinds + 'combined' per photo, to keep CPU time reasonable).
genuine = {k: [] for k in KINDS}
fta = {k: 0 for k in KINDS}
probes = []  # (item index, embedding) for open-set simulation
for idx, it in enumerate(items):
    for kind in random.sample(KINDS[:-1], 2) + ["combined"]:
        e, st, dt, _ = one_subject(perturb(it["img"], kind))
        if e is None:
            fta[kind] += 1
            continue
        genuine[kind].append(float(np.dot(e, it["emb"])))
        probes.append((idx, e))
    if idx % 25 == 0:
        print("perturb", idx, "/", len(items), flush=True)

# Impostor scores: all pairs of distinct photos within a species.
E = np.stack([it["emb"] for it in items])
S = E @ E.T
imp_same, imp_cross = [], []
for a in range(len(items)):
    for b in range(a + 1, len(items)):
        (imp_same if items[a]["species"] == items[b]["species"] else imp_cross).append(float(S[a, b]))

gen_all = [x for k in KINDS for x in genuine[k]]


def rate(xs, t, above=True):
    xs = np.asarray(xs)
    return float(np.mean(xs >= t)) if above else float(np.mean(xs < t))


grid = [round(x, 2) for x in np.arange(0.50, 1.0001, 0.01)]
curve = [{"t": t, "far": rate(imp_same, t), "frr": rate(gen_all, t, False)} for t in grid]
eer = min(curve, key=lambda c: abs(c["far"] - c["frr"]))

# Open-set simulation: 70% of animals enrolled (one photo each), 30% never enrolled.
order = list(range(len(items)))
random.shuffle(order)
cut = int(len(order) * 0.7)
gal, held = set(order[:cut]), set(order[cut:])
gidx = sorted(gal)
G = E[gidx]
sp = [items[i]["species"] for i in gidx]


def decide(vec, species):
    sims = G @ vec
    cand = [(float(sims[j]), gidx[j]) for j in range(len(gidx)) if sp[j] == species]
    cand.sort(reverse=True)
    if not cand:
        return "unknown", None
    best, who = cand[0]
    second = cand[1][0] if len(cand) > 1 else -1.0
    if best >= ACCEPT and best - second >= MARGIN:
        return "confirmed", who
    if best >= REVIEW:
        return "uncertain", who
    return "unknown", who


known = {"confirmed_right": 0, "confirmed_wrong": 0, "uncertain": 0, "unknown": 0, "rank1": 0, "n": 0}
for idx, e in probes:
    if idx not in gal:
        continue
    d, who = decide(e, items[idx]["species"])
    known["n"] += 1
    known["rank1"] += int(who == idx)
    if d == "confirmed":
        known["confirmed_right" if who == idx else "confirmed_wrong"] += 1
    else:
        known[d] += 1
unseen = {"confirmed_wrong": 0, "uncertain": 0, "unknown": 0, "n": 0}
for idx in held:
    for e in [items[idx]["emb"]] + [pe for (pi, pe) in probes if pi == idx]:
        d, who = decide(e, items[idx]["species"])
        unseen["n"] += 1
        unseen["confirmed_wrong" if d == "confirmed" else d] += 1

per_species = {}
for it in items:
    per_species.setdefault(it["species"], 0)
    per_species[it["species"]] += 1


def summ(xs):
    xs = np.asarray(xs)
    return {"n": int(len(xs)), "mean": float(xs.mean()) if len(xs) else None, "p05": float(np.percentile(xs, 5)) if len(xs) else None,
            "p50": float(np.median(xs)) if len(xs) else None, "p95": float(np.percentile(xs, 95)) if len(xs) else None,
            "max": float(xs.max()) if len(xs) else None, "min": float(xs.min()) if len(xs) else None}


hist_bins = [round(x, 2) for x in np.arange(0.0, 1.0001, 0.02)]
res = {
    "photos_downloaded": len(meta), "photos_used": len(items), "per_species_used": per_species,
    "detection_status": status, "detected_class": coco,
    "time_s": summ(times), "genuine": {k: summ(v) for k, v in genuine.items()}, "genuine_all": summ(gen_all),
    "failure_to_acquire": fta, "impostor_same_species": summ(imp_same), "impostor_cross_species": summ(imp_cross),
    "far_at_accept": rate(imp_same, ACCEPT), "far_at_review": rate(imp_same, REVIEW),
    "frr_at_accept": rate(gen_all, ACCEPT, False), "frr_at_review": rate(gen_all, REVIEW, False),
    "eer": eer, "curve": curve, "open_set_known": known, "open_set_unseen": unseen,
    "hist_genuine": np.histogram(gen_all, bins=hist_bins)[0].tolist(),
    "hist_impostor": np.histogram(imp_same, bins=hist_bins)[0].tolist(), "hist_bins": hist_bins,
    "cpu_threads": os.cpu_count(),
}
json.dump(res, open(OUT, "w"), indent=1)
print(json.dumps({k: v for k, v in res.items() if k not in ("curve", "hist_genuine", "hist_impostor", "hist_bins")}, indent=1))
