/**
 * PIIGuard Chrome Extension Content Script for ChatGPT.
 *
 * 1. Text Protection:
 *    - Scans text as you type/paste in ChatGPT's prompt box or highlight on the page.
 *    - Intercepts Enter / Send when unredacted PII is detected (Guard Mode).
 *    - Lets you review, toggle, edit, and insert/send redacted text into ChatGPT.
 *
 * 2. Image Protection:
 *    - Intercepts image file uploads (<input type="file">), drag-and-drop, and Ctrl+V image pastes
 *      in the capture phase BEFORE ChatGPT uploads the unredacted image.
 *    - Sends the image to the local PIIGuard FastAPI backend (via background.js -> 127.0.0.1:8000)
 *      for Face, QR, PaddleOCR, and PII detection (with an offline manual-box Canvas fallback).
 *    - Lets you toggle detections, draw manual boxes, choose Pixelate/Black/Blur, preview the
 *      redacted PNG, and inject ONLY the redacted PNG into ChatGPT.
 */
(function () {
  if (window.__piiguardChatGptLoaded) return;
  window.__piiguardChatGptLoaded = true;

  const Detector = window.PIIGuardDetector;
  if (!Detector) return;

  const DEFAULT_SETTINGS = {
    rules: { ...Detector.DEFAULT_RULES },
    guardOnSend: true,
    guardImages: true,
    autoOpenOnPaste: true,
    dockCollapsed: false,
    dockPosition: null,
  };

  let settings = { ...DEFAULT_SETTINGS, rules: { ...DEFAULT_SETTINGS.rules } };
  let activeComposer = null;
  let bypassNextSend = false;
  let bypassImagePaste = false;
  let bypassImageDrop = false;
  let lastScannedText = '';
  let lastScanResult = { items: [], total: 0 };

  // Text drawer state
  const drawerState = {
    open: false,
    mode: 'composer',
    interceptedSend: false,
    originalText: '',
    items: [],
    disabledIds: new Set(),
    editedText: '',
    manuallyEdited: false,
  };

  // Image modal state
  const imgState = {
    open: false,
    loading: false,
    ocrScanning: false,
    redacting: false,
    backendOnline: false,
    error: null,
    imageId: null,
    requestId: null,
    filename: 'image.png',
    originalFile: null,
    targetInput: null,
    sourceKind: 'upload', // 'upload' | 'drop' | 'paste' | 'picker'
    width: 0,
    height: 0,
    originalDataUrl: '',
    previewDataUrl: '',
    showSanitizedPreview: false,
    effect: 'pixelate',
    intensity: 18,
    detections: [],
    draftBox: null,
  };

  function safeSendMessage(payload, timeoutMs = 45000) {
    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve({
            ok: false,
            error: `Timed out after ${Math.round(timeoutMs / 1000)}s waiting for local backend response.`,
          });
        }
      }, timeoutMs);

      try {
        if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.sendMessage) {
          clearTimeout(timer);
          settled = true;
          resolve({ ok: false, error: 'Chrome extension runtime unavailable.' });
          return;
        }
        chrome.runtime.sendMessage(payload, (resp) => {
          if (settled) return;
          clearTimeout(timer);
          settled = true;
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message });
            return;
          }
          resolve(resp || { ok: false, error: 'Empty response from background worker.' });
        });
      } catch (err) {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          resolve({ ok: false, error: err?.message || 'Extension messaging failed.' });
        }
      }
    });
  }

  function loadSettings() {
    try {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        chrome.storage.local.get(DEFAULT_SETTINGS, (stored) => {
          settings = {
            rules: { ...DEFAULT_SETTINGS.rules, ...(stored.rules || {}) },
            guardOnSend: stored.guardOnSend !== false,
            guardImages: stored.guardImages !== false,
            autoOpenOnPaste: stored.autoOpenOnPaste !== false,
            dockCollapsed: Boolean(stored.dockCollapsed),
            dockPosition: stored.dockPosition || null,
          };
          applyDockState();
          scanActiveComposer();
        });
      }
    } catch {
      // ignore
    }
  }

  try {
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local') return;
        if (changes.rules) settings.rules = { ...DEFAULT_SETTINGS.rules, ...(changes.rules.newValue || {}) };
        if (changes.guardOnSend) settings.guardOnSend = changes.guardOnSend.newValue !== false;
        if (changes.guardImages) settings.guardImages = changes.guardImages.newValue !== false;
        if (changes.autoOpenOnPaste) settings.autoOpenOnPaste = changes.autoOpenOnPaste.newValue !== false;
        scanActiveComposer();
        if (drawerState.open) rescanDrawerOriginal();
      });
    }
  } catch {
    // ignore
  }

  // --- ChatGPT DOM Helpers ---
  function findComposer() {
    return (
      document.querySelector('#prompt-textarea') ||
      document.querySelector('[data-testid="composer-text-input"]') ||
      document.querySelector('form div.ProseMirror[contenteditable="true"]') ||
      document.querySelector('form textarea')
    );
  }

  function findSendButton() {
    return (
      document.querySelector('button[data-testid="send-button"]') ||
      document.querySelector('button[aria-label="Send prompt"]') ||
      document.querySelector('form button[type="submit"]')
    );
  }

  function findChatGptFileInput() {
    const inputs = Array.from(document.querySelectorAll('input[type="file"]'));
    return (
      inputs.find(
        (i) => !i.disabled && (!i.accept || i.accept.includes('image') || i.accept.includes('*'))
      ) || inputs[0] || null
    );
  }

  function readComposerText(el) {
    if (!el) return '';
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      return el.value || '';
    }
    const paragraphs = el.querySelectorAll('p');
    if (paragraphs.length > 0) {
      return Array.from(paragraphs)
        .map((p) => (p.innerText || p.textContent || '').replace(/\u00a0/g, ' '))
        .join('\n')
        .replace(/\n+$/, '');
    }
    return (el.innerText || el.textContent || '').replace(/\u00a0/g, ' ');
  }

  function writeComposerText(el, newText) {
    if (!el) return false;
    el.focus();

    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      const proto =
        el.tagName === 'TEXTAREA'
          ? window.HTMLTextAreaElement.prototype
          : window.HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, newText);
      else el.value = newText;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }

    try {
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(el);
      selection.removeAllRanges();
      selection.addRange(range);
      const inserted = document.execCommand('insertText', false, newText);
      if (inserted && readComposerText(el).trim() === newText.trim()) {
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }));
        return true;
      }
    } catch {
      // fallback below
    }

    el.replaceChildren();
    for (const line of String(newText || '').split('\n')) {
      const p = document.createElement('p');
      if (!line) p.appendChild(document.createElement('br'));
      else p.textContent = line;
      el.appendChild(p);
    }
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }));
    return true;
  }

  function isImageFile(file) {
    if (!file) return false;
    return (
      (file.type && file.type.startsWith('image/')) ||
      /\.(png|jpe?g|webp|bmp)$/i.test(file.name || '')
    );
  }

  function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('Failed to read image file.'));
      reader.readAsDataURL(file);
    });
  }

  async function dataUrlToFile(dataUrl, filename) {
    const res = await fetch(dataUrl);
    const blob = await res.blob();
    return new File([blob], filename, { type: blob.type || 'image/png' });
  }

  function loadImageDimensions(dataUrl) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight, img });
      img.onerror = () => reject(new Error('Invalid image file.'));
      img.src = dataUrl;
    });
  }

  // Offline HTML5 Canvas fallback redaction if Python backend is not running
  async function renderCanvasFallbackRedaction(dataUrl, regions, effect, intensity) {
    const { width, height, img } = await loadImageDimensions(dataUrl);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, width, height);

    for (const r of regions) {
      const x = Math.max(0, Math.floor(r.bbox.x));
      const y = Math.max(0, Math.floor(r.bbox.y));
      const w = Math.min(width - x, Math.ceil(r.bbox.width));
      const h = Math.min(height - y, Math.ceil(r.bbox.height));
      if (w <= 0 || h <= 0) continue;

      if (effect === 'black') {
        ctx.fillStyle = '#000000';
        ctx.fillRect(x, y, w, h);
      } else if (effect === 'blur') {
        ctx.save();
        ctx.beginPath();
        ctx.rect(x, y, w, h);
        ctx.clip();
        ctx.filter = `blur(${Math.max(10, Math.round(intensity * 0.8))}px)`;
        ctx.drawImage(img, 0, 0, width, height);
        ctx.restore();
      } else {
        // Pixelate
        const block = Math.max(8, intensity);
        const sw = Math.max(1, Math.floor(w / block));
        const sh = Math.max(1, Math.floor(h / block));
        const tmp = document.createElement('canvas');
        tmp.width = sw;
        tmp.height = sh;
        const tctx = tmp.getContext('2d');
        tctx.drawImage(img, x, y, w, h, 0, 0, sw, sh);
        ctx.save();
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(tmp, 0, 0, sw, sh, x, y, w, h);
        ctx.restore();
      }
    }
    return canvas.toDataURL('image/png');
  }

  function injectFileIntoChatGpt(file, targetInput, sourceKind, requestId) {
    // If intercepted via MAIN-world page_hook.js (detached <input> or showOpenFilePicker),
    // hand the sanitized file back to page_hook.js to deliver to ChatGPT's exact handler.
    if (requestId) {
      window.postMessage(
        {
          source: 'piiguard-content',
          type: 'ATTACH_SANITIZED_IMAGE',
          requestId,
          file,
        },
        '*'
      );
      if (sourceKind === 'picker' || (targetInput && !document.contains(targetInput))) {
        return true;
      }
      // For attached DOM inputs, page_hook.js handles it if it originated from page_hook;
      // fall through only if requestId wasn't a page_hook ID.
      if (String(requestId).startsWith('pg-')) {
        return true;
      }
    }

    const dt = new DataTransfer();
    dt.items.add(file);

    const inputEl =
      targetInput && document.contains(targetInput) ? targetInput : findChatGptFileInput();

    if (inputEl) {
      inputEl.__piiguardBypass = true;
      inputEl.setAttribute('data-piiguard-bypass', '1');
      inputEl.files = dt.files;
      inputEl.dispatchEvent(new Event('change', { bubbles: true }));
      inputEl.dispatchEvent(new Event('input', { bubbles: true }));
      setTimeout(() => {
        inputEl.__piiguardBypass = false;
        inputEl.removeAttribute('data-piiguard-bypass');
      }, 500);
      return true;
    }

    const composer = activeComposer || findComposer();
    if (composer) {
      if (sourceKind === 'drop') {
        bypassImageDrop = true;
        composer.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
        setTimeout(() => {
          bypassImageDrop = false;
        }, 250);
      } else {
        bypassImagePaste = true;
        composer.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
        setTimeout(() => {
          bypassImagePaste = false;
        }, 250);
      }
      return true;
    }
    return false;
  }

  // --- Shadow DOM Host ---
  const uiHost = document.createElement('div');
  uiHost.id = 'piiguard-chatgpt-host';
  uiHost.style.cssText =
    'all:initial !important;position:fixed !important;inset:0 !important;width:100vw !important;height:100vh !important;pointer-events:none !important;z-index:2147483647 !important;display:block !important;visibility:visible !important;opacity:1 !important;';
  function ensureUiHostMounted() {
    // Mount directly on <html> (documentElement) so ChatGPT React body hydration never removes or clips the overlay
    const root = document.documentElement || document.body;
    if (root && uiHost.parentNode !== root) {
      root.appendChild(uiHost);
    }
  }
  ensureUiHostMounted();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', ensureUiHostMounted, { once: true });
  }

  const shadow = uiHost.attachShadow({ mode: 'open' });

  const styleEl = document.createElement('style');
  styleEl.textContent = `
    * { box-sizing: border-box; font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; }
    .pg-dock {
      position: fixed;
      right: 18px;
      bottom: 18px;
      pointer-events: auto;
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 5px 7px;
      border-radius: 999px;
      background: rgba(8, 12, 20, 0.95);
      border: 1px solid rgba(20, 184, 166, 0.55);
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.55);
      backdrop-filter: blur(12px);
      touch-action: none;
      user-select: none;
    }
    .pg-dock.alert {
      border-color: rgba(245, 158, 11, 0.85);
      box-shadow: 0 12px 32px rgba(245, 158, 11, 0.25);
    }
    .pg-drag-handle {
      cursor: grab;
      padding: 4px 5px;
      color: #64748b;
      font-size: 13px;
      line-height: 1;
      letter-spacing: -1px;
      display: inline-flex;
      align-items: center;
    }
    .pg-drag-handle:hover { color: #2dd4bf; }
    .pg-drag-handle:active { cursor: grabbing; }
    .pg-toggle-btn {
      width: 24px;
      height: 24px;
      border-radius: 999px;
      border: 1px solid #334155;
      background: #0f172a;
      color: #94a3b8;
      font-size: 13px;
      font-weight: 700;
      line-height: 1;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      flex-shrink: 0;
    }
    .pg-toggle-btn:hover { border-color: #2dd4bf; color: #f8fafc; }
    .pg-collapsed-btn {
      display: none;
      align-items: center;
      gap: 6px;
      padding: 4px 8px;
      border-radius: 999px;
      border: none;
      background: transparent;
      color: #2dd4bf;
      font-size: 11px;
      font-weight: 800;
      cursor: pointer;
    }
    .pg-dock.collapsed { padding: 4px 6px; gap: 2px; }
    .pg-dock.collapsed .pg-pill-btn,
    .pg-dock.collapsed .pg-img-btn,
    .pg-dock.collapsed .pg-toggle-btn { display: none; }
    .pg-dock.collapsed .pg-collapsed-btn { display: inline-flex; }
    .pg-dock.collapsed.alert .pg-collapsed-btn { color: #fbbf24; }
    .pg-pill-btn {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      padding: 6px 12px;
      border-radius: 999px;
      border: none;
      background: transparent;
      color: #e2e8f0;
      font-size: 12px;
      font-weight: 700;
      cursor: pointer;
    }
    .pg-pill-btn:hover { background: rgba(20, 184, 166, 0.14); }
    .pg-dock.alert .pg-pill-btn { color: #fde68a; }
    .pg-dot { width: 8px; height: 8px; border-radius: 50%; background: #2dd4bf; flex-shrink: 0; }
    .pg-dock.alert .pg-dot { background: #f59e0b; box-shadow: 0 0 8px #f59e0b; }
    .pg-img-btn {
      padding: 6px 11px;
      border-radius: 999px;
      border: 1px solid rgba(20, 184, 166, 0.4);
      background: rgba(20, 184, 166, 0.16);
      color: #5eead4;
      font-size: 11px;
      font-weight: 700;
      cursor: pointer;
    }
    .pg-img-btn:hover { background: #14b8a6; color: #042f2e; }

    .pg-sel-chip {
      position: fixed;
      pointer-events: auto;
      display: none;
      align-items: center;
      gap: 6px;
      padding: 6px 11px;
      border-radius: 8px;
      background: #0a0f19;
      border: 1px solid #14b8a6;
      color: #5eead4;
      font-size: 11px;
      font-weight: 700;
      cursor: pointer;
      box-shadow: 0 8px 20px rgba(0, 0, 0, 0.5);
    }
    .pg-sel-chip.alert { border-color: #f59e0b; color: #fcd34d; }

    .pg-backdrop {
      position: fixed;
      inset: 0;
      background: rgba(5, 7, 11, 0.72);
      backdrop-filter: blur(5px);
      pointer-events: auto;
      display: none;
      align-items: center;
      justify-content: center;
      padding: 16px;
    }
    .pg-backdrop.open { display: flex; }

    .pg-modal {
      width: 100%;
      max-width: 820px;
      max-height: 90vh;
      display: flex;
      flex-direction: column;
      background: #0A0D14;
      border: 1px solid rgba(20, 184, 166, 0.4);
      border-radius: 16px;
      color: #f1f5f9;
      box-shadow: 0 24px 64px rgba(0, 0, 0, 0.7);
      overflow: hidden;
    }
    .pg-modal.wide { max-width: 960px; }
    .pg-header {
      padding: 13px 18px;
      border-bottom: 1px solid #1e293b;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      background: #070A10;
    }
    .pg-brand { display: flex; align-items: center; gap: 10px; }
    .pg-logo {
      width: 30px; height: 30px; border-radius: 8px;
      background: linear-gradient(135deg, #14b8a6, #22d3ee);
      color: #042f2e; font-weight: 900; font-size: 15px;
      display: flex; align-items: center; justify-content: center;
    }
    .pg-title { font-size: 14px; font-weight: 700; margin: 0; }
    .pg-subtitle { font-size: 11px; color: #94a3b8; margin: 2px 0 0; }
    .pg-close {
      background: #1e293b; border: 1px solid #334155; color: #cbd5e1;
      border-radius: 8px; width: 28px; height: 28px; cursor: pointer; font-size: 14px;
    }
    .pg-close:hover { background: #334155; color: #fff; }

    .pg-body {
      padding: 16px 18px;
      overflow-y: auto;
      display: grid;
      grid-template-columns: 1fr 1.15fr;
      gap: 14px;
    }
    .pg-body.img-grid { grid-template-columns: 1.35fr 1fr; }
    @media (max-width: 740px) { .pg-body, .pg-body.img-grid { grid-template-columns: 1fr; } }

    .pg-panel {
      background: #0f172a;
      border: 1px solid #1e293b;
      border-radius: 12px;
      padding: 12px;
      display: flex;
      flex-direction: column;
      gap: 10px;
      min-height: 250px;
      max-height: 58vh;
    }
    .pg-panel-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 12px;
      font-weight: 700;
      color: #e2e8f0;
    }
    .pg-count {
      font-family: ui-monospace, monospace;
      font-size: 11px;
      padding: 2px 7px;
      border-radius: 999px;
      background: rgba(20, 184, 166, 0.15);
      color: #2dd4bf;
      border: 1px solid rgba(20, 184, 166, 0.35);
    }
    .pg-items {
      flex: 1;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .pg-item {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 10px;
      border-radius: 8px;
      background: #070b13;
      border: 1px solid #1e293b;
      font-size: 11px;
    }
    .pg-item-label { font-weight: 700; color: #f8fafc; }
    .pg-item-risk {
      font-size: 10px; font-family: ui-monospace, monospace;
      padding: 1px 5px; border-radius: 4px; margin-left: 6px;
      background: rgba(245, 158, 11, 0.15); color: #fbbf24;
    }
    .pg-item-risk.Critical { background: rgba(239, 68, 68, 0.18); color: #f87171; }
    .pg-item-match {
      font-family: ui-monospace, monospace;
      color: #94a3b8;
      margin-top: 4px;
      word-break: break-all;
    }
    .pg-item-arrow { color: #2dd4bf; font-family: ui-monospace, monospace; margin-top: 2px; font-size: 10px; }

    .pg-textarea {
      flex: 1;
      width: 100%;
      min-height: 200px;
      resize: vertical;
      background: #05070b;
      border: 1px solid #1e293b;
      border-radius: 8px;
      padding: 10px;
      color: #e2e8f0;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 12px;
      line-height: 1.5;
      outline: none;
    }
    .pg-textarea:focus { border-color: #14b8a6; }

    .pg-mini-btn {
      background: #1e293b; border: 1px solid #334155; color: #cbd5e1;
      font-size: 10px; padding: 3px 8px; border-radius: 6px; cursor: pointer;
    }
    .pg-mini-btn:hover { border-color: #2dd4bf; color: #fff; }
    .pg-mini-btn.active { background: #14b8a6; color: #042f2e; border-color: #14b8a6; font-weight: 700; }

    .pg-stage-wrap {
      flex: 1;
      display: flex;
      align-items: center;
      justify-content: center;
      background: #05070b;
      border: 1px solid #1e293b;
      border-radius: 8px;
      overflow: hidden;
      position: relative;
      min-height: 240px;
    }
    .pg-stage {
      position: relative;
      display: inline-block;
      line-height: 0;
      user-select: none;
      touch-action: none;
      cursor: crosshair;
    }
    .pg-stage img {
      max-width: 100%;
      max-height: 46vh;
      display: block;
      pointer-events: none;
    }
    .pg-box {
      position: absolute;
      border: 2px solid #10b981;
      background: rgba(16, 185, 129, 0.22);
      pointer-events: none;
    }
    .pg-box.off { border-style: dashed; border-color: #64748b; background: rgba(100,116,139,0.12); }
    .pg-box-tag {
      position: absolute;
      top: -16px; left: 0;
      background: #10b981; color: #022c22;
      font-family: ui-monospace, monospace;
      font-size: 9px; font-weight: 800;
      padding: 1px 4px; border-radius: 3px; white-space: nowrap;
      line-height: 1.2;
    }
    .pg-banner {
      padding: 7px 10px; border-radius: 8px; font-size: 11px; line-height: 1.4;
      background: rgba(245, 158, 11, 0.12); border: 1px solid rgba(245, 158, 11, 0.4); color: #fde68a;
    }
    .pg-banner.ok {
      background: rgba(20, 184, 166, 0.12); border-color: rgba(20, 184, 166, 0.4); color: #99f6e4;
    }

    .pg-footer {
      padding: 12px 18px;
      border-top: 1px solid #1e293b;
      background: #070A10;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
    }
    .pg-guard-toggle {
      display: flex; align-items: center; gap: 6px;
      font-size: 11px; color: #94a3b8; cursor: pointer;
    }
    .pg-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-left: auto; }
    .pg-btn {
      padding: 8px 14px; border-radius: 9px; font-size: 12px; font-weight: 700;
      cursor: pointer; border: 1px solid transparent; transition: background 0.15s ease;
    }
    .pg-btn:disabled { opacity: 0.45; pointer-events: none; }
    .pg-btn-secondary { background: #1e293b; border-color: #334155; color: #e2e8f0; }
    .pg-btn-secondary:hover { background: #334155; }
    .pg-btn-teal { background: #14b8a6; color: #042f2e; }
    .pg-btn-teal:hover { background: #2dd4bf; }
    .pg-btn-send { background: #10b981; color: #022c22; }
    .pg-btn-send:hover { background: #34d399; }
    .pg-btn-warn { background: rgba(245, 158, 11, 0.15); border-color: rgba(245, 158, 11, 0.5); color: #fcd34d; }
    .pg-empty { color: #94a3b8; font-size: 11px; padding: 8px 0; line-height: 1.5; }
  `;
  shadow.appendChild(styleEl);

  // Hidden local file picker for the dock's "Shield Image" button
  const hiddenImgInput = document.createElement('input');
  hiddenImgInput.type = 'file';
  hiddenImgInput.accept = '.png,.jpg,.jpeg,.webp,.bmp,image/png,image/jpeg,image/webp,image/bmp';
  hiddenImgInput.style.display = 'none';
  hiddenImgInput.__piiguardBypass = true;
  hiddenImgInput.__piiguardInternal = true;
  hiddenImgInput.setAttribute('data-piiguard-bypass', '1');
  hiddenImgInput.setAttribute('data-piiguard-internal', '1');
  shadow.appendChild(hiddenImgInput);

  // Floating Dock (always visible, collapsible & draggable anywhere on screen)
  const dock = document.createElement('div');
  dock.className = 'pg-dock';

  const dragHandle = document.createElement('span');
  dragHandle.className = 'pg-drag-handle';
  dragHandle.textContent = '⋮⋮';
  dragHandle.title = 'Drag to move PIIGuard anywhere';

  const pillBtn = document.createElement('button');
  pillBtn.type = 'button';
  pillBtn.className = 'pg-pill-btn';
  const pillDot = document.createElement('span');
  pillDot.className = 'pg-dot';
  const pillText = document.createElement('span');
  pillText.textContent = 'PIIGuard: Active';
  pillBtn.append(pillDot, pillText);

  const imgDockBtn = document.createElement('button');
  imgDockBtn.type = 'button';
  imgDockBtn.className = 'pg-img-btn';
  imgDockBtn.textContent = 'Shield Image';
  imgDockBtn.title = 'Select an image to scan & redact locally before attaching to ChatGPT';

  const collapseBtn = document.createElement('button');
  collapseBtn.type = 'button';
  collapseBtn.className = 'pg-toggle-btn';
  collapseBtn.textContent = '−';
  collapseBtn.title = 'Minimize PIIGuard bar';

  const collapsedBtn = document.createElement('button');
  collapsedBtn.type = 'button';
  collapsedBtn.className = 'pg-collapsed-btn';
  collapsedBtn.title = 'Expand PIIGuard bar (or drag handle to move)';
  const collapsedDot = document.createElement('span');
  collapsedDot.className = 'pg-dot';
  const collapsedLabel = document.createElement('span');
  collapsedLabel.textContent = 'PII';
  collapsedBtn.append(collapsedDot, collapsedLabel);

  dock.append(dragHandle, pillBtn, imgDockBtn, collapseBtn, collapsedBtn);
  shadow.appendChild(dock);

  function clampDockPosition(x, y) {
    const rect = dock.getBoundingClientRect();
    const w = rect.width || 64;
    const h = rect.height || 36;
    const margin = 8;
    const maxX = Math.max(margin, window.innerWidth - w - margin);
    const maxY = Math.max(margin, window.innerHeight - h - margin);
    return {
      x: Math.max(margin, Math.min(maxX, x)),
      y: Math.max(margin, Math.min(maxY, y)),
    };
  }

  function applyDockPosition(pos) {
    if (!pos || typeof pos.x !== 'number' || typeof pos.y !== 'number') {
      dock.style.left = '';
      dock.style.top = '';
      dock.style.right = '18px';
      dock.style.bottom = '18px';
      return;
    }
    const clamped = clampDockPosition(pos.x, pos.y);
    dock.style.right = 'auto';
    dock.style.bottom = 'auto';
    dock.style.left = `${clamped.x}px`;
    dock.style.top = `${clamped.y}px`;
  }

  function applyDockState() {
    dock.classList.toggle('collapsed', Boolean(settings.dockCollapsed));
    applyDockPosition(settings.dockPosition);
  }

  function saveDockPrefs() {
    try {
      chrome.storage?.local?.set({
        dockCollapsed: Boolean(settings.dockCollapsed),
        dockPosition: settings.dockPosition,
      });
    } catch {
      // ignore
    }
  }

  let dockDragState = null;
  let suppressNextExpand = false;

  function startDockDrag(e) {
    if (e.button !== 0) return;
    const rect = dock.getBoundingClientRect();
    dockDragState = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origLeft: rect.left,
      origTop: rect.top,
      moved: false,
    };
    dock.setPointerCapture(e.pointerId);
  }

  dragHandle.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    startDockDrag(e);
  });

  collapsedBtn.addEventListener('pointerdown', (e) => {
    startDockDrag(e);
  });

  dock.addEventListener('pointermove', (e) => {
    if (!dockDragState) return;
    const dx = e.clientX - dockDragState.startX;
    const dy = e.clientY - dockDragState.startY;
    if (Math.hypot(dx, dy) > 4) {
      dockDragState.moved = true;
    }
    if (dockDragState.moved) {
      const next = clampDockPosition(dockDragState.origLeft + dx, dockDragState.origTop + dy);
      settings.dockPosition = next;
      applyDockPosition(next);
    }
  });

  function endDockDrag() {
    if (!dockDragState) return;
    if (dockDragState.moved) {
      suppressNextExpand = true;
      setTimeout(() => {
        suppressNextExpand = false;
      }, 80);
      saveDockPrefs();
    }
    dockDragState = null;
  }

  dock.addEventListener('pointerup', endDockDrag);
  dock.addEventListener('pointercancel', endDockDrag);

  collapseBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    settings.dockCollapsed = true;
    applyDockState();
    saveDockPrefs();
  });

  collapsedBtn.addEventListener('click', () => {
    if (suppressNextExpand) return;
    settings.dockCollapsed = false;
    applyDockState();
    saveDockPrefs();
  });

  window.addEventListener('resize', () => {
    if (settings.dockPosition) {
      applyDockPosition(settings.dockPosition);
    }
  });

  // Selection Chip
  const selChip = document.createElement('button');
  selChip.type = 'button';
  selChip.className = 'pg-sel-chip';
  selChip.textContent = 'PIIGuard: Scan Selection';
  shadow.appendChild(selChip);

  // ============================================================================
  // 1. TEXT REVIEW & REDACT MODAL
  // ============================================================================
  const backdrop = document.createElement('div');
  backdrop.className = 'pg-backdrop';

  const modal = document.createElement('div');
  modal.className = 'pg-modal';

  const header = document.createElement('div');
  header.className = 'pg-header';
  const brand = document.createElement('div');
  brand.className = 'pg-brand';
  const logo = document.createElement('div');
  logo.className = 'pg-logo';
  logo.textContent = 'P';
  const titleWrap = document.createElement('div');
  const modalTitle = document.createElement('h3');
  modalTitle.className = 'pg-title';
  modalTitle.textContent = 'PIIGuard — Review & Redact Before Sending';
  const modalSubtitle = document.createElement('p');
  modalSubtitle.className = 'pg-subtitle';
  modalSubtitle.textContent = 'Local-only scan. Toggle items or edit the text before inserting into ChatGPT.';
  titleWrap.append(modalTitle, modalSubtitle);
  brand.append(logo, titleWrap);
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'pg-close';
  closeBtn.textContent = '✕';
  header.append(brand, closeBtn);

  const body = document.createElement('div');
  body.className = 'pg-body';

  const leftPanel = document.createElement('div');
  leftPanel.className = 'pg-panel';
  const leftHead = document.createElement('div');
  leftHead.className = 'pg-panel-head';
  const leftTitle = document.createElement('span');
  leftTitle.textContent = 'Detected Sensitive Info';
  const countBadge = document.createElement('span');
  countBadge.className = 'pg-count';
  countBadge.textContent = '0 items';
  leftHead.append(leftTitle, countBadge);

  const bulkRow = document.createElement('div');
  bulkRow.style.cssText = 'display:flex;gap:6px;';
  const selectAllBtn = document.createElement('button');
  selectAllBtn.type = 'button';
  selectAllBtn.className = 'pg-mini-btn';
  selectAllBtn.textContent = 'Redact All';
  const deselectAllBtn = document.createElement('button');
  deselectAllBtn.type = 'button';
  deselectAllBtn.className = 'pg-mini-btn';
  deselectAllBtn.textContent = 'Keep All';
  bulkRow.append(selectAllBtn, deselectAllBtn);

  const itemsContainer = document.createElement('div');
  itemsContainer.className = 'pg-items';
  leftPanel.append(leftHead, bulkRow, itemsContainer);

  const rightPanel = document.createElement('div');
  rightPanel.className = 'pg-panel';
  const rightHead = document.createElement('div');
  rightHead.className = 'pg-panel-head';
  const rightTitle = document.createElement('span');
  rightTitle.textContent = 'Editable Output for ChatGPT';
  const resetEditBtn = document.createElement('button');
  resetEditBtn.type = 'button';
  resetEditBtn.className = 'pg-mini-btn';
  resetEditBtn.textContent = 'Reset Auto-Redaction';
  rightHead.append(rightTitle, resetEditBtn);

  const editorTextarea = document.createElement('textarea');
  editorTextarea.className = 'pg-textarea';
  editorTextarea.placeholder = 'Redacted text preview (editable)...';
  rightPanel.append(rightHead, editorTextarea);
  body.append(leftPanel, rightPanel);

  const footer = document.createElement('div');
  footer.className = 'pg-footer';
  const guardLabel = document.createElement('label');
  guardLabel.className = 'pg-guard-toggle';
  const guardCheckbox = document.createElement('input');
  guardCheckbox.type = 'checkbox';
  guardCheckbox.checked = settings.guardOnSend;
  const guardSpan = document.createElement('span');
  guardSpan.textContent = 'Warn before sending PII';
  guardLabel.append(guardCheckbox, guardSpan);

  const actions = document.createElement('div');
  actions.className = 'pg-actions';
  const sendAnywayBtn = document.createElement('button');
  sendAnywayBtn.type = 'button';
  sendAnywayBtn.className = 'pg-btn pg-btn-warn';
  sendAnywayBtn.textContent = 'Send Original Anyway';
  const insertBtn = document.createElement('button');
  insertBtn.type = 'button';
  insertBtn.className = 'pg-btn pg-btn-teal';
  insertBtn.textContent = 'Insert into ChatGPT Box';
  const redactAndSendBtn = document.createElement('button');
  redactAndSendBtn.type = 'button';
  redactAndSendBtn.className = 'pg-btn pg-btn-send';
  redactAndSendBtn.textContent = 'Apply & Send';
  actions.append(sendAnywayBtn, insertBtn, redactAndSendBtn);
  footer.append(guardLabel, actions);

  modal.append(header, body, footer);
  backdrop.appendChild(modal);
  shadow.appendChild(backdrop);

  // ============================================================================
  // 2. IMAGE REVIEW & REDACT MODAL
  // ============================================================================
  const imgBackdrop = document.createElement('div');
  imgBackdrop.className = 'pg-backdrop';

  const imgModal = document.createElement('div');
  imgModal.className = 'pg-modal wide';

  const imgHeader = document.createElement('div');
  imgHeader.className = 'pg-header';
  const imgBrand = document.createElement('div');
  imgBrand.className = 'pg-brand';
  const imgLogo = document.createElement('div');
  imgLogo.className = 'pg-logo';
  imgLogo.textContent = 'P';
  const imgTitleWrap = document.createElement('div');
  const imgTitle = document.createElement('h3');
  imgTitle.className = 'pg-title';
  imgTitle.textContent = 'PIIGuard — Image Privacy Check Before ChatGPT Upload';
  const imgSub = document.createElement('p');
  imgSub.className = 'pg-subtitle';
  imgSub.textContent = 'Upload intercepted locally. Drag on image to add manual boxes, toggle detections, then attach redacted PNG.';
  imgTitleWrap.append(imgTitle, imgSub);
  imgBrand.append(imgLogo, imgTitleWrap);
  const imgCloseBtn = document.createElement('button');
  imgCloseBtn.type = 'button';
  imgCloseBtn.className = 'pg-close';
  imgCloseBtn.textContent = '✕';
  imgHeader.append(imgBrand, imgCloseBtn);

  const imgBody = document.createElement('div');
  imgBody.className = 'pg-body img-grid';

  // Left: Image canvas + effect bar
  const imgLeftPanel = document.createElement('div');
  imgLeftPanel.className = 'pg-panel';
  const imgLeftHead = document.createElement('div');
  imgLeftHead.className = 'pg-panel-head';
  const imgNameEl = document.createElement('span');
  imgNameEl.textContent = 'Image Preview';
  const effectGroup = document.createElement('div');
  effectGroup.style.cssText = 'display:flex;gap:4px;';
  const effectButtons = {};
  for (const eff of ['pixelate', 'black', 'blur']) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `pg-mini-btn${eff === 'pixelate' ? ' active' : ''}`;
    b.textContent = eff.toUpperCase();
    b.addEventListener('click', () => {
      imgState.effect = eff;
      imgState.showSanitizedPreview = false;
      Object.entries(effectButtons).forEach(([k, btn]) => {
        btn.className = `pg-mini-btn${k === eff ? ' active' : ''}`;
      });
      renderImageModal();
    });
    effectButtons[eff] = b;
    effectGroup.appendChild(b);
  }
  imgLeftHead.append(imgNameEl, effectGroup);

  const stageWrap = document.createElement('div');
  stageWrap.className = 'pg-stage-wrap';
  const stageEl = document.createElement('div');
  stageEl.className = 'pg-stage';
  const previewImgEl = document.createElement('img');
  const overlayLayer = document.createElement('div');
  overlayLayer.style.cssText = 'position:absolute;inset:0;pointer-events:none;';
  stageEl.append(previewImgEl, overlayLayer);
  stageWrap.appendChild(stageEl);

  const imgStatusBanner = document.createElement('div');
  imgStatusBanner.className = 'pg-banner ok';
  imgStatusBanner.textContent = 'Scanning image locally...';

  imgLeftPanel.append(imgLeftHead, stageWrap, imgStatusBanner);

  // Right: Detected items list
  const imgRightPanel = document.createElement('div');
  imgRightPanel.className = 'pg-panel';
  const imgRightHead = document.createElement('div');
  imgRightHead.className = 'pg-panel-head';
  const imgRightTitle = document.createElement('span');
  imgRightTitle.textContent = 'Detected & Manual Regions';
  const imgCountBadge = document.createElement('span');
  imgCountBadge.className = 'pg-count';
  imgCountBadge.textContent = '0/0';
  imgRightHead.append(imgRightTitle, imgCountBadge);

  const imgBulkRow = document.createElement('div');
  imgBulkRow.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;';
  const imgSelectAllBtn = document.createElement('button');
  imgSelectAllBtn.type = 'button';
  imgSelectAllBtn.className = 'pg-mini-btn';
  imgSelectAllBtn.textContent = 'Redact All';
  const imgDeselectAllBtn = document.createElement('button');
  imgDeselectAllBtn.type = 'button';
  imgDeselectAllBtn.className = 'pg-mini-btn';
  imgDeselectAllBtn.textContent = 'Keep All';
  const imgClearManualBtn = document.createElement('button');
  imgClearManualBtn.type = 'button';
  imgClearManualBtn.className = 'pg-mini-btn';
  imgClearManualBtn.textContent = 'Clear Manual Boxes';
  imgBulkRow.append(imgSelectAllBtn, imgDeselectAllBtn, imgClearManualBtn);

  const imgItemsContainer = document.createElement('div');
  imgItemsContainer.className = 'pg-items';
  imgRightPanel.append(imgRightHead, imgBulkRow, imgItemsContainer);

  imgBody.append(imgLeftPanel, imgRightPanel);

  const imgFooter = document.createElement('div');
  imgFooter.className = 'pg-footer';
  const imgActions = document.createElement('div');
  imgActions.className = 'pg-actions';

  const imgCancelBtn = document.createElement('button');
  imgCancelBtn.type = 'button';
  imgCancelBtn.className = 'pg-btn pg-btn-secondary';
  imgCancelBtn.textContent = 'Cancel Upload';

  const imgPreviewBtn = document.createElement('button');
  imgPreviewBtn.type = 'button';
  imgPreviewBtn.className = 'pg-btn pg-btn-secondary';
  imgPreviewBtn.textContent = 'Preview Redacted';

  const imgInsertBtn = document.createElement('button');
  imgInsertBtn.type = 'button';
  imgInsertBtn.className = 'pg-btn pg-btn-send';
  imgInsertBtn.textContent = 'Attach Redacted Image to ChatGPT';

  imgActions.append(imgCancelBtn, imgPreviewBtn, imgInsertBtn);
  imgFooter.append(imgActions);

  imgModal.append(imgHeader, imgBody, imgFooter);
  imgBackdrop.appendChild(imgModal);
  shadow.appendChild(imgBackdrop);

  // --- Text Drawer Functions ---
  function computeDrawerOutput() {
    return Detector.applyRedactions(drawerState.originalText, drawerState.items, drawerState.disabledIds);
  }

  function renderDrawerCounts() {
    const activeCount = drawerState.items.filter((i) => !drawerState.disabledIds.has(i.id)).length;
    countBadge.textContent = `${activeCount}/${drawerState.items.length} redacted`;
  }

  function renderDrawer() {
    guardCheckbox.checked = settings.guardOnSend;
    sendAnywayBtn.style.display = drawerState.interceptedSend ? 'inline-block' : 'none';
    modalTitle.textContent = drawerState.interceptedSend
      ? 'PIIGuard Intercepted Sensitive Data Before Sending'
      : drawerState.mode === 'selection'
        ? 'PIIGuard — Redact Selection & Insert into ChatGPT'
        : 'PIIGuard — Review & Redact ChatGPT Prompt';

    renderDrawerCounts();
    itemsContainer.replaceChildren();
    if (drawerState.items.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'pg-empty';
      empty.textContent =
        'No sensitive patterns detected in this text. You can edit the text on the right and insert or send it.';
      itemsContainer.appendChild(empty);
    } else {
      for (const item of drawerState.items) {
        const row = document.createElement('label');
        row.className = 'pg-item';
        row.style.cursor = 'pointer';

        const info = document.createElement('div');
        info.style.minWidth = '0';
        const topLine = document.createElement('div');
        const lbl = document.createElement('span');
        lbl.className = 'pg-item-label';
        lbl.textContent = item.label;
        const risk = document.createElement('span');
        risk.className = `pg-item-risk ${item.risk}`;
        risk.textContent = item.risk;
        topLine.append(lbl, risk);

        const matchEl = document.createElement('div');
        matchEl.className = 'pg-item-match';
        matchEl.textContent = item.match;

        const arrowEl = document.createElement('div');
        arrowEl.className = 'pg-item-arrow';
        arrowEl.textContent = `→ ${item.placeholder}`;

        info.append(topLine, matchEl, arrowEl);

        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = !drawerState.disabledIds.has(item.id);
        cb.style.cssText = 'width:16px;height:16px;accent-color:#14b8a6;cursor:pointer;flex-shrink:0;';
        cb.addEventListener('change', () => {
          if (cb.checked) drawerState.disabledIds.delete(item.id);
          else drawerState.disabledIds.add(item.id);
          drawerState.manuallyEdited = false;
          drawerState.editedText = computeDrawerOutput();
          editorTextarea.value = drawerState.editedText;
          renderDrawerCounts();
        });

        row.append(info, cb);
        itemsContainer.appendChild(row);
      }
    }

    if (!drawerState.manuallyEdited) {
      drawerState.editedText = computeDrawerOutput();
      editorTextarea.value = drawerState.editedText;
    }
  }

  function rescanDrawerOriginal() {
    const scan = Detector.scanText(drawerState.originalText, settings.rules);
    drawerState.items = scan.items;
    drawerState.disabledIds = new Set();
    drawerState.manuallyEdited = false;
    renderDrawer();
  }

  function openDrawer(text, mode = 'composer', interceptedSend = false) {
    const scan = Detector.scanText(text, settings.rules);
    drawerState.open = true;
    drawerState.mode = mode;
    drawerState.interceptedSend = interceptedSend;
    drawerState.originalText = text;
    drawerState.items = scan.items;
    drawerState.disabledIds = new Set();
    drawerState.manuallyEdited = false;
    drawerState.editedText = Detector.applyRedactions(text, scan.items, drawerState.disabledIds);
    renderDrawer();
    backdrop.classList.add('open');
  }

  function closeDrawer() {
    drawerState.open = false;
    drawerState.interceptedSend = false;
    backdrop.classList.remove('open');
  }

  closeBtn.addEventListener('click', closeDrawer);
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) closeDrawer();
  });
  editorTextarea.addEventListener('input', () => {
    drawerState.editedText = editorTextarea.value;
    drawerState.manuallyEdited = true;
  });
  resetEditBtn.addEventListener('click', () => {
    drawerState.manuallyEdited = false;
    drawerState.editedText = computeDrawerOutput();
    editorTextarea.value = drawerState.editedText;
  });
  selectAllBtn.addEventListener('click', () => {
    drawerState.disabledIds = new Set();
    drawerState.manuallyEdited = false;
    renderDrawer();
  });
  deselectAllBtn.addEventListener('click', () => {
    drawerState.disabledIds = new Set(drawerState.items.map((i) => i.id));
    drawerState.manuallyEdited = false;
    renderDrawer();
  });
  guardCheckbox.addEventListener('change', () => {
    settings.guardOnSend = guardCheckbox.checked;
    try {
      chrome.storage?.local?.set({ guardOnSend: settings.guardOnSend });
    } catch {
      // ignore
    }
  });
  insertBtn.addEventListener('click', () => {
    const composer = activeComposer || findComposer();
    if (composer) {
      writeComposerText(composer, editorTextarea.value);
      scanActiveComposer();
    }
    closeDrawer();
  });
  redactAndSendBtn.addEventListener('click', () => {
    const composer = activeComposer || findComposer();
    if (composer) {
      writeComposerText(composer, editorTextarea.value);
      scanActiveComposer();
    }
    closeDrawer();
    bypassNextSend = true;
    setTimeout(() => {
      const btn = findSendButton();
      if (btn && !btn.disabled) btn.click();
      else if (composer) {
        composer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
      }
      setTimeout(() => {
        bypassNextSend = false;
      }, 300);
    }, 50);
  });
  sendAnywayBtn.addEventListener('click', () => {
    const composer = activeComposer || findComposer();
    closeDrawer();
    bypassNextSend = true;
    setTimeout(() => {
      const btn = findSendButton();
      if (btn && !btn.disabled) btn.click();
      else if (composer) {
        composer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
      }
      setTimeout(() => {
        bypassNextSend = false;
      }, 300);
    }, 30);
  });

  // ============================================================================
  // 3. IMAGE MODAL FUNCTIONS
  // ============================================================================
  function renderImageOverlays() {
    overlayLayer.replaceChildren();
    if (imgState.showSanitizedPreview || !imgState.width || !imgState.height) return;

    const toPctBox = (bbox) => ({
      left: `${(bbox.x / imgState.width) * 100}%`,
      top: `${(bbox.y / imgState.height) * 100}%`,
      width: `${(bbox.width / imgState.width) * 100}%`,
      height: `${(bbox.height / imgState.height) * 100}%`,
    });

    for (const det of imgState.detections) {
      const boxEl = document.createElement('div');
      boxEl.className = `pg-box${det.selected ? '' : ' off'}`;
      Object.assign(boxEl.style, toPctBox(det.bbox));

      const tag = document.createElement('div');
      tag.className = 'pg-box-tag';
      tag.textContent = `${det.label}${typeof det.confidence === 'number' ? ` ${(det.confidence * 100).toFixed(0)}%` : ''}`;
      boxEl.appendChild(tag);
      overlayLayer.appendChild(boxEl);
    }

    if (imgState.draftBox && imgState.draftBox.width > 2 && imgState.draftBox.height > 2) {
      const draftEl = document.createElement('div');
      draftEl.className = 'pg-box';
      draftEl.style.borderStyle = 'dashed';
      Object.assign(draftEl.style, toPctBox(imgState.draftBox));
      overlayLayer.appendChild(draftEl);
    }
  }

  function renderImageModal() {
    imgNameEl.textContent = `${imgState.filename} (${imgState.width}×${imgState.height}px)`;
    previewImgEl.src =
      imgState.showSanitizedPreview && imgState.previewDataUrl
        ? imgState.previewDataUrl
        : imgState.originalDataUrl;

    const canSanitize =
      !imgState.loading &&
      !imgState.redacting &&
      imgState.backendOnline &&
      !!imgState.imageId &&
      (!imgState.ocrScanning || imgState.detections.length > 0);
    imgPreviewBtn.textContent = imgState.showSanitizedPreview ? 'Show Overlays' : 'Preview Redacted';
    imgPreviewBtn.disabled = !canSanitize;
    imgInsertBtn.disabled = !canSanitize;

    if (imgState.loading) {
      imgStatusBanner.className = 'pg-banner ok';
      imgStatusBanner.textContent = 'Uploading to local backend (127.0.0.1:8000) & running Face + QR detection...';
    } else if (imgState.error) {
      imgStatusBanner.className = 'pg-banner';
      imgStatusBanner.textContent = imgState.error;
    } else if (imgState.showSanitizedPreview) {
      imgStatusBanner.className = 'pg-banner ok';
      imgStatusBanner.textContent = `Sanitized ${imgState.effect} PNG exported locally. Click "Attach Redacted Image to ChatGPT" when ready.`;
    } else if (imgState.ocrScanning) {
      imgStatusBanner.className = 'pg-banner ok';
      imgStatusBanner.textContent =
        'Face & QR check complete. Scanning text (PaddleOCR) for emails, phones, cards, IDs...';
    } else {
      imgStatusBanner.className = 'pg-banner ok';
      imgStatusBanner.textContent =
        'Local Python CV/OCR scan complete. Toggle regions or drag on image to draw manual boxes.';
    }

    const activeCount = imgState.detections.filter((d) => d.selected).length;
    imgCountBadge.textContent = `${activeCount}/${imgState.detections.length} active`;

    imgItemsContainer.replaceChildren();
    if (imgState.detections.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'pg-empty';
      empty.textContent = imgState.loading
        ? 'Scanning image...'
        : 'No automatic detections found. Drag on the image to draw manual redaction boxes if needed.';
      imgItemsContainer.appendChild(empty);
    } else {
      for (const det of imgState.detections) {
        const row = document.createElement('div');
        row.className = 'pg-item';

        const info = document.createElement('div');
        info.style.minWidth = '0';
        const lbl = document.createElement('div');
        lbl.className = 'pg-item-label';
        lbl.textContent =
          det.label +
          (typeof det.confidence === 'number' ? ` (${(det.confidence * 100).toFixed(0)}%)` : '');
        info.appendChild(lbl);

        if (det.category !== 'qr_code' && det.extracted_text) {
          const txt = document.createElement('div');
          txt.className = 'pg-item-match';
          txt.textContent = det.extracted_text;
          info.appendChild(txt);
        }

        const ctrl = document.createElement('div');
        ctrl.style.cssText = 'display:flex;align-items:center;gap:6px;flex-shrink:0;';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = !!det.selected;
        cb.style.cssText = 'width:16px;height:16px;accent-color:#14b8a6;cursor:pointer;';
        cb.addEventListener('change', () => {
          det.selected = cb.checked;
          imgState.showSanitizedPreview = false;
          renderImageModal();
        });
        ctrl.appendChild(cb);

        if (det.source === 'manual') {
          const delBtn = document.createElement('button');
          delBtn.type = 'button';
          delBtn.className = 'pg-mini-btn';
          delBtn.textContent = '✕';
          delBtn.addEventListener('click', () => {
            imgState.detections = imgState.detections.filter((d) => d.id !== det.id);
            imgState.showSanitizedPreview = false;
            renderImageModal();
          });
          ctrl.appendChild(delBtn);
        }

        row.append(info, ctrl);
        imgItemsContainer.appendChild(row);
      }
    }

    renderImageOverlays();
  }

  // Draw manual redaction boxes on the image inside the modal
  let boxDragStart = null;
  function clientToOriginalImgCoords(clientX, clientY) {
    const rect = stageEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return { x: 0, y: 0 };
    const x = Math.max(0, Math.min(imgState.width, ((clientX - rect.left) / rect.width) * imgState.width));
    const y = Math.max(0, Math.min(imgState.height, ((clientY - rect.top) / rect.height) * imgState.height));
    return { x, y };
  }

  stageEl.addEventListener('pointerdown', (e) => {
    if (imgState.showSanitizedPreview || !imgState.width) return;
    stageEl.setPointerCapture(e.pointerId);
    boxDragStart = clientToOriginalImgCoords(e.clientX, e.clientY);
    imgState.draftBox = { x: boxDragStart.x, y: boxDragStart.y, width: 0, height: 0 };
  });

  stageEl.addEventListener('pointermove', (e) => {
    if (!boxDragStart) return;
    const cur = clientToOriginalImgCoords(e.clientX, e.clientY);
    imgState.draftBox = {
      x: Math.min(boxDragStart.x, cur.x),
      y: Math.min(boxDragStart.y, cur.y),
      width: Math.abs(cur.x - boxDragStart.x),
      height: Math.abs(cur.y - boxDragStart.y),
    };
    renderImageOverlays();
  });

  stageEl.addEventListener('pointerup', () => {
    if (!boxDragStart) return;
    const box = imgState.draftBox;
    boxDragStart = null;
    imgState.draftBox = null;
    if (box && box.width >= 8 && box.height >= 8) {
      imgState.detections.push({
        id: `manual-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
        category: 'manual_box',
        label: 'Manual Redaction Box',
        bbox: box,
        confidence: 1.0,
        extracted_text: null,
        source: 'manual',
        selected: true,
      });
      renderImageModal();
    } else {
      renderImageOverlays();
    }
  });

  async function buildFinalRedactedDataUrl() {
    if (!imgState.backendOnline || !imgState.imageId) {
      throw new Error('Sanitization blocked: local PIIGuard backend (127.0.0.1:8000) is offline.');
    }

    const selectedRegions = imgState.detections
      .filter((d) => d.selected)
      .map((d) => ({ id: d.id, category: d.category, bbox: d.bbox }));

    const resp = await safeSendMessage({
      type: 'PIIGUARD_IMAGE_REDACT',
      imageId: imgState.imageId,
      regions: selectedRegions,
      effect: imgState.effect,
      intensity: imgState.intensity,
    });
    if (!resp.ok || !resp.previewDataUrl) {
      throw new Error(resp.error || 'Sanitization failed on local backend. Original image blocked.');
    }
    return resp.previewDataUrl;
  }

  function closeImageModal(cancelled = true) {
    const idToDelete = imgState.imageId;
    const reqId = imgState.requestId;
    imgState.open = false;
    imgState.imageId = null;
    imgState.requestId = null;
    imgBackdrop.classList.remove('open');
    if (cancelled && reqId) {
      window.postMessage({ source: 'piiguard-content', type: 'CANCEL_IMAGE', requestId: reqId }, '*');
    }
    if (idToDelete) {
      safeSendMessage({ type: 'PIIGUARD_IMAGE_DELETE', imageId: idToDelete });
    }
  }

  async function openImageInterceptionModal(file, targetInput, sourceKind, requestId = null) {
    ensureUiHostMounted();
    imgState.open = true;
    imgState.loading = true;
    imgState.ocrScanning = false;
    imgState.redacting = false;
    imgState.backendOnline = false;
    imgState.error = null;
    imgState.imageId = null;
    imgState.requestId = requestId;
    imgState.filename = (file && file.name) || 'image.png';
    imgState.originalFile = file;
    imgState.targetInput = targetInput || null;
    imgState.sourceKind = sourceKind || 'upload';
    imgState.detections = [];
    imgState.width = 0;
    imgState.height = 0;
    imgState.originalDataUrl = '';
    imgState.previewDataUrl = '';
    imgState.showSanitizedPreview = false;

    imgBackdrop.classList.add('open');
    renderImageModal();

    let rawDataUrl = '';
    let dims = { width: 0, height: 0 };
    try {
      rawDataUrl = await fileToDataUrl(file);
      dims = await loadImageDimensions(rawDataUrl);
      if (!imgState.open) return;
      imgState.originalDataUrl = rawDataUrl;
      imgState.width = dims.width;
      imgState.height = dims.height;
      renderImageModal();
    } catch (err) {
      if (!imgState.open) return;
      imgState.loading = false;
      imgState.error = `Blocked unredacted upload: Could not decode image preview (${err?.message || 'unsupported image'}).`;
      renderImageModal();
      return;
    }

    // Stage 1: Fast Face + QR detection (<1s, never waits for PaddleOCR init)
    const fastResp = await safeSendMessage({
      type: 'PIIGUARD_IMAGE_UPLOAD_AND_DETECT',
      filename: imgState.filename,
      dataUrl: rawDataUrl,
      clientWidth: dims.width,
      clientHeight: dims.height,
      options: {
        faces: true,
        qr_codes: true,
        emails: false,
        phones: false,
        aadhaar: false,
        credit_cards: false,
        api_keys: false,
        include_raw_ocr: false,
      },
    });

    if (!imgState.open) return; // User closed while scanning
    imgState.loading = false;

    if (!fastResp.ok || !fastResp.imageId) {
      imgState.backendOnline = false;
      imgState.error =
        `Blocked unredacted upload: ${fastResp.error || 'Local PIIGuard backend (127.0.0.1:8000) unreachable'}. ` +
        'Start FastAPI (uvicorn) on http://127.0.0.1:8000 and retry. Original image will not be sent.';
      renderImageModal();
      return;
    }

    imgState.backendOnline = true;
    imgState.imageId = fastResp.imageId;
    imgState.width = fastResp.width;
    imgState.height = fastResp.height;
    imgState.originalDataUrl = fastResp.originalDataUrl || rawDataUrl;
    imgState.detections = (fastResp.detections || []).map((d) => ({ ...d, selected: true }));

    const needsOcr =
      settings.rules.emails !== false ||
      settings.rules.phones !== false ||
      settings.rules.aadhaar !== false ||
      settings.rules.creditCards !== false ||
      settings.rules.apiKeys !== false;

    if (!needsOcr) {
      renderImageModal();
      return;
    }

    // Stage 2: Run PaddleOCR + PII detection without blocking Stage 1 face/QR overlays
    imgState.ocrScanning = true;
    renderImageModal();

    const activeImageId = fastResp.imageId;
    const ocrResp = await safeSendMessage(
      {
        type: 'PIIGUARD_IMAGE_DETECT_ONLY',
        imageId: activeImageId,
        options: {
          faces: false,
          qr_codes: false,
          emails: settings.rules.emails !== false,
          phones: settings.rules.phones !== false,
          aadhaar: settings.rules.aadhaar !== false,
          credit_cards: settings.rules.creditCards !== false,
          api_keys: settings.rules.apiKeys !== false,
          include_raw_ocr: false,
        },
      },
      60000
    );

    if (!imgState.open || imgState.imageId !== activeImageId) return;
    imgState.ocrScanning = false;
    if (ocrResp.ok && Array.isArray(ocrResp.detections)) {
      // Preserve existing Face/QR toggle states and any manual boxes drawn while OCR ran
      const existingById = new Map(imgState.detections.map((d) => [d.id, d]));
      const ocrItems = ocrResp.detections
        .filter((d) => d.source === 'ocr_pii' && !existingById.has(d.id))
        .map((d) => ({ ...d, selected: true }));
      imgState.detections = [...imgState.detections, ...ocrItems];
    } else if (!ocrResp.ok) {
      imgState.error = `OCR text scan warning: ${ocrResp.error || 'OCR failed.'}`;
    }
    renderImageModal();
  }

  imgCloseBtn.addEventListener('click', () => closeImageModal(true));
  imgCancelBtn.addEventListener('click', () => closeImageModal(true));
  imgBackdrop.addEventListener('click', (e) => {
    if (e.target === imgBackdrop) closeImageModal(true);
  });

  imgSelectAllBtn.addEventListener('click', () => {
    imgState.detections.forEach((d) => { d.selected = true; });
    imgState.showSanitizedPreview = false;
    renderImageModal();
  });
  imgDeselectAllBtn.addEventListener('click', () => {
    imgState.detections.forEach((d) => { d.selected = false; });
    imgState.showSanitizedPreview = false;
    renderImageModal();
  });
  imgClearManualBtn.addEventListener('click', () => {
    imgState.detections = imgState.detections.filter((d) => d.source !== 'manual');
    imgState.showSanitizedPreview = false;
    renderImageModal();
  });

  imgPreviewBtn.addEventListener('click', async () => {
    if (imgState.showSanitizedPreview) {
      imgState.showSanitizedPreview = false;
      renderImageModal();
      return;
    }
    imgState.redacting = true;
    imgState.error = null;
    renderImageModal();
    try {
      imgState.previewDataUrl = await buildFinalRedactedDataUrl();
      imgState.showSanitizedPreview = true;
    } catch (err) {
      imgState.error = err?.message || 'Sanitization preview failed.';
    } finally {
      imgState.redacting = false;
      renderImageModal();
    }
  });

  imgInsertBtn.addEventListener('click', async () => {
    imgState.redacting = true;
    imgState.error = null;
    renderImageModal();
    try {
      const redactedUrl = await buildFinalRedactedDataUrl();
      const stem = (imgState.filename || 'image').replace(/\.[^.]+$/, '') || 'image';
      const redactedFile = await dataUrlToFile(redactedUrl, `piiguard-redacted-${stem}.png`);
      const targetInput = imgState.targetInput;
      const sourceKind = imgState.sourceKind;
      const reqId = imgState.requestId;
      closeImageModal(false);
      injectFileIntoChatGpt(redactedFile, targetInput, sourceKind, reqId);
    } catch (err) {
      // Fail-closed: keep modal open, never attach original image
      imgState.error = err?.message || 'Sanitization failed. Original image blocked.';
      imgState.redacting = false;
      renderImageModal();
    }
  });

  // ============================================================================
  // 4. DOCK, SELECTION & CAPTURE-PHASE INTERCEPTORS
  // ============================================================================
  pillBtn.addEventListener('click', () => {
    const composer = activeComposer || findComposer();
    const text = readComposerText(composer);
    openDrawer(text, 'composer', false);
  });

  imgDockBtn.addEventListener('click', () => {
    hiddenImgInput.value = '';
    hiddenImgInput.click();
  });

  hiddenImgInput.addEventListener('change', async () => {
    const f = hiddenImgInput.files?.[0];
    if (f && isImageFile(f)) {
      const copy = new File([await f.arrayBuffer()], f.name, { type: f.type });
      hiddenImgInput.value = '';
      openImageInterceptionModal(copy, findChatGptFileInput(), 'upload');
    }
  });

  // Receive intercepted detached <input type="file"> or showOpenFilePicker images from MAIN-world page_hook.js
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.source !== 'piiguard-page-hook') return;
    if (e.data.type === 'INTERCEPTED_IMAGE') {
      let incomingFile = e.data.file;
      if (e.data.fileBuffer) {
        try {
          incomingFile = new File(
            [e.data.fileBuffer],
            e.data.fileName || incomingFile?.name || 'image.png',
            { type: e.data.fileType || incomingFile?.type || 'image/png' }
          );
        } catch {
          // fallback to e.data.file
        }
      }
      if (!incomingFile) return;

      if (settings.guardImages === false) {
        window.postMessage(
          {
            source: 'piiguard-content',
            type: 'ATTACH_SANITIZED_IMAGE',
            requestId: e.data.requestId,
            file: incomingFile,
          },
          '*'
        );
        return;
      }
      openImageInterceptionModal(incomingFile, null, e.data.sourceKind || 'upload', e.data.requestId);
    }
  });

  // Intercept ChatGPT <input type="file"> uploads only if page_hook.js did not handle them
  window.addEventListener(
    'change',
    async (e) => {
      if (settings.guardImages === false) return;
      const target = e.target;
      if (!(target instanceof HTMLInputElement) || target.type !== 'file') return;
      if (
        target.__piiguardBypass ||
        target.__piiguardInternal ||
        target.getAttribute('data-piiguard-bypass') === '1' ||
        target.getAttribute('data-piiguard-internal') === '1'
      ) {
        return;
      }
      // Yield to MAIN-world page_hook.js if it hooked this <input> element so we never double-open or lose requestId
      const handledTs = Number(target.getAttribute('data-piiguard-handled-ts') || 0);
      if (
        e.defaultPrevented ||
        target.getAttribute('data-piiguard-hooked') === '1' ||
        (handledTs && Date.now() - handledTs < 1500)
      ) {
        return;
      }
      const files = Array.from(target.files || []);
      const firstImage = files.find(isImageFile);
      if (!firstImage) return;

      e.preventDefault();
      e.stopImmediatePropagation();

      const copiedFile = new File([await firstImage.arrayBuffer()], firstImage.name, {
        type: firstImage.type || 'image/png',
      });
      target.value = '';
      openImageInterceptionModal(copiedFile, target, 'upload');
    },
    true
  );

  // Intercept drag-and-drop images onto ChatGPT
  window.addEventListener(
    'drop',
    async (e) => {
      if (settings.guardImages === false || bypassImageDrop) return;
      const files = Array.from(e.dataTransfer?.files || []);
      const firstImage = files.find(isImageFile);
      if (!firstImage) return;

      e.preventDefault();
      e.stopImmediatePropagation();

      const copiedFile = new File([await firstImage.arrayBuffer()], firstImage.name, {
        type: firstImage.type || 'image/png',
      });
      openImageInterceptionModal(copiedFile, findChatGptFileInput(), 'drop');
    },
    true
  );

  // Intercept pasted images (Ctrl+V screenshot/image) into ChatGPT
  window.addEventListener(
    'paste',
    async (e) => {
      if (settings.guardImages === false || bypassImagePaste) return;
      const dtFiles = Array.from(e.clipboardData?.files || []);
      let imgFile = dtFiles.find(isImageFile);
      if (!imgFile && e.clipboardData?.items) {
        for (const item of Array.from(e.clipboardData.items)) {
          if (item.kind === 'file' && item.type.startsWith('image/')) {
            imgFile = item.getAsFile();
            if (imgFile) break;
          }
        }
      }
      if (!imgFile) return;

      e.preventDefault();
      e.stopImmediatePropagation();

      const copiedFile = new File([await imgFile.arrayBuffer()], imgFile.name || 'pasted-image.png', {
        type: imgFile.type || 'image/png',
      });
      openImageInterceptionModal(copiedFile, findChatGptFileInput(), 'paste');
    },
    true
  );

  // Selection chip logic
  let pendingSelectionText = '';
  function updateSelectionChip() {
    if (drawerState.open || imgState.open) {
      selChip.style.display = 'none';
      return;
    }
    const sel = window.getSelection();
    const text = sel ? sel.toString().trim() : '';
    if (!text || text.length < 4 || !sel.rangeCount) {
      selChip.style.display = 'none';
      pendingSelectionText = '';
      return;
    }
    if (uiHost.contains(sel.anchorNode)) return;

    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) {
      selChip.style.display = 'none';
      return;
    }

    pendingSelectionText = text;
    const res = Detector.scanText(text, settings.rules);
    if (res.total > 0) {
      selChip.className = 'pg-sel-chip alert';
      selChip.textContent = `PIIGuard: Redact ${res.total} Sensitive Item(s)`;
    } else {
      selChip.className = 'pg-sel-chip';
      selChip.textContent = 'PIIGuard: Scan Selection';
    }

    selChip.style.top = `${Math.max(10, rect.top - 36)}px`;
    selChip.style.left = `${Math.min(window.innerWidth - 240, Math.max(10, rect.left))}px`;
    selChip.style.display = 'inline-flex';
  }

  selChip.addEventListener('mousedown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (pendingSelectionText) {
      const text = pendingSelectionText;
      selChip.style.display = 'none';
      openDrawer(text, 'selection', false);
    }
  });

  document.addEventListener('mouseup', () => setTimeout(updateSelectionChip, 30));
  document.addEventListener('keyup', () => setTimeout(updateSelectionChip, 30));

  // Composer scanning + Enter/Send guard
  let scanTimer = null;
  function scanActiveComposer() {
    const composer = activeComposer || findComposer();
    if (!composer) return;
    const text = readComposerText(composer);
    lastScannedText = text;
    lastScanResult = Detector.scanText(text, settings.rules);

    if (lastScanResult.total > 0) {
      dock.classList.add('alert');
      pillText.textContent = `PIIGuard: ${lastScanResult.total} Sensitive Item(s)`;
    } else {
      dock.classList.remove('alert');
      pillText.textContent = text.trim() ? 'PIIGuard: Clean' : 'PIIGuard: Active';
    }
  }

  function attachToComposer(composer) {
    if (!composer || composer === activeComposer) return;
    activeComposer = composer;

    const scheduleScan = () => {
      clearTimeout(scanTimer);
      scanTimer = setTimeout(scanActiveComposer, 120);
    };

    composer.addEventListener('input', scheduleScan);
    composer.addEventListener('keyup', scheduleScan);
    composer.addEventListener('paste', (e) => {
      // Ignore image pastes here (handled by window image paste interceptor)
      if (Array.from(e.clipboardData?.files || []).some(isImageFile)) return;
      setTimeout(() => {
        scanActiveComposer();
        if (settings.autoOpenOnPaste && lastScanResult.total > 0 && !drawerState.open && !imgState.open) {
          openDrawer(lastScannedText, 'composer', false);
        }
      }, 60);
    });

    scanActiveComposer();
  }

  document.addEventListener(
    'keydown',
    (e) => {
      if (!settings.guardOnSend || bypassNextSend || drawerState.open || imgState.open) return;
      if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
      const composer = activeComposer || findComposer();
      if (!composer) return;
      if (e.target !== composer && !composer.contains(e.target)) return;

      const text = readComposerText(composer);
      const res = Detector.scanText(text, settings.rules);
      if (res.total > 0) {
        e.preventDefault();
        e.stopImmediatePropagation();
        openDrawer(text, 'composer', true);
      }
    },
    true
  );

  document.addEventListener(
    'click',
    (e) => {
      if (!settings.guardOnSend || bypassNextSend || drawerState.open || imgState.open) return;
      const sendBtn = findSendButton();
      if (!sendBtn) return;
      if (e.target === sendBtn || sendBtn.contains(e.target)) {
        const composer = activeComposer || findComposer();
        const text = readComposerText(composer);
        const res = Detector.scanText(text, settings.rules);
        if (res.total > 0) {
          e.preventDefault();
          e.stopImmediatePropagation();
          openDrawer(text, 'composer', true);
        }
      }
    },
    true
  );

  try {
    chrome.runtime?.onMessage?.addListener((msg) => {
      if (msg?.type === 'PIIGUARD_SCAN_SELECTION') {
        const text = msg.text || window.getSelection()?.toString() || readComposerText(activeComposer || findComposer());
        openDrawer(text, msg.text ? 'selection' : 'composer', false);
      } else if (msg?.type === 'PIIGUARD_OPEN_IMAGE_PICKER') {
        hiddenImgInput.value = '';
        hiddenImgInput.click();
      }
    });
  } catch {
    // ignore
  }

  // Keep uiHost mounted and composer hooked across ChatGPT SPA navigation
  const observerTarget = document.documentElement || document;
  const observer = new MutationObserver(() => {
    ensureUiHostMounted();
    const found = findComposer();
    if (found && found !== activeComposer) {
      attachToComposer(found);
    }
  });
  observer.observe(observerTarget, { childList: true, subtree: true });

  console.info('[PIIGuard] ChatGPT privacy shield active.');

  // Probe local FastAPI backend health on startup so dock reflects real connection state
  safeSendMessage({ type: 'PIIGUARD_CHECK_BACKEND' }).then((resp) => {
    pillBtn.title = resp?.ok
      ? `Connected to local PIIGuard backend (127.0.0.1:8000): ${resp.health?.face_model || 'ready'}`
      : 'Local PIIGuard Python backend (127.0.0.1:8000) offline — image uploads blocked until started';
  });

  loadSettings();
  attachToComposer(findComposer());
})();
