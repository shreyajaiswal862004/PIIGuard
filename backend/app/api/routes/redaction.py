"""Pixel-level image redaction and sanitized PNG export endpoints."""

import base64
import logging
from pathlib import Path
from typing import List

from fastapi import APIRouter, HTTPException, status
from fastapi.responses import FileResponse

from app.schemas.detection import RedactRequest, RedactResponse, RedactionRegion
from app.services.redaction_engine import RedactionEngine
from app.utils.image_utils import (
    get_original_image_path,
    get_sanitized_image_path,
    load_cv2_image,
    load_detections,
    save_cv2_png,
    save_detections,
)

logger = logging.getLogger("piiguard.api.redaction")
router = APIRouter(prefix="/api/images", tags=["redaction"])


@router.post("/{image_id}/redact", response_model=RedactResponse)
async def redact_image(image_id: str, request: RedactRequest) -> RedactResponse:
    """Apply pixel-level redactions to the original image and generate a sanitized PNG."""
    original_path = get_original_image_path(image_id)
    metadata, stored_detections = load_detections(image_id)

    regions: List[RedactionRegion] = []

    if request.regions is not None:
        # Explicit full list of regions provided by client
        regions.extend(request.regions)
    else:
        # Use stored detections filtered by selected_detection_ids (or item.selected)
        selected_set = set(request.selected_detection_ids) if request.selected_detection_ids is not None else None
        if selected_set is not None:
            for item in stored_detections:
                item.selected = item.id in selected_set
            save_detections(image_id, stored_detections)

        for item in stored_detections:
            if item.selected:
                regions.append(
                    RedactionRegion(
                        id=item.id,
                        category=item.category,
                        bbox=item.bbox,
                        points=item.points,
                        stroke_width=item.stroke_width,
                    )
                )
        regions.extend(request.manual_regions)

    original_img = load_cv2_image(original_path)
    img_h, img_w = original_img.shape[:2]

    sanitized_img = RedactionEngine.apply_redactions(
        original_img,
        regions=regions,
        default_effect=request.effect,
        intensity=request.intensity,
    )

    sanitized_path = get_sanitized_image_path(image_id)
    save_cv2_png(sanitized_img, sanitized_path)

    logger.info(
        "Redacted image_id=%s effect=%s regions=%d",
        image_id,
        request.effect,
        len(regions),
    )

    preview_data_url = None
    if request.include_preview_data_url:
        encoded = base64.b64encode(sanitized_path.read_bytes()).decode("ascii")
        preview_data_url = f"data:image/png;base64,{encoded}"

    security_note = (
        "Blur reduces visual readability but is not guaranteed irreversible against advanced deblurring. "
        "Use pixelate or solid black masking for stronger concealment."
        if request.effect == "blur"
        else f"Applied {request.effect} redaction to original image pixels and stripped metadata."
    )

    return RedactResponse(
        image_id=image_id,
        effect=request.effect,
        redacted_regions_count=len(regions),
        width=img_w,
        height=img_h,
        export_url=f"/api/images/{image_id}/export",
        security_note=security_note,
        preview_data_url=preview_data_url,
    )


@router.get("/{image_id}/export")
async def export_sanitized_image(image_id: str) -> FileResponse:
    """Download the generated sanitized PNG image."""
    metadata, _ = load_detections(image_id)
    sanitized_path = get_sanitized_image_path(image_id)
    if not sanitized_path.exists():
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Sanitized image has not been generated yet. Run /redact first.",
        )

    stem = Path(metadata.get("filename", "image")).stem
    safe_stem = "".join(c if (c.isalnum() or c in "-_") else "_" for c in stem) or "image"
    download_name = f"piiguard-sanitized-{safe_stem}.png"

    return FileResponse(
        path=str(sanitized_path),
        media_type="image/png",
        filename=download_name,
    )
