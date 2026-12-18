"""ABIS AI engine HTTP service. Binds to localhost; only the ABIS server calls it.

Run:  python -I ai_engine/run_ai.py
"""
import hmac
import logging

from flask import Flask, jsonify, request

from . import config, models, pipeline, quality

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = config.MAX_IMAGE_BYTES + 1024 * 1024
log = logging.getLogger("abis_ai")


@app.before_request
def _auth():
    if request.path == "/health":
        return None
    if config.TOKEN and not hmac.compare_digest(
            request.headers.get("X-ABIS-Token", ""), config.TOKEN):
        return jsonify(error="unauthorized"), 401
    return None


@app.route("/health")
def health():
    inst = models.installed()
    return jsonify(
        status="ready" if all(inst.values()) else "models_missing",
        models_installed=inst,
        detector_version=models.Detector.version,
        embedder_version=models.Embedder.version,
        biometric_types=list(pipeline.BIOMETRIC_TYPES),
    )


@app.route("/analyze", methods=["POST"])
def analyze():
    f = request.files.get("image")
    if f is None:
        return jsonify(error="missing image file field 'image'"), 400
    btype = request.form.get("biometric_type", "body")
    try:
        return jsonify(pipeline.analyze(f.read(), btype))
    except quality.ImageError as e:
        return jsonify(error=str(e)), 422
    except models.ModelMissing as e:
        return jsonify(error=str(e)), 503
    except Exception:  # keep the service alive; details go to the log only
        log.exception("analyze failed")
        return jsonify(error="internal AI engine error"), 500


def main():
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    if config.HOST not in ("127.0.0.1", "localhost") and not config.TOKEN:
        raise SystemExit("Refusing to bind to %s without ABIS_AI_TOKEN" % config.HOST)
    try:  # warm up so the first request is not slow
        models.get("detector")
        models.get("embedder")
        log.info("models loaded")
    except models.ModelMissing as e:
        log.warning("%s - run tools/fetch_models.py or install models from media", e)
    app.run(host=config.HOST, port=config.PORT, threaded=True)


if __name__ == "__main__":
    main()
