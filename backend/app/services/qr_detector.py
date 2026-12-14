"""Local QR code detection using OpenCV QRCodeDetector.

Privacy guarantee: Does not expose decoded QR payload text in detection outputs.
"""

from typing import List, Tuple
import uuid

import cv2
import numpy as np

from app.schemas.detection import BoundingBox, DetectionItem


class QRDetectorService:
    """Detects single or multiple QR codes using OpenCV QRCodeDetector."""

    def __init__(self) -> None:
        self._detector = cv2.QRCodeDetector()
        self.engine_name = "opencv_qrcode_detector"

    def detect(self, bgr_image: np.ndarray) -> Tuple[List[DetectionItem], str]:
        """Detect QR codes and return bounding boxes without exposing decoded content."""
        if bgr_image is None or bgr_image.size == 0:
            return [], self.engine_name

        if bgr_image.ndim == 2:
            bgr = cv2.cvtColor(bgr_image, cv2.COLOR_GRAY2BGR)
        elif bgr_image.shape[2] == 4:
            bgr = cv2.cvtColor(bgr_image, cv2.COLOR_BGRA2BGR)
        else:
            bgr = bgr_image

        height, width = bgr.shape[:2]
        max_side = max(width, height)
        scale = 1.0
        infer_bgr = bgr
        if max_side > 1600:
            scale = 1600.0 / float(max_side)
            infer_bgr = cv2.resize(
                bgr,
                (max(16, int(round(width * scale))), max(16, int(round(height * scale)))),
                interpolation=cv2.INTER_AREA,
            )
        inv_scale = 1.0 / scale

        raw_boxes: List[Tuple[BoundingBox, float]] = []

        # Attempt multi-QR detection on original and grayscale variants
        variants = [infer_bgr, cv2.cvtColor(infer_bgr, cv2.COLOR_BGR2GRAY)]
        for img_variant in variants:
            # 1) detectMulti finds multiple QR codes even if payload isn't cleanly decoded
            try:
                ok, points = self._detector.detectMulti(img_variant)
                if ok and points is not None and len(points) > 0:
                    for quad in points:
                        bbox = self._quad_to_bbox(quad * inv_scale, width, height)
                        if bbox is not None:
                            raw_boxes.append((bbox, 0.92))
            except cv2.error:
                pass

            # 2) Single QR fallback (sometimes detect() succeeds on edge cases where detectMulti misses)
            if not raw_boxes:
                try:
                    ok, points = self._detector.detect(img_variant)
                    if ok and points is not None and len(points) > 0:
                        for quad in points:
                            bbox = self._quad_to_bbox(quad * inv_scale, width, height)
                            if bbox is not None:
                                raw_boxes.append((bbox, 0.90))
                except cv2.error:
                    pass

            if raw_boxes:
                break

        deduped = self._deduplicate_boxes(raw_boxes)
        results: List[DetectionItem] = []
        for idx, (bbox, conf) in enumerate(deduped):
            results.append(
                DetectionItem(
                    id=f"qr-{uuid.uuid4().hex[:8]}",
                    category="qr_code",
                    label=f"QR Code #{idx + 1}",
                    bbox=bbox,
                    confidence=conf,
                    # Intentionally omitted so decoded QR payloads are never leaked to the UI
                    extracted_text=None,
                    source="qr_detector",
                    review_status="pending",
                    selected=True,
                    risk_level="high",
                    validation_note="QR matrix detected locally (decoded content withheld for privacy)",
                )
            )
        return results, self.engine_name

    @staticmethod
    def _quad_to_bbox(quad: np.ndarray, max_w: int, max_h: int) -> BoundingBox | None:
        pts = np.asarray(quad, dtype=np.float32).reshape(-1, 2)
        if pts.shape[0] < 4:
            return None
        min_x = float(np.min(pts[:, 0]))
        min_y = float(np.min(pts[:, 1]))
        max_x = float(np.max(pts[:, 0]))
        max_y = float(np.max(pts[:, 1]))
        w = max_x - min_x
        h = max_y - min_y
        if w < 10.0 or h < 10.0:
            return None
        # Add small 4px margin around finder patterns
        pad = 4.0
        return BoundingBox(
            x=max(0.0, min_x - pad),
            y=max(0.0, min_y - pad),
            width=w + pad * 2,
            height=h + pad * 2,
        ).clamp(max_w, max_h)

    @staticmethod
    def _deduplicate_boxes(
        boxes: List[Tuple[BoundingBox, float]], iou_threshold: float = 0.45
    ) -> List[Tuple[BoundingBox, float]]:
        kept: List[Tuple[BoundingBox, float]] = []
        for bbox, conf in boxes:
            duplicate = False
            for kb, _ in kept:
                ix1 = max(bbox.x, kb.x)
                iy1 = max(bbox.y, kb.y)
                ix2 = min(bbox.x + bbox.width, kb.x + kb.width)
                iy2 = min(bbox.y + bbox.height, kb.y + kb.height)
                inter = max(0.0, ix2 - ix1) * max(0.0, iy2 - iy1)
                area_a = bbox.width * bbox.height
                area_b = kb.width * kb.height
                union = area_a + area_b - inter
                if union > 0 and (inter / union) >= iou_threshold:
                    duplicate = True
                    break
            if not duplicate:
                kept.append((bbox, conf))
        return kept
