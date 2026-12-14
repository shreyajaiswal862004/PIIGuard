"""Application configuration for PIIGuard local privacy backend."""

from pathlib import Path
from typing import List, Set
from pydantic_settings import BaseSettings


BACKEND_ROOT = Path(__file__).resolve().parents[2]


class Settings(BaseSettings):
    """Runtime settings for the local-first PIIGuard FastAPI service."""

    APP_NAME: str = "PIIGuard Local Privacy API"
    APP_VERSION: str = "1.0.0"
    HOST: str = "127.0.0.1"
    PORT: int = 8000

    # Local development & ChatGPT extension origins
    CORS_ORIGINS: List[str] = [
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:4173",
        "http://127.0.0.1:4173",
        "http://localhost:3000",
        "http://127.0.0.1:3000",
        "https://chatgpt.com",
        "https://chat.openai.com",
    ]

    # Upload validation limits
    MAX_UPLOAD_SIZE_BYTES: int = 20 * 1024 * 1024  # 20 MB
    MIN_IMAGE_DIMENSION: int = 16
    MAX_IMAGE_DIMENSION: int = 8192
    ALLOWED_EXTENSIONS: Set[str] = {".png", ".jpg", ".jpeg", ".webp", ".bmp"}
    ALLOWED_MIME_TYPES: Set[str] = {
        "image/png",
        "image/jpeg",
        "image/webp",
        "image/bmp",
        "image/x-ms-bmp",
    }

    # Local storage & model paths
    STORAGE_DIR: Path = BACKEND_ROOT / "tmp_workspace"
    MODELS_DIR: Path = BACKEND_ROOT / "models"
    IMAGE_TTL_SECONDS: int = 3600

    # Face detection configuration
    YUNET_MODEL_FILENAME: str = "face_detection_yunet_2023mar.onnx"
    FACE_SCORE_THRESHOLD: float = 0.50
    FACE_NMS_THRESHOLD: float = 0.3

    # OCR configuration
    OCR_LANG: str = "en"
    OCR_MIN_CONFIDENCE: float = 0.4

    model_config = {
        "env_prefix": "PIIGUARD_",
        "extra": "ignore",
    }


settings = Settings()
settings.STORAGE_DIR.mkdir(parents=True, exist_ok=True)
settings.MODELS_DIR.mkdir(parents=True, exist_ok=True)
