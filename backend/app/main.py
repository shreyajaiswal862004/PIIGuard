"""FastAPI entrypoint for the local-first PIIGuard privacy protection backend."""

from contextlib import asynccontextmanager
import logging
import os
import threading

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

# Keep all Paddle/Model caches inside local backend/models and disable oneDNN PIR issue
from app.core.config import settings

os.environ.setdefault("PADDLE_PDX_CACHE_HOME", str(settings.MODELS_DIR / "paddlex"))
os.environ.setdefault("PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK", "True")
os.environ.setdefault("FLAGS_use_mkldnn", "0")

from app.api.routes import detection, image, redaction
from app.utils.image_utils import cleanup_expired_images

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("piiguard.main")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    settings.STORAGE_DIR.mkdir(parents=True, exist_ok=True)
    settings.MODELS_DIR.mkdir(parents=True, exist_ok=True)
    removed = cleanup_expired_images()
    logger.info("PIIGuard backend started (local-only mode). Cleaned expired workspaces=%d", removed)

    def _prewarm_ocr():
        try:
            detection.get_pipeline().ocr_engine._get_engine()
            logger.info("PIIGuard PaddleOCR (PP-OCRv4) pre-warmed and ready.")
        except Exception as exc:
            logger.warning("PaddleOCR pre-warm skipped: %s", exc)

    threading.Thread(target=_prewarm_ocr, daemon=True).start()
    yield
    logger.info("PIIGuard backend shutting down.")


app = FastAPI(
    title=settings.APP_NAME,
    version=settings.APP_VERSION,
    description=(
        "Local-first AI image privacy protection API using OpenCV, PaddleOCR, and Python PII rules. "
        "All processing runs strictly on localhost with zero external image uploads."
    ),
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.CORS_ORIGINS,
    allow_origin_regex=r"^chrome-extension://[a-z]{32}$",
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["*"],
    allow_private_network=True,
)

app.include_router(image.router)
app.include_router(detection.router)
app.include_router(redaction.router)


@app.get("/api/health", tags=["system"])
async def health_check() -> dict:
    """Return local service status and model availability without exposing user data."""
    yunet_available = (settings.MODELS_DIR / settings.YUNET_MODEL_FILENAME).exists()
    return {
        "status": "ok",
        "local_only": True,
        "face_model": "opencv_yunet_onnx" if yunet_available else "opencv_haar_cascade",
        "qr_detector": "opencv_qrcode_detector",
        "ocr_engine": "paddleocr",
    }
