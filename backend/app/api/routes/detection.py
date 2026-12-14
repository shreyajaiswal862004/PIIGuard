"""Automatic detection and detection review endpoints."""

from collections import Counter
import logging
from typing import List, Optional
import uuid

from fastapi import APIRouter, Body, HTTPException, status

from app.schemas.detection import (
    DetectionItem,
    DetectionOptions,
    DetectionSelectionUpdate,
    ImageDetectionsResponse,
    ManualDetectionCreate,
)
from app.services.detection_pipeline import DetectionPipeline
from app.utils.image_utils import (
    get_original_image_path,
    load_cv2_image,
    load_detections,
    save_detections,
)

logger = logging.getLogger("piiguard.api.detection")
router = APIRouter(prefix="/api/images", tags=["detections"])

_pipeline: Optional[DetectionPipeline] = None


def get_pipeline() -> DetectionPipeline:
    global _pipeline
    if _pipeline is None:
        _pipeline = DetectionPipeline()
    return _pipeline


def _build_response(
    image_id: str,
    width: int,
    height: int,
    detections: List[DetectionItem],
    engines_used: dict,
) -> ImageDetectionsResponse:
    counts = dict(Counter(d.category for d in detections))
    return ImageDetectionsResponse(
        image_id=image_id,
        width=width,
        height=height,
        detections=detections,
        counts_by_category=counts,
        engines_used=engines_used,
    )


@router.post("/{image_id}/detect", response_model=ImageDetectionsResponse)
async def detect_image_pii(
    image_id: str,
    options: Optional[DetectionOptions] = Body(default=None),
) -> ImageDetectionsResponse:
    """Run local Face, QR, PaddleOCR, and PII detection on an uploaded image."""
    image_path = get_original_image_path(image_id)
    bgr_image = load_cv2_image(image_path)
    img_h, img_w = bgr_image.shape[:2]

    pipeline = get_pipeline()
    auto_detections, engines_used = pipeline.run(bgr_image, options=options)

    # Preserve any manually added masks already attached to this image
    _, existing = load_detections(image_id)
    manual_existing = [d for d in existing if d.source == "manual"]
    combined = auto_detections + manual_existing

    metadata = save_detections(image_id, combined, engines_used=engines_used)
    counts = dict(Counter(d.category for d in combined))
    # Never log extracted PII text; only log counts by category
    logger.info("Detection completed image_id=%s counts=%s", image_id, counts)
    return _build_response(
        image_id=image_id,
        width=metadata.get("width", img_w),
        height=metadata.get("height", img_h),
        detections=combined,
        engines_used=engines_used,
    )


@router.get("/{image_id}/detections", response_model=ImageDetectionsResponse)
async def get_image_detections(image_id: str) -> ImageDetectionsResponse:
    """Retrieve stored detections for an image."""
    metadata, detections = load_detections(image_id)
    return _build_response(
        image_id=image_id,
        width=metadata["width"],
        height=metadata["height"],
        detections=detections,
        engines_used=metadata.get("engines_used", {}),
    )


@router.patch("/{image_id}/detections", response_model=ImageDetectionsResponse)
async def update_detection_selections(
    image_id: str,
    updates: List[DetectionSelectionUpdate],
) -> ImageDetectionsResponse:
    """Update selection or review status for one or more detections."""
    metadata, detections = load_detections(image_id)
    update_map = {u.id: u for u in updates}

    for item in detections:
        upd = update_map.get(item.id)
        if upd is None:
            continue
        if upd.selected is not None:
            item.selected = upd.selected
        if upd.review_status is not None:
            item.review_status = upd.review_status

    save_detections(image_id, detections)
    return _build_response(
        image_id=image_id,
        width=metadata["width"],
        height=metadata["height"],
        detections=detections,
        engines_used=metadata.get("engines_used", {}),
    )


@router.post("/{image_id}/detections/manual", response_model=ImageDetectionsResponse)
async def add_manual_detection(
    image_id: str,
    payload: ManualDetectionCreate,
) -> ImageDetectionsResponse:
    """Add a manual redaction box or brush mask in original image coordinates."""
    metadata, detections = load_detections(image_id)
    clamped = payload.bbox.clamp(metadata["width"], metadata["height"])
    item = DetectionItem(
        id=f"manual-{uuid.uuid4().hex[:8]}",
        category=payload.category,
        label=payload.label,
        bbox=clamped,
        confidence=1.0,
        extracted_text=None,
        source="manual",
        review_status="confirmed",
        selected=payload.selected,
        risk_level="high",
        validation_note="Manual user-defined mask",
        points=payload.points,
        stroke_width=payload.stroke_width,
    )
    detections.append(item)
    save_detections(image_id, detections)
    return _build_response(
        image_id=image_id,
        width=metadata["width"],
        height=metadata["height"],
        detections=detections,
        engines_used=metadata.get("engines_used", {}),
    )


@router.delete("/{image_id}/detections/{detection_id}", response_model=ImageDetectionsResponse)
async def remove_detection(image_id: str, detection_id: str) -> ImageDetectionsResponse:
    """Delete a detection or manual mask from the image workspace."""
    metadata, detections = load_detections(image_id)
    remaining = [d for d in detections if d.id != detection_id]
    if len(remaining) == len(detections):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Detection ID not found.",
        )
    save_detections(image_id, remaining)
    return _build_response(
        image_id=image_id,
        width=metadata["width"],
        height=metadata["height"],
        detections=remaining,
        engines_used=metadata.get("engines_used", {}),
    )
