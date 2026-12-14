"""Pydantic schemas for PIIGuard detection, review, and redaction."""

from typing import Dict, List, Literal, Optional
from pydantic import BaseModel, Field


DetectionCategory = Literal[
    "face",
    "qr_code",
    "email",
    "phone",
    "aadhaar",
    "credit_card",
    "api_key",
    "pii_other",
    "ocr_text",
    "manual_box",
    "manual_brush",
]

DetectionSource = Literal[
    "face_detector",
    "qr_detector",
    "ocr_pii",
    "ocr_raw",
    "manual",
]

ReviewStatus = Literal["pending", "confirmed", "dismissed"]
RiskLevel = Literal["critical", "high", "medium", "low"]
RedactionEffect = Literal["blur", "pixelate", "black"]


class Point(BaseModel):
    """2D point in original image pixel coordinates."""

    x: float = Field(..., ge=0.0)
    y: float = Field(..., ge=0.0)


class BoundingBox(BaseModel):
    """Axis-aligned bounding box in original image pixel coordinates."""

    x: float = Field(..., ge=0.0)
    y: float = Field(..., ge=0.0)
    width: float = Field(..., gt=0.0)
    height: float = Field(..., gt=0.0)

    def clamp(self, max_width: int, max_height: int) -> "BoundingBox":
        """Clamp bounding box to image dimensions, preserving positive size."""
        x1 = max(0.0, min(float(max_width - 1), self.x))
        y1 = max(0.0, min(float(max_height - 1), self.y))
        x2 = max(x1 + 1.0, min(float(max_width), self.x + self.width))
        y2 = max(y1 + 1.0, min(float(max_height), self.y + self.height))
        return BoundingBox(x=x1, y=y1, width=x2 - x1, height=y2 - y1)


class DetectionItem(BaseModel):
    """Unified detection schema across face, QR, OCR/PII, and manual masks."""

    id: str
    category: DetectionCategory
    label: str
    bbox: BoundingBox
    confidence: Optional[float] = Field(default=None, ge=0.0, le=1.0)
    extracted_text: Optional[str] = None
    source: DetectionSource
    review_status: ReviewStatus = "pending"
    selected: bool = True
    risk_level: RiskLevel = "medium"
    validation_note: Optional[str] = None
    points: Optional[List[Point]] = None
    stroke_width: Optional[float] = Field(default=None, gt=0.0)


class CustomRule(BaseModel):
    """User-configurable regex rule for additional PII matching."""

    name: str = Field(..., min_length=1, max_length=64)
    pattern: str = Field(..., min_length=1, max_length=256)
    risk_level: RiskLevel = "medium"


class DetectionOptions(BaseModel):
    """Controls which detectors and PII rules execute during a scan."""

    faces: bool = True
    qr_codes: bool = True
    emails: bool = True
    phones: bool = True
    aadhaar: bool = True
    credit_cards: bool = True
    api_keys: bool = True
    include_raw_ocr: bool = False
    custom_rules: List[CustomRule] = Field(default_factory=list)


class ImageUploadResponse(BaseModel):
    """Response returned after uploading and validating an image."""

    image_id: str
    filename: str
    width: int
    height: int
    format: str
    size_bytes: int


class ImageDetectionsResponse(BaseModel):
    """Response containing unified detections for an image."""

    image_id: str
    width: int
    height: int
    detections: List[DetectionItem]
    counts_by_category: Dict[str, int]
    engines_used: Dict[str, str] = Field(default_factory=dict)


class DetectionSelectionUpdate(BaseModel):
    """Update selection or review status for one detection."""

    id: str
    selected: Optional[bool] = None
    review_status: Optional[ReviewStatus] = None


class ManualDetectionCreate(BaseModel):
    """Payload to persist a manual redaction box or brush stroke."""

    category: Literal["manual_box", "manual_brush"] = "manual_box"
    label: str = "Manual Redaction"
    bbox: BoundingBox
    points: Optional[List[Point]] = None
    stroke_width: Optional[float] = Field(default=24.0, gt=0.0)
    selected: bool = True


class RedactionRegion(BaseModel):
    """Explicit redaction region supplied at redaction time."""

    id: Optional[str] = None
    category: Optional[str] = None
    bbox: BoundingBox
    effect: Optional[RedactionEffect] = None
    points: Optional[List[Point]] = None
    stroke_width: Optional[float] = Field(default=None, gt=0.0)


class RedactRequest(BaseModel):
    """Request to render a sanitized image from original pixels."""

    selected_detection_ids: Optional[List[str]] = None
    manual_regions: List[RedactionRegion] = Field(default_factory=list)
    regions: Optional[List[RedactionRegion]] = None
    effect: RedactionEffect = "pixelate"
    intensity: int = Field(default=18, ge=4, le=100)
    include_preview_data_url: bool = False


class RedactResponse(BaseModel):
    """Response metadata after generating a sanitized image."""

    image_id: str
    effect: RedactionEffect
    redacted_regions_count: int
    width: int
    height: int
    export_url: str
    security_note: str
    preview_data_url: Optional[str] = None


class DeleteImageResponse(BaseModel):
    """Response confirming temporary image deletion."""

    image_id: str
    deleted: bool
