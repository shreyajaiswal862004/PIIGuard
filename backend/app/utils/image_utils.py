"""Secure local image validation, EXIF normalization, and temporary storage."""

import io
import json
import re
import shutil
import time
import uuid
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import cv2
import numpy as np
from fastapi import HTTPException, UploadFile, status
from PIL import Image, ImageOps, UnidentifiedImageError

from app.core.config import settings
from app.schemas.detection import DetectionItem


_SAFE_IMAGE_ID_RE = re.compile(r"^[a-f0-9]{32}$")


def validate_image_id(image_id: str) -> str:
    """Validate that image_id is a strict 32-char lowercase hex UUID to prevent path traversal."""
    if not _SAFE_IMAGE_ID_RE.match(image_id):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid image identifier format.",
        )
    return image_id


def _image_dir(image_id: str) -> Path:
    validate_image_id(image_id)
    base = settings.STORAGE_DIR.resolve()
    target = (base / image_id).resolve()
    if target.parent != base:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid storage path.",
        )
    return target


def cleanup_expired_images() -> int:
    """Delete temporary image workspaces older than IMAGE_TTL_SECONDS."""
    now = time.time()
    removed = 0
    if not settings.STORAGE_DIR.exists():
        return 0
    for entry in settings.STORAGE_DIR.iterdir():
        if not entry.is_dir():
            continue
        try:
            age = now - entry.stat().st_mtime
            if age > settings.IMAGE_TTL_SECONDS:
                shutil.rmtree(entry, ignore_errors=True)
                removed += 1
        except OSError:
            continue
    return removed


def delete_image_workspace(image_id: str) -> bool:
    """Remove all stored artifacts (original, sanitized, metadata) for an image_id."""
    folder = _image_dir(image_id)
    if not folder.exists():
        return False
    shutil.rmtree(folder, ignore_errors=True)
    return True


async def validate_and_store_upload(file: UploadFile) -> Dict:
    """
    Validate file extension, MIME type, byte size, image integrity, and dimensions.
    Applies EXIF orientation transpose and stores an uncompressed-safe PNG copy locally
    so browser display dimensions match OpenCV pixel coordinates 1:1.
    """
    cleanup_expired_images()

    filename = Path(file.filename or "upload.png").name
    ext = Path(filename).suffix.lower()
    if ext not in settings.ALLOWED_EXTENSIONS:
        raise HTTPException(
            status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            detail=f"Unsupported file extension '{ext}'. Allowed: {sorted(settings.ALLOWED_EXTENSIONS)}",
        )

    if file.content_type and file.content_type.lower() not in settings.ALLOWED_MIME_TYPES:
        raise HTTPException(
            status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            detail=f"Unsupported MIME type '{file.content_type}'.",
        )

    raw_bytes = await file.read()
    if not raw_bytes:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Uploaded file is empty.",
        )

    if len(raw_bytes) > settings.MAX_UPLOAD_SIZE_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=f"File exceeds maximum allowed size of {settings.MAX_UPLOAD_SIZE_BYTES // (1024 * 1024)} MB.",
        )

    # Verify image binary structure first
    try:
        with Image.open(io.BytesIO(raw_bytes)) as probe:
            probe.verify()
        with Image.open(io.BytesIO(raw_bytes)) as img:
            detected_format = (img.format or ext.lstrip(".")).upper()
            transposed = ImageOps.exif_transpose(img)
            # Normalize to RGB or RGBA PNG for lossless deterministic coordinates
            if transposed.mode not in ("RGB", "RGBA"):
                transposed = transposed.convert("RGBA" if "A" in transposed.getbands() else "RGB")
            width, height = transposed.size
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid or corrupted image file.",
        ) from exc

    if (
        width < settings.MIN_IMAGE_DIMENSION
        or height < settings.MIN_IMAGE_DIMENSION
        or width > settings.MAX_IMAGE_DIMENSION
        or height > settings.MAX_IMAGE_DIMENSION
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                f"Image dimensions {width}x{height} out of allowed bounds "
                f"({settings.MIN_IMAGE_DIMENSION}..{settings.MAX_IMAGE_DIMENSION})."
            ),
        )

    image_id = uuid.uuid4().hex
    folder = _image_dir(image_id)
    folder.mkdir(parents=True, exist_ok=True)

    original_path = folder / "original.png"
    # Save without EXIF metadata using fast zlib level 1 for temporary local workspace
    transposed.save(original_path, format="PNG", compress_level=1)

    metadata = {
        "image_id": image_id,
        "filename": filename,
        "width": width,
        "height": height,
        "format": detected_format,
        "size_bytes": len(raw_bytes),
        "created_at": time.time(),
        "detections": [],
        "engines_used": {},
    }
    save_metadata(image_id, metadata)
    return metadata


def get_original_image_path(image_id: str) -> Path:
    folder = _image_dir(image_id)
    path = folder / "original.png"
    if not path.exists():
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Image not found or expired.",
        )
    return path


def get_sanitized_image_path(image_id: str) -> Path:
    folder = _image_dir(image_id)
    if not folder.exists():
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Image not found or expired.",
        )
    return folder / "sanitized.png"


def load_cv2_image(image_path: Path) -> np.ndarray:
    """Load image safely via numpy + imdecode (handles Unicode Windows paths cleanly)."""
    data = np.fromfile(str(image_path), dtype=np.uint8)
    img = cv2.imdecode(data, cv2.IMREAD_UNCHANGED)
    if img is None:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to decode stored image.",
        )
    return img


def save_cv2_png(image: np.ndarray, output_path: Path) -> None:
    """Save OpenCV image as PNG safely on Windows paths without metadata."""
    success, encoded = cv2.imencode(".png", image)
    if not success:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to encode sanitized PNG.",
        )
    encoded.tofile(str(output_path))


def save_metadata(image_id: str, metadata: Dict) -> None:
    folder = _image_dir(image_id)
    if not folder.exists():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Image not found.")
    meta_path = folder / "metadata.json"
    meta_path.write_text(json.dumps(metadata, ensure_ascii=False), encoding="utf-8")


def load_metadata(image_id: str) -> Dict:
    folder = _image_dir(image_id)
    meta_path = folder / "metadata.json"
    if not meta_path.exists():
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Image not found or expired.",
        )
    return json.loads(meta_path.read_text(encoding="utf-8"))


def save_detections(
    image_id: str,
    detections: List[DetectionItem],
    engines_used: Optional[Dict[str, str]] = None,
) -> Dict:
    metadata = load_metadata(image_id)
    metadata["detections"] = [d.model_dump() for d in detections]
    if engines_used is not None:
        metadata["engines_used"] = engines_used
    save_metadata(image_id, metadata)
    return metadata


def load_detections(image_id: str) -> Tuple[Dict, List[DetectionItem]]:
    metadata = load_metadata(image_id)
    items = [DetectionItem(**item) for item in metadata.get("detections", [])]
    return metadata, items
