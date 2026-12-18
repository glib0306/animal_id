"""Fallback downloader using Commons categories (no CirrusSearch). Same filters, meta format and back-off as fetch_photos.py.
usage: python -I fetch_cat.py <out_dir> <groups.json>"""
import sys, os, json, time
sys.argv = [sys.argv[0], sys.argv[1], sys.argv[2]]
HERE = os.path.dirname(os.path.abspath(__file__))
src = open(os.path.join(HERE, "fetch_photos.py"), encoding="utf8").read()
src = src[:src.index("for g in json.load(")]  # reuse helpers only
exec(compile(src, "fetch_photos.py", "exec"))

CAT = {("chicken", "Leghorn"): "Leghorn", ("chicken", "Rhode Island Red"): "Rhode Island Red", ("chicken", None): "Chickens",
       ("donkey", "Standard donkey"): "Equus asinus", ("duck", "Pekin"): "American Pekin",
       ("goat", "Boer"): "Boer goat", ("goat", "Nubian"): "Anglo-Nubian", ("goat", "Saanen"): "Saanen Goat", ("goat", None): "Goats",
       ("goose", "Embden"): "Geese", ("horse", "Thoroughbred"): "Thoroughbred", ("horse", "Jeju"): "Jeju horse", ("horse", None): "Horses",
       ("pig", "Duroc"): "Duroc pig", ("pig", "Landrace"): "Landrace pig", ("pig", "Large White"): "Large White pig", ("pig", None): "Pigs",
       ("rabbit", "New Zealand White"): "New Zealand rabbits", ("rabbit", "Rex"): "Rex rabbit",
       ("sheep", "Dorper"): "Dorper Sheep", ("sheep", "Merino"): "Merino (breed)", ("sheep", "Suffolk"): "Suffolk sheep",
       ("turkey", "Broad Breasted White"): "Broad Breasted White",
       ("cattle", "Angus"): "Aberdeen Angus", ("cattle", "Hanwoo"): "Cows", ("cattle", "Holstein Friesian"): "Holstein Friesian cattle",
       ("cattle", "Jersey"): "Jersey cattle", ("cattle", "Simmental"): "Simmental cattle", ("cattle", None): "Cows"}
FALLBACK = {"chicken": "Chickens", "goat": "Goats", "horse": "Horses", "pig": "Pigs", "sheep": "Sheep", "turkey": "Turkeys",
            "goose": "Geese", "duck": "American Pekin", "rabbit": "Rex rabbit", "donkey": "Equus asinus", "cattle": "Cows"}


def search(q, limit):  # override: q is a category name here
    params = {"action": "query", "format": "json", "generator": "categorymembers", "gcmtitle": "Category:" + q,
              "gcmtype": "file", "gcmlimit": 50, "prop": "imageinfo", "iiprop": "url|extmetadata|size|mime", "iiurlwidth": 960}
    j = get(API, params)
    return list((j.get("query") or {}).get("pages", {}).values()) if j else []


for g in json.load(open(GROUPS, encoding="utf8")):
    sp, breed, n = g["species"], g.get("breed"), g["n"]
    if (sp, breed) not in CAT:
        continue
    want = n + max(2, (n + 1) // 2)
    q = CAT[(sp, breed)]
    have = sum(1 for m in meta.values() if m["query"] == q and m["species"] == sp)
    if have >= want:
        print(sp, breed, "-> already", have); continue
    got = take(sp, q, want - have)
    if have + got < want and FALLBACK.get(sp) and FALLBACK[sp] != q:
        got += take(sp, FALLBACK[sp], want - have - got)
    print(sp, breed or "-", "->", got, "photos", flush=True)
print("total", len(meta))
