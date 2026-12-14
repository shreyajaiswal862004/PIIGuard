/**
 * PIIGuard Extension Popup Script.
 */
(function () {
  const Detector = window.PIIGuardDetector;
  const DEFAULT_SETTINGS = {
    rules: { ...Detector.DEFAULT_RULES },
    guardOnSend: true,
    guardImages: true,
    autoOpenOnPaste: true,
  };

  const guardOnSendEl = document.getElementById('guardOnSend');
  const guardImagesEl = document.getElementById('guardImages');
  const autoOpenOnPasteEl = document.getElementById('autoOpenOnPaste');
  const ruleCheckboxes = document.querySelectorAll('input[data-rule]');
  const sandboxInput = document.getElementById('sandboxInput');
  const redactBtn = document.getElementById('redactBtn');
  const copyBtn = document.getElementById('copyBtn');
  const scanChatGptBtn = document.getElementById('scanChatGptBtn');
  const shieldImageBtn = document.getElementById('shieldImageBtn');
  const openImageUiBtn = document.getElementById('openImageUiBtn');
  const backendBadge = document.getElementById('backendBadge');
  const statusEl = document.getElementById('status');

  let currentSettings = { ...DEFAULT_SETTINGS, rules: { ...DEFAULT_SETTINGS.rules } };

  function syncUiFromSettings() {
    guardOnSendEl.checked = currentSettings.guardOnSend !== false;
    guardImagesEl.checked = currentSettings.guardImages !== false;
    autoOpenOnPasteEl.checked = currentSettings.autoOpenOnPaste !== false;
    ruleCheckboxes.forEach((cb) => {
      const key = cb.getAttribute('data-rule');
      cb.checked = currentSettings.rules[key] !== false;
    });
  }

  function saveSettings() {
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      chrome.storage.local.set(currentSettings);
    }
  }

  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
    chrome.storage.local.get(DEFAULT_SETTINGS, (stored) => {
      currentSettings = {
        rules: { ...DEFAULT_SETTINGS.rules, ...(stored.rules || {}) },
        guardOnSend: stored.guardOnSend !== false,
        guardImages: stored.guardImages !== false,
        autoOpenOnPaste: stored.autoOpenOnPaste !== false,
      };
      syncUiFromSettings();
    });
  } else {
    syncUiFromSettings();
  }

  // Check local FastAPI CV/OCR backend health via background.js
  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
    chrome.runtime.sendMessage({ type: 'PIIGUARD_CHECK_BACKEND' }, (resp) => {
      if (resp?.ok) {
        backendBadge.className = 'badge';
        backendBadge.textContent = 'CV/OCR ONLINE';
      } else {
        backendBadge.className = 'badge offline';
        backendBadge.textContent = 'CV OFFLINE (MANUAL)';
      }
    });
  }

  guardOnSendEl.addEventListener('change', () => {
    currentSettings.guardOnSend = guardOnSendEl.checked;
    saveSettings();
  });

  guardImagesEl.addEventListener('change', () => {
    currentSettings.guardImages = guardImagesEl.checked;
    saveSettings();
  });

  autoOpenOnPasteEl.addEventListener('change', () => {
    currentSettings.autoOpenOnPaste = autoOpenOnPasteEl.checked;
    saveSettings();
  });

  ruleCheckboxes.forEach((cb) => {
    cb.addEventListener('change', () => {
      const key = cb.getAttribute('data-rule');
      currentSettings.rules[key] = cb.checked;
      saveSettings();
    });
  });

  redactBtn.addEventListener('click', () => {
    const raw = sandboxInput.value;
    if (!raw.trim()) {
      statusEl.textContent = 'Enter or paste text above to scan and redact.';
      return;
    }
    const scan = Detector.scanText(raw, currentSettings.rules);
    if (scan.total === 0) {
      statusEl.textContent = 'No sensitive patterns detected.';
      return;
    }
    sandboxInput.value = Detector.applyRedactions(raw, scan.items, new Set());
    statusEl.textContent = `Redacted ${scan.total} sensitive item(s) locally. You can edit and copy the result.`;
  });

  copyBtn.addEventListener('click', async () => {
    if (!sandboxInput.value) return;
    await navigator.clipboard.writeText(sandboxInput.value);
    statusEl.textContent = 'Copied text to clipboard.';
  });

  function sendToActiveChatGptTab(message) {
    if (typeof chrome === 'undefined' || !chrome.tabs) return;
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs?.[0];
      if (!tab?.id || !/^https:\/\/(chatgpt\.com|chat\.openai\.com)\//.test(tab.url || '')) {
        statusEl.textContent = 'Open a ChatGPT tab (chatgpt.com) first.';
        return;
      }
      chrome.tabs.sendMessage(tab.id, message, () => {
        if (chrome.runtime.lastError) {
          statusEl.textContent = 'Reload the ChatGPT tab once so PIIGuard attaches to the page.';
        } else {
          window.close();
        }
      });
    });
  }

  scanChatGptBtn.addEventListener('click', () => {
    sendToActiveChatGptTab({ type: 'PIIGUARD_SCAN_SELECTION', text: '' });
  });

  shieldImageBtn.addEventListener('click', () => {
    sendToActiveChatGptTab({ type: 'PIIGUARD_OPEN_IMAGE_PICKER' });
  });

  openImageUiBtn.addEventListener('click', () => {
    const url = 'http://127.0.0.1:5173';
    if (typeof chrome !== 'undefined' && chrome.tabs) {
      chrome.tabs.create({ url });
    } else {
      window.open(url, '_blank');
    }
  });
})();
