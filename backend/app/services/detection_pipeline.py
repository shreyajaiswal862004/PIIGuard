"""Unified local detection pipeline combining Face, QR, OCR, and PII detectors."""

from typing import Dict, List, Optional, Tuple
import uuid

import numpy as np

from app.schemas.detection import (
    BoundingBox,
    DetectionItem,
    DetectionOptions,
)
from app.services.face_detector import FaceDetectorService
from app.services.ocr_engine import OCREngineService, OCRLine
from app.services.pii_detector import PIIDetectorService, PIIMatch
from app.services.qr_detector import QRDetectorService


def _bbox_iou(a: BoundingBox, b: BoundingBox) -> float:
    ix1 = max(a.x, b.x)
    iy1 = max(a.y, b.y)
    ix2 = min(a.x + a.width, b.x + b.width)
    iy2 = min(a.y + a.height, b.y + b.height)
    inter = max(0.0, ix2 - ix1) * max(0.0, iy2 - iy1)
    if inter <= 0.0:
        return 0.0
    union = a.width * a.height + b.width * b.height - inter
    return inter / union if union > 0.0 else 0.0


def _substring_bbox(
    line_bbox: BoundingBox,
    full_text: str,
    start_idx: int,
    end_idx: int,
    img_w: int,
    img_h: int,
) -> BoundingBox:
    """Estimate tighter bounding box for a PII substring within an OCR line."""
    total_len = max(1, len(full_text))
    start_ratio = max(0.0, min(1.0, start_idx / total_len))
    end_ratio = max(start_ratio + 0.02, min(1.0, end_idx / total_len))

    # Horizontal projection with 4px padding for clean visual coverage
    pad_x = 4.0
    pad_y = 3.0
    sub_x = line_bbox.x + line_bbox.width * start_ratio - pad_x
    sub_w = max(8.0, line_bbox.width * (end_ratio - start_ratio) + pad_x * 2)
    sub_y = line_bbox.y - pad_y
    sub_h = line_bbox.height + pad_y * 2

    return BoundingBox(
        x=max(0.0, sub_x),
        y=max(0.0, sub_y),
        width=sub_w,
        height=sub_h,
    ).clamp(img_w, img_h)


class DetectionPipeline:
    """Orchestrates face detection, QR detection, PaddleOCR, and PII rule matching."""

    def __init__(
        self,
        face_detector: Optional[FaceDetectorService] = None,
        qr_detector: Optional[QRDetectorService] = None,
        ocr_engine: Optional[OCREngineService] = None,
        pii_detector: Optional[PIIDetectorService] = None,
    ) -> None:
        self.face_detector = face_detector or FaceDetectorService()
        self.qr_detector = qr_detector or QRDetectorService()
        self.ocr_engine = ocr_engine or OCREngineService()
        self.pii_detector = pii_detector or PIIDetectorService()

    def run(
        self,
        bgr_image: np.ndarray,
        options: Optional[DetectionOptions] = None,
    ) -> Tuple[List[DetectionItem], Dict[str, str]]:
        opts = options or DetectionOptions()
        img_h, img_w = bgr_image.shape[:2]
        detections: List[DetectionItem] = []
        engines_used: Dict[str, str] = {}

        # 1. Face detection
        if opts.faces:
            faces, face_engine = self.face_detector.detect(bgr_image)
            detections.extend(faces)
            engines_used["face"] = face_engine

        # 2. QR code detection
        if opts.qr_codes:
            qrs, qr_engine = self.qr_detector.detect(bgr_image)
            detections.extend(qrs)
            engines_used["qr_code"] = qr_engine

        # 3. OCR + PII detection
        needs_ocr = any(
            [
                opts.emails,
                opts.phones,
                opts.aadhaar,
                opts.credit_cards,
                opts.api_keys,
                bool(opts.custom_rules),
                opts.include_raw_ocr,
            ]
        )
        if needs_ocr:
            ocr_lines, ocr_engine_name = self.ocr_engine.extract_lines(bgr_image)
            engines_used["ocr"] = ocr_engine_name
            pii_items = self._extract_pii_from_ocr_lines(ocr_lines, opts, img_w, img_h)
            detections.extend(pii_items)

            if opts.include_raw_ocr:
                for line in ocr_lines:
                    detections.append(
                        DetectionItem(
                            id=f"ocr-{uuid.uuid4().hex[:8]}",
                            category="ocr_text",
                            label="OCR Text Region",
                            bbox=line.bbox.clamp(img_w, img_h),
                            confidence=round(line.confidence, 4),
                            extracted_text=line.text,
                            source="ocr_raw",
                            review_status="pending",
                            selected=False,
                            risk_level="low",
                            validation_note="Extracted OCR text region (unselected by default)",
                        )
                    )

        deduped = self._deduplicate(detections)
        return deduped, engines_used

    def _extract_pii_from_ocr_lines(
        self,
        ocr_lines: List[OCRLine],
        opts: DetectionOptions,
        img_w: int,
        img_h: int,
    ) -> List[DetectionItem]:
        results: List[DetectionItem] = []

        # Line-level detection (accurately locates PII substrings inside each line)
        for line in ocr_lines:
            line_matches = self.pii_detector.detect_in_text(line.text, opts)
            for m in line_matches:
                bbox = _substring_bbox(line.bbox, line.text, m.start, m.end, img_w, img_h)
                combined_conf = round(min(1.0, (line.confidence * 0.4 + m.confidence * 0.6)), 4)
                results.append(
                    self._build_pii_detection(m, bbox, combined_conf)
                )

        # Cross-line detection for wrapped tokens (e.g. label on one line, number split or adjacent lines)
        # Group lines sorted top-to-bottom, left-to-right and check consecutive pairs if horizontal/vertical gap is small
        sorted_lines = sorted(ocr_lines, key=lambda l: (round(l.bbox.y / 12), l.bbox.x))
        for idx in range(len(sorted_lines) - 1):
            a = sorted_lines[idx]
            b = sorted_lines[idx + 1]
            same_row = abs(a.bbox.y - b.bbox.y) <= max(a.bbox.height, b.bbox.height) * 0.6
            close_horizontally = 0 <= (b.bbox.x - (a.bbox.x + a.bbox.width)) <= 60
            if not (same_row and close_horizontally):
                continue
            joined = f"{a.text} {b.text}"
            joined_matches = self.pii_detector.detect_in_text(joined, opts)
            split_idx = len(a.text)
            for m in joined_matches:
                # Only keep matches that actually cross the boundary between line A and line B
                if not (m.start < split_idx and m.end > split_idx + 1):
                    continue
                x1 = min(a.bbox.x, b.bbox.x)
                y1 = min(a.bbox.y, b.bbox.y)
                x2 = max(a.bbox.x + a.bbox.width, b.bbox.x + b.bbox.width)
                y2 = max(a.bbox.y + a.bbox.height, b.bbox.y + b.bbox.height)
                merged_bbox = BoundingBox(
                    x=x1, y=y1, width=max(1.0, x2 - x1), height=max(1.0, y2 - y1)
                ).clamp(img_w, img_h)
                conf = round(min(1.0, ((a.confidence + b.confidence) / 2) * 0.4 + m.confidence * 0.6), 4)
                results.append(self._build_pii_detection(m, merged_bbox, conf))

        return results

    @staticmethod
    def _build_pii_detection(
        match: PIIMatch,
        bbox: BoundingBox,
        confidence: float,
    ) -> DetectionItem:
        return DetectionItem(
            id=f"{match.category}-{uuid.uuid4().hex[:8]}",
            category=match.category,
            label=match.label,
            bbox=bbox,
            confidence=confidence,
            extracted_text=match.matched_text,
            source="ocr_pii",
            review_status="pending",
            selected=True,
            risk_level=match.risk_level,
            validation_note=match.validation_note,
        )

    @staticmethod
    def _deduplicate(items: List[DetectionItem]) -> List[DetectionItem]:
        """Deduplicate overlapping detections of the same category, keeping higher confidence."""
        ordered = sorted(items, key=lambda d: (d.confidence or 0.0), reverse=True)
        kept: List[DetectionItem] = []
        for cand in ordered:
            duplicate = False
            for existing in kept:
                if existing.category == cand.category and _bbox_iou(existing.bbox, cand.bbox) >= 0.55:
                    duplicate = True
                    break
            if not duplicate:
                kept.append(cand)
        return kept
