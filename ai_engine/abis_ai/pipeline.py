"""Image -> biometric subjects pipeline (SRS 7.1).

acquire -> validate -> quality -> detect -> region extraction -> denoise
-> resize/normalise -> embedding. Matching and the identity decision are done
by the server, which owns the biometric database (SRS 6.1: database access is
kept apart from recognition logic).
"""
from . import config, models, quality

BIOMETRIC_TYPES = ("body", "face", "muzzle", "nose", "coat", "ear")
# Types with a dedicated region model installed. None yet: close-up types use
# the operator-framed photo as the ROI.
REGION_MODELS = {}


def analyze(data, biometric_type="body", want_embedding=True):
    if biometric_type not in BIOMETRIC_TYPES:
        raise quality.ImageError("unknown biometric_type %r" % biometric_type)

    img = quality.decode(data)
    q = quality.assess(img)
    result = {
        "quality": q,
        "dhash": quality.dhash(img),
        "biometric_type": biometric_type,
        "detector_version": models.Detector.version,
        "embedder_version": models.Embedder.version,
        "detections": [],
        "subjects": [],
    }
    if not q["ok"]:
        return result

    detections = models.get("detector").detect(img)
    result["detections"] = detections

    if biometric_type == "body":
        rois = [(d["box"], d, "detector") for d in detections]
    elif biometric_type in REGION_MODELS:  # pragma: no cover - future models
        rois = REGION_MODELS[biometric_type](img, detections)
    else:
        h, w = img.shape[:2]
        rois = [([0, 0, w, h], detections[0] if detections else None, "full_frame_assumed")]

    if not want_embedding:
        return result

    kept, crops = [], []
    for box, det, source in rois:
        margin = 0.0 if source == "full_frame_assumed" else config.CROP_MARGIN
        roi = models.crop(img, box, margin=margin)
        if roi.size == 0 or min(roi.shape[:2]) < 32:
            continue
        kept.append((box, det, source))
        crops.append(quality.denoise(roi))
    vecs = models.get("embedder").embed_many(crops)
    for (box, det, source), vec in zip(kept, vecs):
        result["subjects"].append({
            "box": box,
            "roi_source": source,
            "detection": det,
            "embedding": [round(float(x), 6) for x in vec],
        })
    return result
