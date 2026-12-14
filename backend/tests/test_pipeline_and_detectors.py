"""Integration tests for Face, QR, PaddleOCR, PII detection, and end-to-end API pipeline."""

import io
from pathlib import Path

import cv2
from fastapi.testclient import TestClient
import numpy as np
from PIL import Image, ImageDraw, ImageFont

from app.main import app
from app.services.detection_pipeline import DetectionPipeline
from app.services.face_detector import FaceDetectorService
from app.services.qr_detector import QRDetectorService


client = TestClient(app)


def _load_font(size: int = 26) -> ImageFont.ImageFont:
    for candidate in (
        r"C:\Windows\Fonts\arial.ttf",
        r"C:\Windows\Fonts\consola.ttf",
        r"C:\Windows\Fonts\segoeui.ttf",
    ):
        if Path(candidate).exists():
            return ImageFont.truetype(candidate, size=size)
    return ImageFont.load_default()


def _make_qr_array(payload: str, scale: int = 6) -> np.ndarray:
    encoder = cv2.QRCodeEncoder.create()
    qr = encoder.encode(payload)
    # Add quiet zone border around QR matrix
    bordered = cv2.copyMakeBorder(qr, 4, 4, 4, 4, cv2.BORDER_CONSTANT, value=255)
    resized = cv2.resize(
        bordered,
        (bordered.shape[1] * scale, bordered.shape[0] * scale),
        interpolation=cv2.INTER_NEAREST,
    )
    return cv2.cvtColor(resized, cv2.COLOR_GRAY2BGR)


def _make_synthetic_document_image() -> np.ndarray:
    """Create a synthetic document image containing PII text and two QR codes."""
    img = Image.new("RGB", (1100, 700), color=(255, 255, 255))
    draw = ImageDraw.Draw(img)
    font = _load_font(26)

    lines = [
        "PIIGUARD SYNTHETIC PRIVACY TEST DOCUMENT",
        "Email: alice.mercer@example.org",
        "Phone: +91 9876543210",
        "Aadhaar: 4589 1234 8901",
        "Card: 4111 1111 1111 1111",
        "Secret: " "sk_" "live_51AbCdEfGhIjKlMnOpQrStUv",
        "Unselected Public Note: Document Version 2.0",
    ]
    y = 40
    for line in lines:
        draw.text((40, y), line, fill=(10, 10, 10), font=font)
        y += 65

    bgr = cv2.cvtColor(np.array(img), cv2.COLOR_RGB2BGR)

    # Paste two distinct QR codes on the right side
    qr1 = _make_qr_array("https://example.invalid/sensitive-token-1", scale=5)
    qr2 = _make_qr_array("https://example.invalid/sensitive-token-2", scale=5)
    bgr[40 : 40 + qr1.shape[0], 800 : 800 + qr1.shape[1]] = qr1
    bgr[360 : 360 + qr2.shape[0], 800 : 800 + qr2.shape[1]] = qr2

    return bgr


def test_qr_detector_finds_multiple_qrs_without_exposing_payload():
    doc = _make_synthetic_document_image()
    detector = QRDetectorService()
    qrs, engine = detector.detect(doc)
    assert engine == "opencv_qrcode_detector"
    assert len(qrs) >= 2
    for qr in qrs:
        assert qr.category == "qr_code"
        # Privacy rule: decoded QR payload must not be exposed
        assert qr.extracted_text is None
        assert qr.bbox.width > 50 and qr.bbox.height > 50


def test_face_detector_initializes_and_handles_blank_and_nms():
    detector = FaceDetectorService()
    blank = np.full((240, 320, 3), 240, dtype=np.uint8)
    faces_blank, engine = detector.detect(blank)
    assert engine in ("opencv_yunet_onnx", "opencv_haar_cascade")
    assert faces_blank == []

    # Verify NMS deduplicates overlapping candidate boxes while preserving distinct faces
    overlapping = [
        (10, 10, 80, 80, 0.92),
        (14, 12, 78, 78, 0.81),
        (180, 20, 75, 75, 0.89),
    ]
    kept = FaceDetectorService._nms(overlapping, iou_thresh=0.4)
    assert len(kept) == 2
    assert kept[0][4] == 0.92
    assert kept[1][4] == 0.89


def test_detection_pipeline_detects_qr_and_ocr_pii_in_synthetic_document():
    doc = _make_synthetic_document_image()
    pipeline = DetectionPipeline()
    detections, engines = pipeline.run(doc)

    assert "ocr" in engines
    assert "qr_code" in engines
    assert "face" in engines

    categories = {d.category for d in detections}
    assert "qr_code" in categories
    assert "email" in categories
    assert "phone" in categories
    assert "aadhaar" in categories
    assert "credit_card" in categories
    assert "api_key" in categories

    # Verify QR items never leak extracted_text
    for d in detections:
        if d.category == "qr_code":
            assert d.extracted_text is None


def test_api_end_to_end_detect_redact_and_export_synthetic_document():
    doc_bgr = _make_synthetic_document_image()
    ok, png_buf = cv2.imencode(".png", doc_bgr)
    assert ok

    upload = client.post(
        "/api/images/upload",
        files={"file": ("synthetic_pii.png", png_buf.tobytes(), "image/png")},
    )
    assert upload.status_code == 201
    image_id = upload.json()["image_id"]

    try:
        detect = client.post(f"/api/images/{image_id}/detect", json={})
        assert detect.status_code == 200
        det_data = detect.json()
        assert len(det_data["detections"]) >= 5

        redact = client.post(
            f"/api/images/{image_id}/redact",
            json={"effect": "pixelate", "intensity": 20},
        )
        assert redact.status_code == 200
        assert redact.json()["redacted_regions_count"] == len(det_data["detections"])

        exported = client.get(f"/api/images/{image_id}/export")
        assert exported.status_code == 200
        exp_arr = np.array(Image.open(io.BytesIO(exported.content)).convert("RGB"))
        orig_arr = cv2.cvtColor(doc_bgr, cv2.COLOR_BGR2RGB)

        # Redacted image must differ from original in detected regions
        assert not np.array_equal(exp_arr, orig_arr)

        # Bottom-left public margin (unselected region) must remain untouched
        assert np.array_equal(exp_arr[640:695, 20:300], orig_arr[640:695, 20:300])
    finally:
        client.delete(f"/api/images/{image_id}")
