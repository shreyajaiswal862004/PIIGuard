# PIIGuard Architecture

## Overview

PIIGuard is split into two localhost-bound components:

1. **React + Vite Frontend (`piiguard-ui/`)**:
   - **Text Privacy Scanner**: Client-side regex & checksum scanning (`src/detection.js`, `src/App.jsx`).
   - **Visual Privacy Workspace (`src/components/VisualWorkspace.jsx`)**: Uploads images to the local FastAPI backend, renders interactive overlays on a DPI/zoom/pan-invariant stage (`src/utils/coordinates.js`), supports Select, Draw Box, Brush, Eraser, Undo/Redo, and previews/exports backend-redacted PNGs.
   - **Vite Dev Proxy (`vite.config.js`)**: Proxies `/api/*` requests directly to `http://127.0.0.1:8000`.

2. **Python + FastAPI Backend (`backend/`)**:
   - **API Layer (`app/api/routes/`)**:
     - `image.py`: Upload validation (extension, MIME, size, Pillow `verify()`, dimension bounds, EXIF orientation normalization), original retrieval, and deletion.
     - `detection.py`: Runs the unified `DetectionPipeline` and manages detection review/manual masks.
     - `redaction.py`: Renders pixel-level redactions onto a copy of `original.png` and serves `sanitized.png`.
   - **Services Layer (`app/services/`)**:
     - `face_detector.py`: OpenCV `FaceDetectorYN` (YuNet ONNX) with OpenCV Haar Cascade fallback and NMS deduplication. Never computes facial embeddings or identities.
     - `qr_detector.py`: OpenCV `QRCodeDetector` (`detectMulti` + `detect` across color & grayscale). Returns bounding boxes while withholding decoded payloads.
     - `ocr_engine.py`: Local `PaddleOCR` (`enable_mkldnn=False`, `PADDLE_PDX_CACHE_HOME` pinned to `backend/models/paddlex`).
     - `pii_detector.py`: Deterministic matchers & validators (Email, Indian/Intl Phone, Aadhaar-like + Verhoeff note, Credit/Debit Card + Luhn, API secrets, custom regex rules).
     - `detection_pipeline.py`: Runs detectors, projects PII character spans into substring bounding boxes, checks adjacent same-row OCR lines, and deduplicates overlapping boxes by IoU.
     - `redaction_engine.py`: Applies OpenCV pixel transformations (`black`, `pixelate`, `blur`) on rectangular boxes and freehand brush polylines without modifying the original image.

## Coordinate Alignment Design

- On upload, Pillow's `ImageOps.exif_transpose()` normalizes any EXIF-rotated JPEG/PNG into canonical top-left pixel coordinates and saves `original.png` stripped of EXIF metadata.
- The frontend renders `original.png` inside a stage sized to the exact `(width, height)` pixel dimensions, scaled and panned via CSS `transform: translate(panX, panY) scale(effectiveScale)`.
- Pointer events map back to original image pixels via `((clientX - stageRect.left) / stageRect.width) * imageWidth`, guaranteeing zero mask drift under window resize, zoom, or pan.

## Local-First Privacy Controls

- Backend binds to `127.0.0.1` in development with strict localhost CORS allowlist.
- `image_id` is validated strictly against `^[a-f0-9]{32}$` to prevent path traversal.
- Extracted sensitive text is never written to backend logs (`piiguard.*` loggers record only `image_id`, dimensions, and category counts).
- Temporary image workspaces expire automatically after `PIIGUARD_IMAGE_TTL_SECONDS` (default 3600s) and can be deleted immediately via `DELETE /api/images/{image_id}`.
