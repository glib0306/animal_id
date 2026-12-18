"""Detector and embedder wrappers (SRS 4.3, 4.8, 7.2).

Both are baselines loaded from local weight files (no network access):

* Detector: torchvision Faster R-CNN MobileNetV3 trained on COCO. It finds the
  animal and gives a coarse class (cow, sheep, horse, bird, ...). COCO has no
  goat, pig, buffalo, donkey, camel or rabbit class, so species is reported as
  a list of candidates and the operator's species choice takes precedence.
* Embedder: ImageNet ResNet-50 global-pooled features, L2-normalised. This is
  a generic visual descriptor, NOT a model trained for individual re-ID. It is
  the placeholder that species-specific metric-learning models replace through
  AI Model Management; its accuracy must be measured before any reliance.
"""
import os
import threading

import cv2
import numpy as np
import torch
import torchvision

from . import config

torch.set_num_threads(config.THREADS)

# COCO category id -> ABIS species candidates.
COCO_ANIMALS = {
    16: ("bird", ["chicken", "duck", "goose", "turkey"]),
    17: ("cat", []),
    18: ("dog", []),
    19: ("horse", ["horse", "donkey"]),
    20: ("sheep", ["sheep", "goat"]),
    21: ("cow", ["cattle", "buffalo"]),
    22: ("elephant", ["elephant"]),
    23: ("bear", []),
    24: ("zebra", ["zebra", "horse", "donkey"]),
    25: ("giraffe", ["giraffe", "camel"]),
}

_MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32)
_STD = np.array([0.229, 0.224, 0.225], dtype=np.float32)


class ModelMissing(RuntimeError):
    pass


def _weights(name):
    path = os.path.join(config.MODELS_DIR, name)
    if not os.path.exists(path):
        raise ModelMissing("model file not installed: %s" % path)
    return torch.load(path, map_location="cpu")


class Detector(object):
    version = config.DETECTOR_VERSION

    def __init__(self):
        m = torchvision.models.detection.fasterrcnn_mobilenet_v3_large_fpn(
            weights=None, weights_backbone=None, num_classes=91)
        m.load_state_dict(_weights(config.DETECTOR_FILE))
        m.transform.min_size = (config.DETECTOR_MIN_SIZE,)
        m.transform.max_size = int(config.DETECTOR_MIN_SIZE * 1333 / 800)
        m.eval()
        self.model = m
        self.lock = threading.Lock()

    def detect(self, img_bgr):
        rgb = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2RGB)
        t = torch.from_numpy(rgb).permute(2, 0, 1).float() / 255.0
        with self.lock, torch.no_grad():
            out = self.model([t])[0]
        results = []
        for box, label, score in zip(out["boxes"], out["labels"], out["scores"]):
            label = int(label)
            score = float(score)
            if label not in COCO_ANIMALS or score < config.DETECTION_MIN_SCORE:
                continue
            coco_name, candidates = COCO_ANIMALS[label]
            x1, y1, x2, y2 = [float(v) for v in box]
            results.append({
                "box": [round(x1), round(y1), round(x2), round(y2)],
                "score": round(score, 3),
                "coco_class": coco_name,
                "species_candidates": candidates,
            })
            if len(results) >= config.MAX_DETECTIONS:
                break
        return results


class Embedder(object):
    version = config.EMBEDDER_VERSION
    dim = 2048

    def __init__(self):
        m = torchvision.models.resnet50(weights=None)
        m.load_state_dict(_weights(config.EMBEDDER_FILE))
        m.fc = torch.nn.Identity()
        m.eval()
        self.model = m
        self.lock = threading.Lock()

    @staticmethod
    def _prep(img_bgr):
        rgb = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2RGB)
        rgb = cv2.resize(rgb, (224, 224), interpolation=cv2.INTER_AREA)
        x = (rgb.astype(np.float32) / 255.0 - _MEAN) / _STD
        return torch.from_numpy(x.transpose(2, 0, 1).copy())

    def embed_many(self, crops):
        """L2-normalised embeddings for several crops in one forward pass
        (each optionally averaged with its mirror image)."""
        if not crops:
            return []
        views = 2 if config.EMBED_FLIP_TTA else 1
        batch = []
        for c in crops:
            a = self._prep(c)
            batch.append(a)
            if views == 2:
                batch.append(torch.flip(a, dims=[2]))
        with self.lock, torch.no_grad():
            feats = self.model(torch.stack(batch)).numpy()
        out = []
        for i in range(len(crops)):
            v = feats[i * views:(i + 1) * views].mean(axis=0)
            n = np.linalg.norm(v)
            if n == 0:
                raise ValueError("zero embedding")
            out.append((v / n).astype(np.float32))
        return out

    def embed(self, img_bgr):
        return self.embed_many([img_bgr])[0]


def crop(img, box, margin=config.CROP_MARGIN):
    h, w = img.shape[:2]
    x1, y1, x2, y2 = box
    mx, my = (x2 - x1) * margin, (y2 - y1) * margin
    x1, y1 = int(max(0, x1 - mx)), int(max(0, y1 - my))
    x2, y2 = int(min(w, x2 + mx)), int(min(h, y2 + my))
    return img[y1:y2, x1:x2]


_lock = threading.Lock()
_cache = {}


def get(kind):
    """Load a model once per process (thread-safe)."""
    with _lock:
        if kind not in _cache:
            _cache[kind] = Detector() if kind == "detector" else Embedder()
        return _cache[kind]


def installed():
    return {
        "detector": os.path.exists(os.path.join(config.MODELS_DIR, config.DETECTOR_FILE)),
        "embedder": os.path.exists(os.path.join(config.MODELS_DIR, config.EMBEDDER_FILE)),
    }
