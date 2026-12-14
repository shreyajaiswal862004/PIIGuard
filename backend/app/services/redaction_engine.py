"""Actual pixel-level image redaction engine using OpenCV and Pillow.

Security notes:
- Always reads from the immutable original image and writes a separate sanitized PNG.
- Solid black masking and coarse pixelation provide stronger concealment than Gaussian blur;
  blur should not be treated as guaranteed irreversible anonymization.
"""

from typing import List

import cv2
import numpy as np

from app.schemas.detection import BoundingBox, RedactionEffect, RedactionRegion


class RedactionEngine:
    """Applies blur, pixelation, or solid black masking directly to image pixels."""

    @staticmethod
    def apply_redactions(
        bgr_or_bgra_image: np.ndarray,
        regions: List[RedactionRegion],
        default_effect: RedactionEffect = "pixelate",
        intensity: int = 18,
    ) -> np.ndarray:
        """Return a new image copy with all requested regions redacted."""
        output = bgr_or_bgra_image.copy()
        height, width = output.shape[:2]

        # Build a boolean mask if there are brush strokes, or apply per-region cleanly
        for region in regions:
            effect = region.effect or default_effect
            if region.points and len(region.points) >= 1:
                output = RedactionEngine._redact_brush_stroke(
                    output, region, effect, intensity, width, height
                )
            else:
                bbox = region.bbox.clamp(width, height)
                output = RedactionEngine._redact_bbox(
                    output, bbox, effect, intensity, width, height
                )

        return output

    @staticmethod
    def _redact_bbox(
        image: np.ndarray,
        bbox: BoundingBox,
        effect: RedactionEffect,
        intensity: int,
        img_w: int,
        img_h: int,
    ) -> np.ndarray:
        x1 = max(0, int(np.floor(bbox.x)))
        y1 = max(0, int(np.floor(bbox.y)))
        x2 = min(img_w, int(np.ceil(bbox.x + bbox.width)))
        y2 = min(img_h, int(np.ceil(bbox.y + bbox.height)))
        if x2 <= x1 or y2 <= y1:
            return image

        roi = image[y1:y2, x1:x2]
        redacted_roi = RedactionEngine._transform_roi(roi, effect, intensity)
        image[y1:y2, x1:x2] = redacted_roi
        return image

    @staticmethod
    def _redact_brush_stroke(
        image: np.ndarray,
        region: RedactionRegion,
        effect: RedactionEffect,
        intensity: int,
        img_w: int,
        img_h: int,
    ) -> np.ndarray:
        stroke_px = max(4, int(round(region.stroke_width or 24)))
        pts = np.array(
            [[int(round(p.x)), int(round(p.y))] for p in (region.points or [])],
            dtype=np.int32,
        )
        if len(pts) == 0:
            return image

        mask = np.zeros((img_h, img_w), dtype=np.uint8)
        if len(pts) == 1:
            cv2.circle(mask, (int(pts[0][0]), int(pts[0][1])), max(2, stroke_px // 2), 255, -1)
        else:
            cv2.polylines(mask, [pts], isClosed=False, color=255, thickness=stroke_px, lineType=cv2.LINE_AA)

        ys, xs = np.where(mask > 0)
        if len(xs) == 0:
            return image

        x1, x2 = int(xs.min()), int(xs.max()) + 1
        y1, y2 = int(ys.min()), int(ys.max()) + 1

        roi = image[y1:y2, x1:x2]
        transformed = RedactionEngine._transform_roi(roi, effect, intensity)
        sub_mask = mask[y1:y2, x1:x2] > 0
        roi[sub_mask] = transformed[sub_mask]
        image[y1:y2, x1:x2] = roi
        return image

    @staticmethod
    def _transform_roi(
        roi: np.ndarray,
        effect: RedactionEffect,
        intensity: int,
    ) -> np.ndarray:
        rh, rw = roi.shape[:2]
        channels = roi.shape[2] if roi.ndim == 3 else 1

        if effect == "black":
            filled = np.zeros_like(roi)
            if channels == 4:
                # Preserve full opacity on alpha channel so black mask isn't transparent
                filled[:, :, 3] = 255
            return filled

        if effect == "pixelate":
            # Block size scales with intensity (e.g., 10..32px blocks)
            block = max(6, min(max(rw, rh), int(intensity)))
            small_w = max(1, rw // block)
            small_h = max(1, rh // block)
            # If ROI is small, ensure at most 2x2 or 3x3 blocks so original glyphs cannot be read
            if small_w == rw and rw > 2:
                small_w = max(1, rw // 4)
            if small_h == rh and rh > 2:
                small_h = max(1, rh // 4)
            down = cv2.resize(roi, (small_w, small_h), interpolation=cv2.INTER_AREA)
            return cv2.resize(down, (rw, rh), interpolation=cv2.INTER_NEAREST)

        # Gaussian blur fallback
        ksize = max(15, int(intensity) * 2 + 1)
        if ksize % 2 == 0:
            ksize += 1
        # Repeat blur passes on larger regions to strengthen visual obfuscation
        blurred = cv2.GaussianBlur(roi, (ksize, ksize), sigmaX=0)
        blurred = cv2.GaussianBlur(blurred, (ksize, ksize), sigmaX=0)
        return blurred
