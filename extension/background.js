/**
 * PIIGuard Chrome Extension MV3 Background Service Worker.
 * - Registers context menu for ChatGPT text selections.
 * - Relays intercepted image files to the local PIIGuard FastAPI backend (127.0.0.1:8000):
 *   upload -> detect -> redact -> sanitized export -> delete.
 * - Uses pure ArrayBuffer -> base64 encoding (no FileReader, which is absent in MV3 Service Workers).
 */

const BACKEND_BASES = ['http://127.0.0.1:8000', 'http://localhost:8000'];

async function backendFetch(path, options) {
  let lastErr = null;
  for (const base of BACKEND_BASES) {
    try {
      return await fetch(`${base}${path}`, options);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('Could not reach local PIIGuard backend (127.0.0.1:8000).');
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'piiguard-scan-selection',
      title: 'Scan & Redact Selection with PIIGuard',
      contexts: ['selection', 'editable'],
      documentUrlPatterns: ['https://chatgpt.com/*', 'https://chat.openai.com/*'],
    });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== 'piiguard-scan-selection' || !tab?.id) return;
  chrome.tabs.sendMessage(tab.id, {
    type: 'PIIGUARD_SCAN_SELECTION',
    text: info.selectionText || '',
  });
});

async function dataUrlToBlob(dataUrl) {
  const parts = String(dataUrl || '').split(',');
  if (parts.length !== 2) {
    throw new Error('Invalid image data URL.');
  }
  const mimeMatch = parts[0].match(/data:([^;]+);base64/i);
  const mime = mimeMatch ? mimeMatch[1] : 'image/png';
  const binary = atob(parts[1]);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime });
}

async function blobToDataUrl(blob) {
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  const mime = blob.type || 'image/png';
  return `data:${mime};base64,${btoa(binary)}`;
}

async function parseBackendError(res) {
  try {
    const data = await res.json();
    if (data?.detail) {
      return typeof data.detail === 'string' ? data.detail : JSON.stringify(data.detail);
    }
  } catch {
    // ignore
  }
  return `HTTP ${res.status} ${res.statusText}`;
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || !msg.type) return false;

  if (msg.type === 'PIIGUARD_CHECK_BACKEND') {
    backendFetch('/api/health')
      .then(async (res) => {
        if (!res.ok) throw new Error(await parseBackendError(res));
        const data = await res.json();
        sendResponse({ ok: true, health: data });
      })
      .catch((err) => {
        sendResponse({ ok: false, error: err.message || 'Backend offline' });
      });
    return true;
  }

  if (msg.type === 'PIIGUARD_IMAGE_UPLOAD_AND_DETECT') {
    (async () => {
      try {
        const blob = await dataUrlToBlob(msg.dataUrl);
        const formData = new FormData();
        formData.append('file', blob, msg.filename || 'upload.png');

        const uploadRes = await backendFetch('/api/images/upload', {
          method: 'POST',
          body: formData,
        });
        if (!uploadRes.ok) {
          throw new Error(`Upload failed: ${await parseBackendError(uploadRes)}`);
        }
        const uploaded = await uploadRes.json();

        const detectRes = await backendFetch(
          `/api/images/${encodeURIComponent(uploaded.image_id)}/detect`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(msg.options || {}),
          }
        );
        if (!detectRes.ok) {
          throw new Error(`Detection failed: ${await parseBackendError(detectRes)}`);
        }
        const detected = await detectRes.json();

        // Only fetch /original if EXIF normalization changed dimensions; otherwise reuse client dataUrl
        // to avoid transferring a 20MB+ PNG over chrome.runtime.sendMessage.
        let origDataUrl = null;
        if (
          !msg.clientWidth ||
          !msg.clientHeight ||
          uploaded.width !== msg.clientWidth ||
          uploaded.height !== msg.clientHeight
        ) {
          const origRes = await backendFetch(
            `/api/images/${encodeURIComponent(uploaded.image_id)}/original`
          );
          if (origRes.ok) {
            origDataUrl = await blobToDataUrl(await origRes.blob());
          }
        }

        sendResponse({
          ok: true,
          imageId: uploaded.image_id,
          filename: uploaded.filename,
          width: uploaded.width,
          height: uploaded.height,
          detections: detected.detections || [],
          enginesUsed: detected.engines_used || {},
          originalDataUrl: origDataUrl,
        });
      } catch (err) {
        sendResponse({
          ok: false,
          error: err.message || 'Could not reach local PIIGuard backend (127.0.0.1:8000).',
        });
      }
    })();
    return true;
  }

  if (msg.type === 'PIIGUARD_IMAGE_DETECT_ONLY') {
    (async () => {
      try {
        const detectRes = await backendFetch(
          `/api/images/${encodeURIComponent(msg.imageId)}/detect`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(msg.options || {}),
          }
        );
        if (!detectRes.ok) {
          throw new Error(`Detection failed: ${await parseBackendError(detectRes)}`);
        }
        const detected = await detectRes.json();
        sendResponse({
          ok: true,
          detections: detected.detections || [],
          enginesUsed: detected.engines_used || {},
        });
      } catch (err) {
        sendResponse({
          ok: false,
          error: err.message || 'OCR/PII detection failed.',
        });
      }
    })();
    return true;
  }

  if (msg.type === 'PIIGUARD_IMAGE_REDACT') {
    (async () => {
      try {
        const redactRes = await backendFetch(
          `/api/images/${encodeURIComponent(msg.imageId)}/redact`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              regions: msg.regions || [],
              effect: msg.effect || 'pixelate',
              intensity: msg.intensity || 18,
              include_preview_data_url: false,
            }),
          }
        );
        if (!redactRes.ok) {
          throw new Error(`Redaction failed: ${await parseBackendError(redactRes)}`);
        }
        const redactData = await redactRes.json();

        // Fetch the actual sanitized PNG from GET /api/images/{image_id}/export
        const exportRes = await backendFetch(
          `/api/images/${encodeURIComponent(msg.imageId)}/export`
        );
        if (!exportRes.ok) {
          throw new Error(`Sanitized export failed: ${await parseBackendError(exportRes)}`);
        }
        const exportBlob = await exportRes.blob();
        if (!exportBlob || exportBlob.size === 0) {
          throw new Error('Sanitized export returned an empty file.');
        }
        const exportedDataUrl = await blobToDataUrl(exportBlob);

        sendResponse({
          ok: true,
          previewDataUrl: exportedDataUrl,
          redactedCount: redactData.redacted_regions_count,
          securityNote: redactData.security_note,
        });
      } catch (err) {
        sendResponse({ ok: false, error: err.message || 'Redaction/export failed.' });
      }
    })();
    return true;
  }

  if (msg.type === 'PIIGUARD_IMAGE_DELETE') {
    backendFetch(`/api/images/${encodeURIComponent(msg.imageId)}`, {
      method: 'DELETE',
    })
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  return false;
});
