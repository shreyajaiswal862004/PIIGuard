# Model Installation & Troubleshooting Guide

## Model Storage

All local models are stored inside `PIIGuard/backend/models/`:
- `face_detection_yunet_2023mar.onnx`: OpenCV YuNet face detection model (~233 KB). If absent, `FaceDetectorService` falls back automatically to OpenCV's built-in Haar Cascades (`haarcascade_frontalface_default.xml`, `haarcascade_frontalface_alt2.xml`).
- `paddlex/official_models/`: Local PaddleOCR detection and recognition models (`PP-OCRv6_medium_det`, `PP-OCRv6_medium_rec`). `PADDLE_PDX_CACHE_HOME` is pinned to `backend/models/paddlex` so models do not pollute your system home directory.

To download/refresh YuNet manually:
```powershell
Invoke-WebRequest -Uri "https://github.com/opencv/opencv_zoo/raw/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx" -OutFile "PIIGuard\backend\models\face_detection_yunet_2023mar.onnx"
```

---

## Common Issues & Fixes

### 1. PaddlePaddle 3.x `ConvertPirAttribute2RuntimeAttribute` oneDNN error on Windows CPU
- **Symptom**: `NotImplementedError: (Unimplemented) ConvertPirAttribute2RuntimeAttribute not support [pir::ArrayAttribute<pir::DoubleAttribute>]` inside `onednn_instruction.cc`.
- **Fix**: Already handled automatically in `app/services/ocr_engine.py` and `app/main.py` via `enable_mkldnn=False` and `FLAGS_use_mkldnn=0`.

### 2. `numpy` / `opencv-python` version mismatch during `pip install`
- **Symptom**: `opencv-python>=4.12` requires `numpy>=2.0`, while `paddlepaddle` / `paddlex` require `numpy<2.0`.
- **Fix**: `backend/requirements.txt` pins `numpy>=1.26.0,<2.0.0` and `opencv-python>=4.10.0,<4.12.0`.

### 3. Low disk space on `C:` drive during Python installation
- **Fix**: Point `TEMP` and `TMP` to a drive with free space and pass `--no-cache-dir` to `pip install`.

### 4. Frontend shows "BACKEND OFFLINE"
- Verify the FastAPI server is running on `http://127.0.0.1:8000`:
  ```powershell
  cd PIIGuard\backend
  .\venv\Scripts\uvicorn.exe app.main:app --host 127.0.0.1 --port 8000 --reload
  ```
- Confirm `GET http://127.0.0.1:8000/api/health` returns `{"status":"ok","local_only":true,...}`.
