"""Local PaddleOCR engine wrapper preserving original-image pixel coordinates."""

from dataclasses import dataclass
import os
import threading
from typing import List, Optional, Tuple

import cv2
import numpy as np

from app.core.config import settings
from app.schemas.detection import BoundingBox

# Configure PaddleX / PaddleOCR local cache BEFORE importing paddleocr so models
# reside locally inside backend/models/paddlex and never write to the user's home dir.
os.environ.setdefault("PADDLE_PDX_CACHE_HOME", str(settings.MODELS_DIR / "paddlex"))
os.environ.setdefault("PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK", "True")
os.environ.setdefault("FLAGS_use_mkldnn", "0")


@dataclass
class OCRLine:
    """Single recognized text line in original image coordinates."""

    text: str
    bbox: BoundingBox
    confidence: float


class OCREngineService:
    """Runs PaddleOCR locally on BGR/RGB images."""

    def __init__(self) -> None:
        self._ocr = None
        self._lock = threading.Lock()
        self.engine_name = "paddleocr_local"

    def _get_engine(self):
        if self._ocr is not None:
            return self._ocr
        with self._lock:
            if self._ocr is None:
                from paddleocr import PaddleOCR

                try:
                    self._ocr = PaddleOCR(
                        lang=settings.OCR_LANG,
                        ocr_version="PP-OCRv4",
                        enable_mkldnn=False,
                        use_doc_orientation_classify=False,
                        use_doc_unwarping=False,
                        use_textline_orientation=False,
                    )
                except TypeError:
                    # Compatibility fallback for PaddleOCR 2.x constructors
                    self._ocr = PaddleOCR(
                        lang=settings.OCR_LANG,
                        use_angle_cls=False,
                        show_log=False,
                    )
        return self._ocr

    def extract_lines(self, bgr_image: np.ndarray) -> Tuple[List[OCRLine], str]:
        """Extract recognized text lines and bounding boxes in original image coordinates."""
        if bgr_image is None or bgr_image.size == 0:
            return [], self.engine_name

        if bgr_image.ndim == 2:
            rgb = cv2.cvtColor(bgr_image, cv2.COLOR_GRAY2RGB)
        elif bgr_image.shape[2] == 4:
            rgb = cv2.cvtColor(bgr_image, cv2.COLOR_BGRA2RGB)
        else:
            rgb = cv2.cvtColor(bgr_image, cv2.COLOR_BGR2RGB)

        height, width = rgb.shape[:2]

        # Scale huge photos (e.g. 2340x4160) down to <=1280px max side for fast CPU OCR,
        # then scale coordinates back to exact original image pixels.
        max_side = max(width, height)
        scale = 1.0
        infer_rgb = rgb
        if max_side > 1280:
            scale = 1280.0 / float(max_side)
            infer_w = max(16, int(round(width * scale)))
            infer_h = max(16, int(round(height * scale)))
            infer_rgb = cv2.resize(rgb, (infer_w, infer_h), interpolation=cv2.INTER_AREA)
        inv_scale = 1.0 / scale

        engine = self._get_engine()

        lines: List[OCRLine] = []
        if hasattr(engine, "predict"):
            results = engine.predict(infer_rgb)
            for page_res in results or []:
                rec_texts = page_res.get("rec_texts") or []
                rec_scores = page_res.get("rec_scores") or []
                rec_boxes = page_res.get("rec_boxes")
                rec_polys = page_res.get("rec_polys") or page_res.get("dt_polys")

                for idx, text in enumerate(rec_texts):
                    cleaned = str(text or "").strip()
                    if not cleaned:
                        continue
                    score = float(rec_scores[idx]) if idx < len(rec_scores) else 0.0
                    if score < settings.OCR_MIN_CONFIDENCE:
                        continue

                    bbox = self._extract_bbox(
                        idx=idx,
                        rec_boxes=rec_boxes,
                        rec_polys=rec_polys,
                        img_w=width,
                        img_h=height,
                        inv_scale=inv_scale,
                    )
                    if bbox is None:
                        continue
                    lines.append(OCRLine(text=cleaned, bbox=bbox, confidence=score))
        else:
            # PaddleOCR 2.x fallback
            raw = engine.ocr(infer_rgb, cls=False)
            for page in raw or []:
                for entry in page or []:
                    if not entry or len(entry) < 2:
                        continue
                    poly, (text, score) = entry[0], entry[1]
                    cleaned = str(text or "").strip()
                    if not cleaned or float(score) < settings.OCR_MIN_CONFIDENCE:
                        continue
                    bbox = self._poly_to_bbox(poly, width, height, inv_scale=inv_scale)
                    if bbox is not None:
                        lines.append(OCRLine(text=cleaned, bbox=bbox, confidence=float(score)))

        return lines, self.engine_name

    @staticmethod
    def _extract_bbox(
        idx: int,
        rec_boxes,
        rec_polys,
        img_w: int,
        img_h: int,
        inv_scale: float = 1.0,
    ) -> Optional[BoundingBox]:
        if rec_boxes is not None and idx < len(rec_boxes):
            box = rec_boxes[idx]
            if len(box) >= 4:
                x1 = float(box[0]) * inv_scale
                y1 = float(box[1]) * inv_scale
                x2 = float(box[2]) * inv_scale
                y2 = float(box[3]) * inv_scale
                w = max(1.0, x2 - x1)
                h = max(1.0, y2 - y1)
                return BoundingBox(x=max(0.0, x1), y=max(0.0, y1), width=w, height=h).clamp(img_w, img_h)

        if rec_polys is not None and idx < len(rec_polys):
            return OCREngineService._poly_to_bbox(rec_polys[idx], img_w, img_h, inv_scale=inv_scale)

        return None

    @staticmethod
    def _poly_to_bbox(poly, img_w: int, img_h: int, inv_scale: float = 1.0) -> Optional[BoundingBox]:
        pts = np.asarray(poly, dtype=np.float32).reshape(-1, 2) * inv_scale
        if pts.shape[0] < 4:
            return None
        min_x = float(np.min(pts[:, 0]))
        min_y = float(np.min(pts[:, 1]))
        max_x = float(np.max(pts[:, 0]))
        max_y = float(np.max(pts[:, 1]))
        w = max(1.0, max_x - min_x)
        h = max(1.0, max_y - min_y)
        return BoundingBox(x=max(0.0, min_x), y=max(0.0, min_y), width=w, height=h).clamp(img_w, img_h)
