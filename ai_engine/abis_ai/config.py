"""AI engine configuration. All values can be overridden by environment variables."""
import os

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
MODELS_DIR = os.environ.get("ABIS_MODELS_DIR", os.path.join(ROOT, "models"))

HOST = os.environ.get("ABIS_AI_HOST", "127.0.0.1")  # local only, never 0.0.0.0 by default
PORT = int(os.environ.get("ABIS_AI_PORT", "5055"))
# Shared secret between the Node server and the AI engine (SRS 11: secure local API).
TOKEN = os.environ.get("ABIS_AI_TOKEN", "")

MAX_IMAGE_BYTES = 15 * 1024 * 1024

# Image quality gates (SRS 4.2.5, 4.3 "reject unusable images").
MIN_SIDE_PX = 160
MIN_BLUR_VARIANCE = 60.0      # variance of Laplacian on 512px-wide grey image
MIN_MEAN_BRIGHTNESS = 35.0
MAX_MEAN_BRIGHTNESS = 225.0

# CPU tuning. Hyper-threads slow PyTorch down, so default to physical cores.
THREADS = int(os.environ.get("ABIS_AI_THREADS", "0")) or max(1, (os.cpu_count() or 2) // 2)
# Detector input size (shorter side). torchvision default is 800; 640 is ~1.5x faster on CPU.
DETECTOR_MIN_SIZE = int(os.environ.get("ABIS_DETECTOR_MIN_SIZE", "640"))
# Average the embedding with its mirror image (more robust, 2x embedding cost).
EMBED_FLIP_TTA = os.environ.get("ABIS_EMBED_FLIP", "1") == "1"

DETECTION_MIN_SCORE = 0.5
MAX_DETECTIONS = 5
CROP_MARGIN = 0.08

DETECTOR_FILE = "fasterrcnn_mobilenet_v3_large_fpn-fb6a3cc7.pth"
EMBEDDER_FILE = "resnet50-11ad3fa6.pth"
EMBEDDER_VERSION = "baseline-resnet50-imagenet@1.0.0"
DETECTOR_VERSION = "fasterrcnn-mbv3-coco@1.0.0"
