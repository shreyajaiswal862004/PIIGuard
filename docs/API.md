# PIIGuard Local API Reference

Base URL (local development): `http://127.0.0.1:8000` (proxied at `/api` by Vite).

## System

### `GET /api/health`
Returns local engine status and active model backends (`face_model`, `qr_detector`, `ocr_engine`, `local_only: true`).

---

## Images

### `POST /api/images/upload`
Multipart form upload (`file`). Validates extension (`.png`, `.jpg`, `.jpeg`, `.webp`, `.bmp`), MIME type, max size (20 MB), binary integrity, and dimensions (`16..8192` px). Normalizes EXIF orientation.

Response (`201 Created`):
```json
{
  "image_id": "9f8e7d6c5b4a3210...",
  "filename": "document.png",
  "width": 1200,
  "height": 800,
  "format": "PNG",
  "size_bytes": 184220
}
```

### `GET /api/images/{image_id}/original`
Returns the EXIF-normalized `original.png`.

### `DELETE /api/images/{image_id}`
Deletes all temporary files (`original.png`, `sanitized.png`, `metadata.json`) for `image_id`.

---

## Detection & Review

### `POST /api/images/{image_id}/detect`
Runs local Face, QR, PaddleOCR, and PII detection. Optional JSON body (`DetectionOptions`):
```json
{
  "faces": true,
  "qr_codes": true,
  "emails": true,
  "phones": true,
  "aadhaar": true,
  "credit_cards": true,
  "api_keys": true,
  "include_raw_ocr": false,
  "custom_rules": []
}
```
Returns `ImageDetectionsResponse` containing unified `DetectionItem[]` (`id`, `category`, `label`, `bbox`, `confidence`, `extracted_text` [omitted for QR], `source`, `review_status`, `selected`, `risk_level`, `validation_note`).

### `GET /api/images/{image_id}/detections`
Returns stored detections for `image_id`.

### `PATCH /api/images/{image_id}/detections`
Updates `selected` or `review_status` for specified detection IDs.

### `POST /api/images/{image_id}/detections/manual`
Persists a manual box or brush mask in original image coordinates.

### `DELETE /api/images/{image_id}/detections/{detection_id}`
Removes a detection or manual mask.

---

## Redaction & Export

### `POST /api/images/{image_id}/redact`
Applies pixel-level redactions to a copy of `original.png` and writes `sanitized.png`.
```json
{
  "regions": [
    {
      "id": "face-1234",
      "category": "face",
      "bbox": { "x": 100, "y": 80, "width": 120, "height": 140 }
    }
  ],
  "effect": "pixelate",
  "intensity": 18,
  "include_preview_data_url": true
}
```
Also supports `selected_detection_ids` + `manual_regions`.

### `GET /api/images/{image_id}/export`
Streams the generated `sanitized.png` (`Content-Type: image/png`) for download.
