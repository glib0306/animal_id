"""Build the ABIS publications as PDF: thesis, journal article and user guide.

usage: python -I build.py [thesis|paper|userguide ...]

Each <doc>.html may contain markers:
  <!--KEY-->        replaced by parts/<doc>/<KEY>.html when that file exists
  <!--TOC-->        table of contents with page numbers (two printing passes)
  <!--DATE-->       month and year of the build
  {{fmt:path}}      a number from data/experiment.json, e.g. {{pct:far_at_accept}} or {{f3:eer.t}}
Charts img/scores.svg and img/farfrr.svg are drawn from data/experiment.json.
PDFs are printed by Microsoft Edge (headless) and written to the project root.
"""
import datetime
import html
import json
import os
import re
import subprocess
import sys
import unicodedata

from pypdf import PdfReader, PdfWriter

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
EDGE = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
DOCS = {"thesis": "PHDthesis.pdf", "paper": "SCIjournal.pdf", "userguide": "userguide.pdf"}
TITLES = {"thesis": "Offline Multi-Species Animal Biometric Identification for Livestock Farms (PhD thesis)",
          "paper": "An offline, open-set biometric identification system for multi-species livestock",
          "userguide": "ABIS User Guide"}
EXP_PATH = os.path.join(HERE, "data", "experiment.json")
EXP = json.load(open(EXP_PATH, encoding="utf8")) if os.path.exists(EXP_PATH) else None


# ---------------------------------------------------------------- numbers
def lookup(path):
    v = EXP
    for k in path.split("."):
        v = v[int(k)] if isinstance(v, list) else v[k]
    return v


def fill_numbers(text):
    def one(m):
        fmt, path = m.group(1), m.group(2)
        if EXP is None:
            raise SystemExit("data/experiment.json is missing but the text uses {{%s:%s}}" % (fmt, path))
        v = lookup(path)
        if fmt == "pct":
            return "%.1f%%" % (100 * v)
        if fmt == "int":
            return "{:,}".format(int(v))
        if fmt in ("f1", "f2", "f3"):
            return ("%." + fmt[1] + "f") % v
        raise SystemExit("unknown format " + fmt)
    return re.sub(r"\{\{(\w+):([\w.]+)\}\}", one, text)


# ---------------------------------------------------------------- charts
FONT = 'font-family="Calibri, Segoe UI, sans-serif"'
GEN, IMP, INK, GRID = "#109a4a", "#1f5fbf", "#222", "#d5dbe5"


def svg_scores():
    """Histogram of same-species impostor and perturbation-genuine scores, as shares of each set."""
    bins = EXP["hist_bins"]
    g, i = EXP["hist_genuine"], EXP["hist_impostor"]
    gs, is_ = max(sum(g), 1), max(sum(i), 1)
    g = [x / gs for x in g]
    i = [x / is_ for x in i]
    lo = 0.30  # nothing interesting below; both sets are empty there in practice
    k0 = next(k for k, b in enumerate(bins) if b >= lo - 1e-9)
    W, H, L, R, T, B = 620, 270, 48, 14, 16, 40
    top = max(max(g[k0:]), max(i[k0:]))
    top = (int(top * 20) + 1) / 20.0
    x = lambda v: L + (v - lo) / (1 - lo) * (W - L - R)
    y = lambda v: T + (H - T - B) * (1 - v / top)
    out = ['<svg xmlns="http://www.w3.org/2000/svg" width="%d" height="%d" viewBox="0 0 %d %d" %s font-size="11">' % (W, H, W, H, FONT)]
    steps = int(round(top / 0.05))
    for s in range(steps + 1):
        v = s * 0.05
        out.append('<line x1="%d" x2="%d" y1="%.1f" y2="%.1f" stroke="%s" stroke-width="0.7"/>' % (L, W - R, y(v), y(v), GRID))
        out.append('<text x="%d" y="%.1f" text-anchor="end" fill="%s">%d%%</text>' % (L - 5, y(v) + 4, INK, round(v * 100)))
    for k in range(k0, len(bins) - 1):
        bw = x(bins[k + 1]) - x(bins[k])
        for vals, col, off in ((i, IMP, 0.0), (g, GEN, 0.5)):
            v = vals[k]
            if v > 0:
                out.append('<rect x="%.1f" y="%.1f" width="%.1f" height="%.1f" fill="%s" opacity="0.85"/>' %
                           (x(bins[k]) + off * bw + 0.5, y(v), bw / 2 - 1, y(0) - y(v), col))
    for t in [lo + 0.1 * s for s in range(int(round((1 - lo) / 0.1)) + 1)]:
        out.append('<text x="%.1f" y="%d" text-anchor="middle" fill="%s">%.1f</text>' % (x(t), H - B + 15, INK, t))
    for th, name in ((0.82, "review 0.82"), (0.92, "accept 0.92")):
        out.append('<line x1="%.1f" x2="%.1f" y1="%d" y2="%d" stroke="#c0392b" stroke-dasharray="4 3"/>' % (x(th), x(th), T, H - B))
        out.append('<text x="%.1f" y="%d" text-anchor="end" fill="#c0392b" font-size="10">%s</text>' % (x(th) - 3, T + 10, name))
    out.append('<text x="%d" y="%d" text-anchor="middle" fill="%s">cosine similarity</text>' % ((L + W - R) / 2, H - 6, INK))
    out.append('<rect x="%d" y="%d" width="10" height="10" fill="%s"/><text x="%d" y="%d" fill="%s">different animals, same species (n = %s)</text>' %
               (L + 8, T + 2, IMP, L + 22, T + 11, INK, "{:,}".format(EXP["impostor_same_species"]["n"])))
    out.append('<rect x="%d" y="%d" width="10" height="10" fill="%s"/><text x="%d" y="%d" fill="%s">edited copy of the same photo (n = %s)</text>' %
               (L + 8, T + 18, GEN, L + 22, T + 27, INK, "{:,}".format(EXP["genuine_all"]["n"])))
    out.append("</svg>")
    return "\n".join(out)


def svg_farfrr():
    c = EXP["curve"]
    W, H, L, R, T, B = 620, 260, 48, 14, 16, 40
    x = lambda t: L + (t - 0.5) / 0.5 * (W - L - R)
    y = lambda v: T + (H - T - B) * (1 - v)
    out = ['<svg xmlns="http://www.w3.org/2000/svg" width="%d" height="%d" viewBox="0 0 %d %d" %s font-size="11">' % (W, H, W, H, FONT)]
    for s in range(5):
        v = s * 0.25
        out.append('<line x1="%d" x2="%d" y1="%.1f" y2="%.1f" stroke="%s" stroke-width="0.7"/>' % (L, W - R, y(v), y(v), GRID))
        out.append('<text x="%d" y="%.1f" text-anchor="end" fill="%s">%d%%</text>' % (L - 5, y(v) + 4, INK, v * 100))
    for s in range(6):
        t = 0.5 + 0.1 * s
        out.append('<text x="%.1f" y="%d" text-anchor="middle" fill="%s">%.1f</text>' % (x(t), H - B + 15, INK, t))
    for key, col, name in (("far", IMP, "FAR (different animal accepted)"), ("frr", GEN, "FRR (edited copy rejected)")):
        pts = " ".join("%.1f,%.1f" % (x(p["t"]), y(p[key])) for p in c)
        out.append('<polyline points="%s" fill="none" stroke="%s" stroke-width="2"/>' % (pts, col))
    for th, name in ((0.82, "review"), (0.92, "accept")):
        out.append('<line x1="%.1f" x2="%.1f" y1="%d" y2="%d" stroke="#c0392b" stroke-dasharray="4 3"/>' % (x(th), x(th), T, H - B))
        out.append('<text x="%.1f" y="%d" text-anchor="end" fill="#c0392b" font-size="10">%s</text>' % (x(th) - 3, H - B - 4, name))
    e = EXP["eer"]
    out.append('<circle cx="%.1f" cy="%.1f" r="4" fill="none" stroke="%s" stroke-width="1.5"/>' % (x(e["t"]), y((e["far"] + e["frr"]) / 2), INK))
    out.append('<text x="%.1f" y="%.1f" fill="%s" font-size="10">EER</text>' % (x(e["t"]) + 6, y((e["far"] + e["frr"]) / 2) - 6, INK))
    out.append('<line x1="%d" x2="%d" y1="%d" y2="%d" stroke="%s" stroke-width="2"/><text x="%d" y="%d" fill="%s">FAR: different animals scored at or above the threshold</text>' %
               (L + 150, L + 170, T + 8, T + 8, IMP, L + 176, T + 12, INK))
    out.append('<line x1="%d" x2="%d" y1="%d" y2="%d" stroke="%s" stroke-width="2"/><text x="%d" y="%d" fill="%s">FRR: edited copies scored below the threshold</text>' %
               (L + 150, L + 170, T + 24, T + 24, GEN, L + 176, T + 28, INK))
    out.append('<text x="%d" y="%d" text-anchor="middle" fill="%s">decision threshold</text>' % ((L + W - R) / 2, H - 6, INK))
    out.append("</svg>")
    return "\n".join(out)


# ---------------------------------------------------------------- contents
def norm(s):
    s = unicodedata.normalize("NFKC", html.unescape(re.sub(r"<[^>]+>", "", s)))  # NFKC splits the fi/fl ligatures
    return re.sub(r"[^0-9a-z]", "", s.lower())


def headings(doc_html):
    """h1 of every non-front chapter, and numbered h2 (e.g. '2.3 ...') under them."""
    out = []
    for m in re.finditer(r'<section class="chapter( refs)?">(.*?)</section>', doc_html, re.S):
        for h in re.finditer(r"<(h[12])[^>]*>(.*?)</\1>", m.group(2), re.S):
            text = re.sub(r"<[^>]+>", "", h.group(2)).strip()
            if h.group(1) == "h1" or re.match(r"^\d+\.\d+ ", text):
                out.append((1 if h.group(1) == "h1" else 2, text))
    return out


def toc_html(items, pages):
    rows = []
    for (lvl, text), p in zip(items, pages):
        rows.append('<li class="l%d"><span class="t">%s</span><span class="dots"></span><span class="p">%s</span></li>' %
                    (lvl, html.escape(text), p))
    return '<ul class="toc">' + "".join(rows) + "</ul>"


def find_pages(pdf, items, start):
    texts = [norm(p.extract_text() or "") for p in PdfReader(pdf).pages]
    out, at = [], start
    for _, text in items:
        key = norm(text)
        for k in range(at, len(texts)):
            if key in texts[k]:
                at = k
                out.append(k + 1)
                break
        else:
            out.append("?")
    return out


# ---------------------------------------------------------------- printing
def render(src_html, pdf_path, name):
    tmp = os.path.join(HERE, "_build_%s.html" % name)
    open(tmp, "w", encoding="utf8").write(src_html)
    try:
        url = "file:///" + tmp.replace("\\", "/")
        subprocess.run([EDGE, "--headless=new", "--disable-gpu", "--no-pdf-header-footer", "--no-first-run",
                        "--disable-extensions", "--virtual-time-budget=5000", "--print-to-pdf=" + pdf_path, url],
                       check=True, timeout=180, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    finally:
        os.remove(tmp)


def build(name):
    src = open(os.path.join(HERE, name + ".html"), encoding="utf8").read()
    parts = os.path.join(HERE, "parts", name)
    for key in re.findall(r"<!--([A-Z_]+)-->", src):
        f = os.path.join(parts, key + ".html")
        if os.path.exists(f):
            src = src.replace("<!--%s-->" % key, open(f, encoding="utf8").read())
    src = src.replace("<!--DATE-->", datetime.date.today().strftime("%B %Y"))
    src = fill_numbers(src)
    left = [k for k in re.findall(r"<!--([A-Z_]+)-->", src) if k not in ("TOC",)]
    if left:
        print("  warning: unfilled sections in %s: %s" % (name, ", ".join(left)))
    out = os.path.join(ROOT, DOCS[name])
    tmp_pdf = out + ".tmp"
    if "<!--TOC-->" in src:
        items = headings(src)
        render(src.replace("<!--TOC-->", toc_html(items, ["00"] * len(items))), tmp_pdf, name)
        texts = [norm(p.extract_text() or "") for p in PdfReader(tmp_pdf).pages]
        toc_end = max(k for k, t in enumerate(texts) if "contents" in t[:40]) if any("contents" in t[:40] for t in texts) else 0
        pages = find_pages(tmp_pdf, items, toc_end + 1)
        src = src.replace("<!--TOC-->", toc_html(items, pages))
        if "?" in pages:
            print("  warning: page not found for", [t for (l, t), p in zip(items, pages) if p == "?"])
    render(src, tmp_pdf, name)
    r = PdfReader(tmp_pdf)
    w = PdfWriter()
    for p in r.pages:
        w.add_page(p)
    w.add_metadata({"/Title": TITLES[name], "/Subject": "ABIS - Animal Biometric Identification System"})
    with open(out, "wb") as f:
        w.write(f)
    os.remove(tmp_pdf)
    print("%s -> %s (%d pages)" % (name, out, len(r.pages)))


if __name__ == "__main__":
    if EXP is not None:
        os.makedirs(os.path.join(HERE, "img"), exist_ok=True)
        open(os.path.join(HERE, "img", "scores.svg"), "w", encoding="utf8").write(svg_scores())
        open(os.path.join(HERE, "img", "farfrr.svg"), "w", encoding="utf8").write(svg_farfrr())
    for n in sys.argv[1:] or list(DOCS):
        build(n)
