"""Image validation and quality scoring (SRS 7.1 steps 2-5, 4.2.5-4.2.6)."""
import cv2
import numpy as np

from . import config


class ImageError(ValueError):
    pass


def decode(data):
    """Decode image bytes to a BGR uint8 array, or raise ImageError."""
    if not data:
        raise ImageError("empty image")
    if len(data) > config.MAX_IMAGE_BYTES:
        raise ImageError("image larger than %d bytes" % config.MAX_IMAGE_BYTES)
    arr = np.frombuffer(data, dtype=np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if img is None:
        raise ImageError("not a decodable image")
    return img


def dhash(img, size=8):
    """64-bit difference hash as a 16-char hex string, for duplicate detection."""
    grey = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    small = cv2.resize(grey, (size + 1, size), interpolation=cv2.INTER_AREA)
    bits = (small[:, 1:] > small[:, :-1]).flatten()
    value = 0
    for b in bits:
        value = (value << 1) | int(b)
    return "%016x" % value


def assess(img):
    """Return a quality report. `ok` is False when the image should be rejected."""
    h, w = img.shape[:2]
    grey = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    scale = 512.0 / max(w, 1)
    if scale < 1.0:
        grey = cv2.resize(grey, (512, max(1, int(h * scale))), interpolation=cv2.INTER_AREA)
    blur = float(cv2.Laplacian(grey, cv2.CV_64F).var())
    brightness = float(grey.mean())

    problems = []
    if min(h, w) < config.MIN_SIDE_PX:
        problems.append("resolution too low (%dx%d)" % (w, h))
    if blur < config.MIN_BLUR_VARIANCE:
        problems.append("image is blurred (sharpness %.0f)" % blur)
    if brightness < config.MIN_MEAN_BRIGHTNESS:
        problems.append("image too dark")
    if brightness > config.MAX_MEAN_BRIGHTNESS:
        problems.append("image overexposed")

    # 0..1 score for display and ranking enrollment images.
    sharp = min(blur / (config.MIN_BLUR_VARIANCE * 4), 1.0)
    expo = 1.0 - min(abs(brightness - 128.0) / 128.0, 1.0)
    score = round(0.7 * sharp + 0.3 * expo, 3)
    return {
        "ok": not problems,
        "score": score,
        "width": int(w),
        "height": int(h),
        "sharpness": round(blur, 1),
        "brightness": round(brightness, 1),
        "problems": problems,
    }


def denoise(img):
    """Light noise reduction that keeps texture (muzzle ridges, coat edges)."""
    return cv2.bilateralFilter(img, 5, 30, 30)
