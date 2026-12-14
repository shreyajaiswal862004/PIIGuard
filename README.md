# 🛡️ PIIGuard — Local-First AI Privacy Firewall

**PIIGuard** is an on-device privacy protection suite that detects and redacts **faces, QR codes, phone numbers, Aadhaar-like IDs, payment cards, emails, and API secrets** across images and text documents **before** any file leaves your computer.

All computer vision, optical character recognition (OCR), deterministic PII validation, and pixel-level masking run strictly on your local machine (`127.0.0.1`) — zero bytes of raw data are ever sent to external servers.

---

## Table of Contents

- [Why PIIGuard?](#why-piiguard)
- [Visual Redaction Showcase (Before &amp; After)](#visual-redaction-showcase-before--after)
- [How Visual Masking Works (Blur vs. Pixelate vs. Solid Black)](#how-visual-masking-works-blur-vs-pixelate-vs-solid-black)
- [How Phone, Numeric &amp; Text PII Redaction Works](#how-phone-numeric--text-pii-redaction-works)
- [Chrome Extension (ChatGPT Fail-Closed Privacy Shield)](#chrome-extension-chatgpt-fail-closed-privacy-shield)
- [Project Architecture &amp; Directory Structure](#project-architecture--directory-structure)
- [Installation &amp; Model Setup](#installation--model-setup)
- [Running Locally on Your Laptop (Step-by-Step)](#running-locally-on-your-laptop-step-by-step)
- [Running Tests](#running-tests)
- [Additional Documentation](#additional-documentation)

---

## Why PIIGuard?

Every day, users paste logs, ID cards, screenshots, and personal photos into cloud AI tools. Once uploaded, EXIF GPS tags, faces, phone numbers, financial numbers, and private keys permanently leave user control.

PIIGuard closes this privacy gap at two entry points:

1. **Local React Web Studio (`http://127.0.0.1:5173`)** — Inspect, draw manual masks, filter PII categories, and export flattened, metadata-free PNGs or sanitized text.
2. **ChatGPT Chrome MV3 Extension (`chatgpt.com`)** — Intercepts outbound file uploads and message sends in-browser, scans images locally via FastAPI (`127.0.0.1:8000`), and **blocks unredacted uploads by default (fail-closed)** if the local engine is offline.

---

## Visual Redaction Showcase (Before & After)

### 1. Local Visual Privacy Workspace (`VisualWorkspace`)

Upload PNG, JPG, WEBP, or BMP files locally. Use the top toolbar to switch between **Blur**, **Pixelate**, and **Solid Black** modes, adjust redaction intensity, filter detections by category (`Faces`, `QR`, `Emails`, `Phones`, `Aadhaar`, `Cards`, `Secrets`, `Manual`), or draw custom boxes and brush strokes directly on the HTML5 canvas.

![PIIGuard Visual Privacy Workspace](docs/screenshots/visual-studio-empty.png)

---

### 2. Multi-Face Detection & Blur / Pixelate Redaction

| Stage                                            |                                           Screenshot                                           | Redaction Mode & What Happens                                                                                                                                                                                                                                                                                              |
| :----------------------------------------------- | :---------------------------------------------------------------------------------------------: | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Original Input**                         |       ![Original group photo before redaction](docs/screenshots/demo-dinner-original.jpg)       | **No Redaction Applied:** Original 5-person photo (`1600×1200`) containing exposed facial identities before local scanning.                                                                                                                                                                                       |
| **Detected + Blur Preview**                |    ![Detected faces with Gaussian Blur applied](docs/screenshots/demo-dinner-blur-boxes.jpg)    | **Gaussian Blur (`blur` mode):** OpenCV YuNet ONNX locates all 5 faces (`Face 1`–`Face 5`, confidence scores shown above each green bounding box) and applies multi-pass **Gaussian blur** inside each detected region so facial features are softened while keeping surrounding scene details visible. |
| **Sanitized Studio Output (`Pixelate`)** | ![Web Studio Pixelated Face Redaction Output](docs/screenshots/demo-dinner-pixelate-studio.jpg) | **Coarse Pixelation (`pixelate` mode):** All `5/5` active face detections are converted into coarse, irreversible pixel blocks (`Sanitized Preview` active), original image EXIF metadata is stripped, and the flattened PNG is ready for **Download PNG**.                                              |

---

### 3. ChatGPT Chrome Extension Interception (`Solid Black` Redaction)

| Step                                             |                                                Screenshot                                                | What Happens Before Upload                                                                                                                                                                                                                                                          |
| :----------------------------------------------- | :-------------------------------------------------------------------------------------------------------: | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. Original Image Selected**             |                 ![Original 10-person team photo](docs/screenshots/demo-team-original.jpg)                 | User selects a 10-person photo (`522×350`) for upload on `chatgpt.com`. PIIGuard's `MAIN`-world hook (`page_hook.js`) intercepts the file before ChatGPT can transmit it.                                                                                                  |
| **2. Interception Modal (`Black` Mode)** |    ![ChatGPT Privacy Check Modal with Solid Black Redaction](docs/screenshots/chatgpt-modal-black.jpg)    | PIIGuard detects **`10/10` faces** (`92%–94%` confidence) and applies **Solid Black Mask (`BLACK`)** pixel replacement across every face region. Upload remains blocked until the user reviews detections and clicks **Attach Redacted Image to ChatGPT**. |
| **3. Safe Re-Injection into ChatGPT**      | ![Sanitized image attached inside ChatGPT prompt composer](docs/screenshots/chatgpt-reinjected-black.png) | Only the flattened, EXIF-free PNG with **Solid Black** face masks enters the ChatGPT attachment box, accompanied by the floating **PIIGuard: Active \| Shield Image** status bar.                                                                                       |

---

### 4. Automated Text PII Redaction Workspace

When scanning raw text, logs, or `.txt` files, PIIGuard classifies every finding into an expandable **Detection Hierarchy** (`1. Credentials & Secrets`, `2. Financial Data`, `3. Personal Information`) and replaces checked items with semantic placeholders (`[REDACTED_EMAIL]`, `[REDACTED_PHONE_NUMBER]`, `[REDACTED_NATIONAL_ID]`, `[REDACTED_STRIPE_KEY]`, etc.).

![PIIGuard Automated Text PII Redaction Workspace](docs/screenshots/text-pii-redaction.jpg)

---

## How Visual Masking Works (Blur vs. Pixelate vs. Solid Black)

In `backend/app/services/redaction_engine.py`, pixel transformations always read from the **immutable original image copy** (preventing cumulative distortion on re-exports) and decode with automatic EXIF orientation flattening and metadata removal:

| Mode                               | Visual Behavior                                                                                                                                                                        | Strength & When to Use                                                                                                       |
| :--------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------- |
| **Gaussian Blur (`blur`)** | Applies double-pass OpenCV `cv2.GaussianBlur` with intensity-scaled odd kernel size (`>= 15px`) inside the bounding box or brush polygon.                                          | Clean, natural visual obfuscation for presentations, demos, and non-adversarial sharing.                                     |
| **Pixelate (`pixelate`)**  | Downsamples the region using `cv2.INTER_AREA` into coarse grid blocks (guaranteed `<= 4px` blocks on tiny boxes) and scales back up with nearest-neighbor (`cv2.INTER_NEAREST`). | **Recommended default** — permanently discards fine facial geometry and small text glyphs.                            |
| **Solid Black (`black`)**  | Overwrites every pixel channel `(B, G, R)` inside the box or freehand brush mask with pure black (`0, 0, 0`) while keeping full alpha opacity (`255`).                           | **Maximum irreversibility** — ideal for sensitive IDs, Aadhaar numbers, payment cards, and strict compliance uploads. |

> [!IMPORTANT]
> **Security Note on Blur vs. Pixelate / Solid Black**: Gaussian blur reduces readability, but strong statistical or AI deblurring tools can sometimes approximate blurred characters or faces. Choose **Pixelate** or **Solid Black** whenever sharing sensitive documents externally.

---

## How Phone, Numeric & Text PII Redaction Works

PIIGuard does **not** rely on blind digit matching—random numbers (timestamps, order IDs, product SKUs) are filtered out using **priority ordering**, **mathematical checksum verification**, and **neighboring keyword context checks**.

### Detection Priority Order (`occupied_spans`)

Scanned text passes through rules in strict priority order in `backend/app/services/pii_detector.py` so overlapping spans never double-trigger or slice a longer credential:

```text
1. API Keys & Secrets  ──▶  2. Payment Cards (13–19 digits, Luhn)
                                       │
                                       ▼
3. Email Addresses     ──▶  4. Aadhaar IDs (12 digits, Verhoeff)
                                       │
                                       ▼
5. Phone Numbers       ──▶  6. User Custom Regex Rules
```

*(Running 16-digit cards and 12-digit Aadhaar IDs **before** 10-digit phone numbers prevents PIIGuard from mistakenly cutting a credit card or Aadhaar sequence into a false 10-digit phone number.)*

### Rule-by-Rule Breakdown

| Category                            | Pattern & Format Rules                                                                                                                                                                                                                                                                                                                                                      | Validation & False-Positive Protection                                                                                                                                                                                                                      | Example Placeholder                                                            |
| :---------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------- |
| **Phone Numbers**             | **Backend**: Matches Indian mobile numbers (`+91 9876543210`, `+91-9876543210`, `919876543210`, `09876543210`, bare `10`-digit starting with `6–9`) **and** international E.164 numbers (`+1 (415) 555-0192`, requiring `>= 10` total digits).**Frontend Text Tab**: Matches Indian mobile numbers (`+91`/`91`/`0`/bare 10-digit). | **Context Exclusion Guard**: Checks the preceding `30–35` characters. Numbers preceded by `Customer ID:`, `Employee ID:`, `Order ID:`, `Transaction ID:`, `Reference Number:`, or `Product Code:` are automatically **ignored**. | `[REDACTED_PHONE_NUMBER]`                                                    |
| **Aadhaar-Like 12-Digit IDs** | Matches exact 12-digit sequences in continuous (`458912348901`), space-separated (`4589 1234 8901`), or hyphenated (`4589-1234-8901`) groups without capturing slices of longer IDs.                                                                                                                                                                                  | Runs **Verhoeff checksum validation** (`passes_verhoeff`) and checks leading digit (`2–9`). Validated candidates score `0.94` confidence (`0.80` if pattern-only for manual review).                                                         | `[REDACTED_NATIONAL_ID]`                                                     |
| **Credit / Debit Cards**      | Matches `13` to `19` digit card sequences separated by spaces or hyphens (`4532 8901 2345 8921`, `5412-7534-9012-3456`).                                                                                                                                                                                                                                            | Must pass the **Luhn Mod-10 checksum** (`is_valid_luhn`), rejects trivial repeated digits (`0000...`), and skips matches preceded within `40` chars by `Order ID` / `Transaction ID` / `Reference Number`.                                | `[REDACTED_CARD_NUMBER]`                                                     |
| **Email Addresses**           | RFC-style address matcher (`local@domain.tld`).                                                                                                                                                                                                                                                                                                                           | Rejects leading/trailing/consecutive dots (`..`), invalid domain hyphens, missing TLD, and trailing word boundary mismatches.                                                                                                                             | `[REDACTED_EMAIL]`                                                           |
| **API Keys & Tokens**         | Matches Stripe (`sk_live_`, `sk_test_`), Google Cloud (`AIzaSy...`), AWS (`AKIA...`), GitHub (`ghp_`/`github_pat_`), Slack (`xox...`), Bearer tokens, JWTs (`eyJ...`), and labeled keys (`api_key=...`).                                                                                                                                                  | OCR matcher tolerates spaces/hyphens where underscores were misread in low-res screenshots.                                                                                                                                                                 | `[REDACTED_STRIPE_KEY]`, `[REDACTED_GCP_KEY]`, `[REDACTED_BEARER_TOKEN]` |
| **OCR Inline Box Projection** | When sensitive digits appear mid-sentence inside an image (e.g., `"Call +91 9876543210 today"`), `_substring_bbox` computes start/end character proportions across the OCR line width.                                                                                                                                                                                  | Crops and redacts **only the matched PII box** (+`4px` horizontal padding) instead of blacking out innocent surrounding words.                                                                                                                      | Pixel-level box overlay                                                        |

> [!NOTE]
> Checksum algorithms (**Luhn** for payment cards and **Verhoeff** for 12-digit Aadhaar patterns) dramatically cut down false alarms, but they identify *mathematically plausible* sensitive numbers for human confirmation—they do not prove an identifier was officially issued.

---

## Chrome Extension (ChatGPT Fail-Closed Privacy Shield)

Load `PIIGuard/extension/` directly in Google Chrome:

1. Open `chrome://extensions` and turn on **Developer mode** (top right).
2. Click **Load unpacked** and select `PIIGuard/extension`.
3. Open `https://chatgpt.com` (refresh once after loading):
   - **Image Upload Firewall (`page_hook.js` + `content.js` + `background.js`)**: Selecting, pasting, or dragging an image into ChatGPT intercepts the upload *before* network egress, relays it strictly to local FastAPI (`http://127.0.0.1:8000`), displays the Shadow DOM review modal with **Pixelate / Black / Blur** options, and re-injects **only** the sanitized PNG.
   - **Fail-Closed Guarantee**: If the local FastAPI backend is stopped or unreachable, PIIGuard shows an explicit **Blocked unredacted upload** warning and refuses to let the original unredacted file pass to ChatGPT unless manually handled.
   - **Prompt Text Guard**: Scans typed or highlighted text in-browser for PII and warns before submitting unredacted sensitive data.

---

## Project Architecture & Directory Structure

```text
PIIGuard/
├── backend/
│   ├── app/
│   │   ├── main.py                  # FastAPI lifespan, OCR startup pre-warm & localhost CORS/PNA
│   │   ├── api/routes/              # image.py, detection.py, redaction.py
│   │   ├── core/config.py           # Local paths, thresholds, size limits & TTL config
│   │   ├── schemas/detection.py     # Pydantic models (BoundingBox, DetectionItem, etc.)
│   │   ├── services/
│   │   │   ├── face_detector.py     # Multi-scale YuNet ONNX + Haar Cascade fallback
│   │   │   ├── qr_detector.py       # OpenCV QRCodeDetector (bounding box only)
│   │   │   ├── ocr_engine.py        # Local PaddleOCR PP-OCRv4 CPU wrapper
│   │   │   ├── pii_detector.py      # Phone, Aadhaar (Verhoeff), Card (Luhn), Email & Secrets
│   │   │   ├── detection_pipeline.py# Unified pipeline + cross-line merge + substring bbox
│   │   │   └── redaction_engine.py  # Blur, Pixelate & Solid Black pixel transformer
│   │   └── utils/image_utils.py     # Magic-byte validation, EXIF transpose & 1-hr TTL cleanup
│   ├── models/                      # face_detection_yunet_2023mar.onnx & paddlex PP-OCRv4
│   ├── tests/                       # Pytest suite (API, detectors, PII checksums, redaction)
│   └── requirements.txt
├── piiguard-ui/                     # React 19 + Vite + Tailwind CSS v4 Workspace
│   ├── src/
│   │   ├── App.jsx                  # Text Redaction Studio, Rules Config & Health HUD
│   │   ├── components/VisualWorkspace.jsx # Canvas Box/Brush editor & Redaction preview
│   │   ├── services/api.js          # Local FastAPI client
│   │   ├── utils/coordinates.js     # Screen <-> original pixel coordinate math
│   │   └── detection.js             # Client-side Text PII detector helpers
│   └── tests/                       # Vitest unit tests (extension hooks & coordinates)
├── extension/                       # Chrome Manifest V3 extension for ChatGPT
│   ├── manifest.json                # MAIN + ISOLATED world script configuration
│   ├── page_hook.js                 # Fetch / FileList / drag-drop upload interceptor
│   ├── content.js                   # Shadow DOM modal & ChatGPT composer integration
│   ├── background.js                # Localhost FastAPI relay service worker
│   ├── detector.js                  # In-browser PII pattern scanner
│   └── popup.html / popup.js        # Extension status & settings popup
└── docs/
    ├── ARCHITECTURE.md
    ├── API.md
    ├── TROUBLESHOOTING.md
    └── screenshots/                 # Real UI & redaction result screenshots
```

---

## Installation & Model Setup

### 1. Backend (Python 3.11)

```powershell
cd PIIGuard\backend
python -m venv venv
.\venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

### 2. Local Vision & OCR Models (`backend/models/`)

1. **YuNet Face Detector** (falls back to OpenCV built-in Haar Cascades if absent):
   `PIIGuard/backend/models/face_detection_yunet_2023mar.onnx`
2. **PaddleOCR (`PP-OCRv4`)**:
   Stored locally inside `PIIGuard/backend/models/paddlex/official_models/` (`PP-OCRv4_mobile_det` and `en_PP-OCRv4_mobile_rec`) via `PADDLE_PDX_CACHE_HOME` for 100% offline CPU inference (~1.65s–1.81s warm latency).

### 3. Frontend (`piiguard-ui`)

```powershell
cd PIIGuard\piiguard-ui
npm install
```

---

## Running Locally on Your Laptop (Step-by-Step)

Because PIIGuard runs AI vision & OCR strictly on your machine instead of the cloud, keep the local server terminal(s) open while using it.

### Quick Guide: Which Terminals Do You Need?

| What You Want to Use                          | Terminals Required                                                         | Browser URL / Surface                               |
| :-------------------------------------------- | :------------------------------------------------------------------------- | :-------------------------------------------------- |
| **ChatGPT Image & Text Privacy Shield** | **Terminal 1 (Backend)** only + Chrome Extension loaded              | `https://chatgpt.com`                             |
| **PIIGuard Web Studio + ChatGPT**       | **Terminal 1 (Backend)** **+** **Terminal 2 (Frontend)** | `http://127.0.0.1:5173` + `https://chatgpt.com` |

> [!TIP]
> The Chrome extension talks directly to the FastAPI backend (`127.0.0.1:8000`), so **you do NOT need Terminal 2 (Frontend)** if you only want ChatGPT upload protection. Start both terminals when you want the standalone Web Studio UI as well.

---

### Terminal 1 — Start the Local Backend (`PIIGuard\backend`)

Open a terminal inside the **`PIIGuard\backend`** folder (`d:\AAProject Folders\AI Security\PIIGuard-2\PIIGuard\backend`):

```powershell
cd PIIGuard\backend
.\venv\Scripts\uvicorn.exe app.main:app --host 127.0.0.1 --port 8000 --reload
```

*(If your terminal is already inside `PIIGuard\`, run `cd backend` first; if already inside `PIIGuard\backend`, just run the `uvicorn` line.)*
Wait ~2–5 seconds until you see `Uvicorn running on http://127.0.0.1:8000` (and OCR model pre-warm complete). You can confirm it is live by visiting `http://127.0.0.1:8000/api/health`.

---

### Terminal 2 — Start the React Web Studio (`PIIGuard\piiguard-ui`, Optional for ChatGPT-only use)

Open a **second** terminal inside the **`PIIGuard\piiguard-ui`** folder (`d:\AAProject Folders\AI Security\PIIGuard-2\PIIGuard\piiguard-ui`):

```powershell
cd PIIGuard\piiguard-ui
npm run dev
```

*(Or from the `PIIGuard` folder, simply run `npm run dev`.)*
Then open **`http://127.0.0.1:5173`** in Chrome. Vite automatically proxies all `/api/*` requests to `http://127.0.0.1:8000`.

---

## Running Tests

**Backend suite (`pytest`):**

```powershell
cd PIIGuard\backend
.\venv\Scripts\python.exe -m pytest -v
```

**Frontend & Extension test suite (`Vitest` + `Oxlint` + `Vite Build`):**

```powershell
cd PIIGuard\piiguard-ui
npm test -- --run
npm run lint
npm run build
```

---

## Additional Documentation

- [Architecture Documentation](docs/ARCHITECTURE.md)
- [API Reference](docs/API.md)
- [Troubleshooting Guide](docs/TROUBLESHOOTING.md)
