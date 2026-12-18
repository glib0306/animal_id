"""One-time model fetch for ABIS (run on a machine with internet).

Downloads the baseline pretrained weights into <repo>/models and writes a
manifest with SHA-256 hashes. Afterwards the AI engine runs fully offline;
copy the models folder to other machines on removable media (SRS 4.12, 10.13).

Usage:  python -I ai_engine/tools/fetch_models.py
"""
import hashlib
import json
import os
import sys
import urllib.request

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
MODELS_DIR = os.path.join(ROOT, "models")

# Official torchvision 0.14 weight URLs.
MODELS = [
    {
        "key": "detector",
        "file": "fasterrcnn_mobilenet_v3_large_fpn-fb6a3cc7.pth",
        "url": "https://download.pytorch.org/models/fasterrcnn_mobilenet_v3_large_fpn-fb6a3cc7.pth",
        "arch": "fasterrcnn_mobilenet_v3_large_fpn",
        "purpose": "Animal detection + coarse species (COCO animal classes)",
    },
    {
        "key": "embedder",
        "file": "resnet50-11ad3fa6.pth",
        "url": "https://download.pytorch.org/models/resnet50-11ad3fa6.pth",
        "arch": "resnet50",
        "purpose": "Baseline image embedding (ImageNet features, not re-ID trained)",
    },
]


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main():
    os.makedirs(MODELS_DIR, exist_ok=True)
    manifest = []
    for m in MODELS:
        dest = os.path.join(MODELS_DIR, m["file"])
        if not os.path.exists(dest):
            print("Downloading", m["url"])
            tmp = dest + ".part"
            urllib.request.urlretrieve(m["url"], tmp)
            os.replace(tmp, dest)
        entry = dict(m)
        entry["sha256"] = sha256(dest)
        entry["bytes"] = os.path.getsize(dest)
        manifest.append(entry)
        print("OK", m["file"], entry["sha256"][:16])
    with open(os.path.join(MODELS_DIR, "manifest.json"), "w") as f:
        json.dump({"models": manifest}, f, indent=2)
    print("Manifest written.")


if __name__ == "__main__":
    sys.exit(main())
