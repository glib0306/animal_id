"""Download freely licensed animal photos from Wikimedia Commons for the ABIS sample animals.

usage: python -I fetch_photos.py <out_dir> <groups.json>
groups.json: [{"species": "cattle", "breed": "Jersey", "n": 11}, ...]
Writes <out_dir>/<species>/<pageid>.jpg and <out_dir>/meta.json (title, author, licence, source URL, query).
"""
import html
import json
import os
import re
import sys
import time

import requests

OUT, GROUPS = sys.argv[1], sys.argv[2]
UA = {"User-Agent": "ABIS-sample-builder/0.1 (offline livestock demo; one-off download)"}
API = "https://commons.wikimedia.org/w/api.php"
WORD = {"cattle": "cow", "buffalo": "water buffalo", "sheep": "sheep", "goat": "goat", "pig": "pig", "horse": "horse",
        "donkey": "donkey", "camel": "dromedary camel", "chicken": "chicken", "duck": "duck", "goose": "goose",
        "turkey": "domestic turkey", "rabbit": "domestic rabbit"}
OK_LIC = re.compile(r"^(public domain|pd|cc0|cc[ -]by(-sa)?[ -][0-9.]+)", re.I)
BAD = re.compile(r"drawing|illustration|painting|engraving|map|stamp|logo|diagram|skull|skeleton|meat|statue|sculpture|"
                 r"toy|museum|coin|poster|cartoon|icon|plate|book|scan|figurine|dish|food|cooked|roast|recipe|egg", re.I)

meta_path = os.path.join(OUT, "meta.json")
meta = json.load(open(meta_path, encoding="utf8")) if os.path.exists(meta_path) else {}
seen = set(meta)
# files written by an interrupted run without a meta entry have no licence record: drop them
for sp in os.listdir(OUT) if os.path.isdir(OUT) else []:
    d = os.path.join(OUT, sp)
    if os.path.isdir(d):
        for f in os.listdir(d):
            if f[:-4] not in meta:
                os.remove(os.path.join(d, f))


def save():
    json.dump(meta, open(meta_path, "w", encoding="utf8"), indent=1)


def get(url, params=None):
    """GET with polite back-off: Commons answers 429 or 'too busy' under load."""
    for attempt in range(6):
        try:
            r = requests.get(url, params=params, headers=UA, timeout=90)
            if r.status_code == 429:
                wait = int(r.headers.get("Retry-After", "0") or 0) or 20 * (attempt + 1)
                print("  429, waiting", wait, "s")
                time.sleep(wait)
                continue
            r.raise_for_status()
            if params is not None:
                j = r.json()
                if "error" in j:
                    print("  api error", j["error"].get("code"), "- retry")
                    time.sleep(15 * (attempt + 1))
                    continue
                return j
            return r
        except Exception as e:
            print("  retry", e.__class__.__name__, str(e)[:120])
            time.sleep(10 * (attempt + 1))
    return None


def search(q, limit):
    params = {"action": "query", "format": "json", "generator": "search", "gsrsearch": q + " filetype:bitmap",
              "gsrnamespace": 6, "gsrlimit": limit, "prop": "imageinfo", "iiprop": "url|extmetadata|size|mime",
              "iiurlwidth": 960}  # a standard Wikimedia thumbnail step
    j = get(API, params)
    return list((j.get("query") or {}).get("pages", {}).values()) if j else []


def clean(s):
    return html.unescape(re.sub(r"<[^>]+>", "", s or "")).strip()


def take(species, q, want):
    got = 0
    os.makedirs(os.path.join(OUT, species), exist_ok=True)
    for p in sorted(search(q, min(50, want * 3 + 6)), key=lambda x: x.get("index", 0)):
        if got >= want:
            break
        key = str(p["pageid"])
        ii = (p.get("imageinfo") or [{}])[0]
        em = ii.get("extmetadata") or {}
        lic = clean((em.get("LicenseShortName") or {}).get("value"))
        if key in seen or ii.get("mime") != "image/jpeg" or ii.get("width", 0) < 640 or BAD.search(p["title"]):
            continue
        if not OK_LIC.match(lic):
            continue
        if ii.get("width", 1) / max(ii.get("height", 1), 1) < 0.9:  # skip portrait shots: whole animals are wider than tall
            continue
        path = os.path.join(OUT, species, key + ".jpg")
        r = get(ii["thumburl"])
        if r is None or r.content[:3] != b"\xff\xd8\xff":
            print("  download failed", p["title"])
            continue
        open(path, "wb").write(r.content)
        seen.add(key)
        meta[key] = {"species": species, "query": q, "file": os.path.relpath(path, OUT), "title": p["title"],
                     "author": clean((em.get("Artist") or {}).get("value"))[:200] or "unknown",
                     "license": lic, "license_url": (em.get("LicenseUrl") or {}).get("value", ""),
                     "source": ii.get("descriptionurl", "")}
        got += 1
        save()
        time.sleep(3)
    save()
    return got


for g in json.load(open(GROUPS, encoding="utf8")):
    sp, breed, n = g["species"], g.get("breed"), g["n"]
    want = n + max(2, (n + 1) // 2)  # spares: ABIS rejects some (no animal found, several animals, too alike)
    q = (breed + " " + WORD[sp]) if breed and breed.lower() not in ("standard donkey",) else WORD[sp]
    have = sum(1 for m in meta.values() if m["query"] == q)
    if have >= want:
        print(sp, breed or "-", "-> already", have)
        continue
    want -= have
    got = take(sp, q, want)
    if got < want:
        got += take(sp, WORD[sp] + " farm animal", want - got)
    print(sp, breed or "-", "->", got, "photos")
print("total", len(meta))
