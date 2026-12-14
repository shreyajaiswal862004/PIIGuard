"""Local-first face detection using OpenCV YuNet ONNX with Haar Cascade fallback.

Strictly performs bounding-box face detection (no facial recognition or identity embeddings).
"""

from pathlib import Path
from typing import List, Tuple
import uuid

import cv2
import numpy as np

from app.core.config import settings
from app.schemas.detection import BoundingBox, DetectionItem


class FaceDetectorService:
    """Detects visible faces in local images without identifying individuals."""

    def __init__(self) -> None:
        self._yunet_path = settings.MODELS_DIR / settings.YUNET_MODEL_FILENAME
        self._haar_frontal = Path(cv2.data.haarcascades) / "haarcascade_frontalface_default.xml"
        self._haar_alt = Path(cv2.data.haarcascades) / "haarcascade_frontalface_alt2.xml"
        self._haar_profile = Path(cv2.data.haarcascades) / "haarcascade_profileface.xml"
        self._active_backend = "yunet" if self._yunet_path.exists() else "opencv_haar_cascade"

    @property
    def engine_name(self) -> str:
        return self._active_backend

    def detect(self, bgr_image: np.ndarray) -> Tuple[List[DetectionItem], str]:
        """Detect all visible faces in a BGR image and return unified DetectionItems."""
        if bgr_image is None or bgr_image.size == 0:
            return [], self._active_backend

        # Ensure 3-channel BGR
        if bgr_image.ndim == 2:
            bgr = cv2.cvtColor(bgr_image, cv2.COLOR_GRAY2BGR)
        elif bgr_image.shape[2] == 4:
            bgr = cv2.cvtColor(bgr_image, cv2.COLOR_BGRA2BGR)
        else:
            bgr = bgr_image

        height, width = bgr.shape[:2]

        if self._yunet_path.exists():
            try:
                detections = self._detect_yunet(bgr, width, height)
                self._active_backend = "opencv_yunet_onnx"
                return detections, self._active_backend
            except cv2.error:
                pass

        self._active_backend = "opencv_haar_cascade"
        detections = self._detect_haar(bgr, width, height)
        return detections, self._active_backend

    def _detect_yunet(self, bgr: np.ndarray, width: int, height: int) -> List[DetectionItem]:
        # Scale very large photos (e.g. 2340x4160) down to <=1280px max side first,
        # and retry at <=1920px if 0 faces are found (catches smaller/distant faces).
        max_side = max(width, height)
        candidate_limits = [1280, 1920] if max_side > 1280 else [max_side]
        faces = None
        inv_scale = 1.0

        for limit in candidate_limits:
            scale = 1.0 if max_side <= limit else (float(limit) / float(max_side))
            infer_w = max(16, int(round(width * scale)))
            infer_h = max(16, int(round(height * scale)))
            infer_bgr = (
                bgr
                if scale == 1.0
                else cv2.resize(bgr, (infer_w, infer_h), interpolation=cv2.INTER_AREA)
            )
            detector = cv2.FaceDetectorYN.create(
                model=str(self._yunet_path),
                config="",
                input_size=(infer_w, infer_h),
                score_threshold=settings.FACE_SCORE_THRESHOLD,
                nms_threshold=settings.FACE_NMS_THRESHOLD,
                top_k=5000,
            )
            _, detected = detector.detect(infer_bgr)
            if detected is not None and len(detected) > 0:
                faces = detected
                inv_scale = 1.0 / scale
                break

        results: List[DetectionItem] = []
        if faces is None:
            return results

        for idx, face in enumerate(faces):
            x = float(face[0]) * inv_scale
            y = float(face[1]) * inv_scale
            w = float(face[2]) * inv_scale
            h = float(face[3]) * inv_scale
            score = float(face[14]) if len(face) > 14 else 0.85
            if w <= 2 or h <= 2:
                continue
            bbox = BoundingBox(
                x=max(0.0, x),
                y=max(0.0, y),
                width=max(1.0, w),
                height=max(1.0, h),
            ).clamp(width, height)
            results.append(
                DetectionItem(
                    id=f"face-{uuid.uuid4().hex[:8]}",
                    category="face",
                    label=f"Face #{idx + 1}",
                    bbox=bbox,
                    confidence=round(min(1.0, max(0.0, score)), 4),
                    extracted_text=None,
                    source="face_detector",
                    review_status="pending",
                    selected=True,
                    risk_level="high",
                    validation_note="Local YuNet face detection (no identity recognition)",
                )
            )
        return results

    def _detect_haar(self, bgr: np.ndarray, width: int, height: int) -> List[DetectionItem]:
        gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
        gray = cv2.equalizeHist(gray)

        raw_boxes: List[Tuple[int, int, int, int, float]] = []
        cascades = [self._haar_frontal, self._haar_alt]
        min_dim = max(20, int(min(width, height) * 0.03))

        for cascade_path in cascades:
            if not cascade_path.exists():
                continue
            clf = cv2.CascadeClassifier(str(cascade_path))
            if clf.empty():
                continue
            rects, reject_levels, level_weights = clf.detectMultiScale3(
                gray,
                scaleFactor=1.1,
                minNeighbors=5,
                minSize=(min_dim, min_dim),
                outputRejectLevels=True,
            )
            if len(rects) == 0:
                continue
            for (x, y, w, h), weight in zip(rects, level_weights):
                # Convert Haar level weight into a bounded [0.55..0.98] confidence score
                w_val = float(weight[0]) if hasattr(weight, "__len__") else float(weight)
                conf = min(0.98, max(0.55, 0.55 + (w_val / 10.0) * 0.4))
                raw_boxes.append((int(x), int(y), int(w), int(h), conf))

        # Deduplicate overlapping boxes across cascades via greedy NMS
        merged = self._nms(raw_boxes, iou_thresh=0.4)
        results: List[DetectionItem] = []
        for idx, (x, y, w, h, conf) in enumerate(merged):
            bbox = BoundingBox(x=float(x), y=float(y), width=float(w), height=float(h)).clamp(width, height)
            results.append(
                DetectionItem(
                    id=f"face-{uuid.uuid4().hex[:8]}",
                    category="face",
                    label=f"Face #{idx + 1}",
                    bbox=bbox,
                    confidence=round(conf, 4),
                    extracted_text=None,
                    source="face_detector",
                    review_status="pending",
                    selected=True,
                    risk_level="high",
                    validation_note="Local Haar Cascade face detection (no identity recognition)",
                )
            )
        return results

    @staticmethod
    def _nms(
        boxes: List[Tuple[int, int, int, int, float]],
        iou_thresh: float = 0.4,
    ) -> List[Tuple[int, int, int, int, float]]:
        if not boxes:
            return []
        ordered = sorted(boxes, key=lambda b: b[4], reverse=True)
        kept: List[Tuple[int, int, int, int, float]] = []
        for cand in ordered:
            cx, cy, cw, ch, _ = cand
            keep = True
            for kx, ky, kw, kh, _ in kept:
                ix1 = max(cx, kx)
                iy1 = max(cy, ky)
                ix2 = min(cx + cw, kx + kw)
                iy2 = min(cy + ch, ky + kh)
                inter = max(0, ix2 - ix1) * max(0, iy2 - iy1)
                union = cw * ch + kw * kh - inter
                if union > 0 and (inter / union) >= iou_thresh:
                    keep = False
                    break
            if keep:
                kept.append(cand)
        return kept
