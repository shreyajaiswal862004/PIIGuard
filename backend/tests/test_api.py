"""End-to-end FastAPI endpoint tests for PIIGuard backend."""

import io
from pathlib import Path

from fastapi.testclient import TestClient
import numpy as np
from PIL import Image, ImageDraw

from app.main import app


client = TestClient(app)


def _make_png_bytes(width: int = 400, height: int = 300) -> bytes:
    img = Image.new("RGB", (width, height), color=(240, 244, 248))
    draw = ImageDraw.Draw(img)
    draw.rectangle([40, 40, 160, 120], fill=(220, 40, 40))
    draw.rectangle([220, 160, 360, 260], fill=(30, 140, 90))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def test_health_endpoint():
    resp = client.get("/api/health")
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    assert body["local_only"] is True


def test_cors_and_private_network_headers_for_chatgpt_and_extension():
    ext_origin = "chrome-extension://" + ("a" * 32)
    preflight = client.options(
        "/api/images/upload",
        headers={
            "Origin": "https://chatgpt.com",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Private-Network": "true",
        },
    )
    assert preflight.status_code == 200
    assert preflight.headers.get("access-control-allow-origin") == "https://chatgpt.com"
    assert preflight.headers.get("access-control-allow-private-network") == "true"

    ext_resp = client.get("/api/health", headers={"Origin": ext_origin})
    assert ext_resp.status_code == 200
    assert ext_resp.headers.get("access-control-allow-origin") == ext_origin


def test_upload_validation_rejects_bad_files_and_path_traversal():
    bad_ext = client.post(
        "/api/images/upload",
        files={"file": ("secret.txt", b"hello", "text/plain")},
    )
    assert bad_ext.status_code == 415

    empty = client.post(
        "/api/images/upload",
        files={"file": ("empty.png", b"", "image/png")},
    )
    assert empty.status_code == 400

    corrupt = client.post(
        "/api/images/upload",
        files={"file": ("corrupt.png", b"not-a-png", "image/png")},
    )
    assert corrupt.status_code == 400

    traversal = client.get("/api/images/..%2F..%2Fetc/detections")
    assert traversal.status_code in (400, 404)

    bad_id = client.get("/api/images/invalid_id_123/detections")
    assert bad_id.status_code == 400


def test_exif_orientation_normalized_on_upload():
    # Create a 120x60 image tagged with EXIF Orientation=6 (90 deg CW -> should become 60x120)
    img = Image.new("RGB", (120, 60), color=(255, 255, 255))
    exif = Image.Exif()
    exif[274] = 6  # Orientation = Rotate 90 CW
    buf = io.BytesIO()
    img.save(buf, format="JPEG", exif=exif)

    resp = client.post(
        "/api/images/upload",
        files={"file": ("rotated.jpg", buf.getvalue(), "image/jpeg")},
    )
    assert resp.status_code == 201
    data = resp.json()
    assert data["width"] == 60
    assert data["height"] == 120

    # Clean up
    del_resp = client.delete(f"/api/images/{data['image_id']}")
    assert del_resp.status_code == 200
    assert del_resp.json()["deleted"] is True


def test_full_upload_manual_redact_export_delete_lifecycle():
    png_bytes = _make_png_bytes(400, 300)
    upload = client.post(
        "/api/images/upload",
        files={"file": ("sample_doc.png", png_bytes, "image/png")},
    )
    assert upload.status_code == 201
    image_id = upload.json()["image_id"]

    try:
        # 1. Add manual redaction box over the red rectangle [40..160, 40..120]
        manual_add = client.post(
            f"/api/images/{image_id}/detections/manual",
            json={
                "category": "manual_box",
                "label": "Sensitive Block",
                "bbox": {"x": 40, "y": 40, "width": 120, "height": 80},
                "selected": True,
            },
        )
        assert manual_add.status_code == 200
        det_list = manual_add.json()["detections"]
        assert len(det_list) == 1
        det_id = det_list[0]["id"]

        # 2. Verify GET detections returns stored item
        get_det = client.get(f"/api/images/{image_id}/detections")
        assert get_det.status_code == 200
        assert len(get_det.json()["detections"]) == 1

        # 3. Redact with solid black + an extra brush stroke region
        redact_resp = client.post(
            f"/api/images/{image_id}/redact",
            json={
                "selected_detection_ids": [det_id],
                "manual_regions": [
                    {
                        "bbox": {"x": 10, "y": 10, "width": 20, "height": 20},
                        "points": [{"x": 15, "y": 15}, {"x": 25, "y": 15}],
                        "stroke_width": 8,
                    }
                ],
                "effect": "black",
                "intensity": 18,
                "include_preview_data_url": True,
            },
        )
        assert redact_resp.status_code == 200
        rdata = redact_resp.json()
        assert rdata["redacted_regions_count"] == 2
        assert rdata["preview_data_url"].startswith("data:image/png;base64,")

        # 4. Export sanitized PNG and verify pixel-level changes
        export_resp = client.get(f"/api/images/{image_id}/export")
        assert export_resp.status_code == 200
        assert export_resp.headers["content-type"] == "image/png"

        exported_img = Image.open(io.BytesIO(export_resp.content)).convert("RGB")
        orig_img = Image.open(io.BytesIO(png_bytes)).convert("RGB")
        exp_arr = np.array(exported_img)
        orig_arr = np.array(orig_img)

        # Redacted red box [40..160, 40..120] must now be solid black (0,0,0)
        assert np.all(exp_arr[45:115, 45:155] == 0)
        # Unselected green box [220..360, 160..260] must remain pixel-identical
        assert np.array_equal(exp_arr[165:255, 225:355], orig_arr[165:255, 225:355])

        # Original endpoint must still return the unredacted original image
        orig_resp = client.get(f"/api/images/{image_id}/original")
        assert orig_resp.status_code == 200
        fetched_orig = np.array(Image.open(io.BytesIO(orig_resp.content)).convert("RGB"))
        assert np.array_equal(fetched_orig, orig_arr)
    finally:
        del_resp = client.delete(f"/api/images/{image_id}")
        assert del_resp.status_code == 200
        assert client.get(f"/api/images/{image_id}/detections").status_code == 404
