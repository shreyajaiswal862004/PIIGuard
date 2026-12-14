/**
 * PIIGuard MAIN-world page hook (runs at document_start on chatgpt.com).
 *
 * Intercepts file uploads even when ChatGPT creates detached <input type="file">
 * elements via document.createElement('input') or calls window.showOpenFilePicker().
 * Never allows an unredacted image through to ChatGPT's React handlers.
 */
(function () {
  if (window.__piiguardPageHookInstalled) return;
  window.__piiguardPageHookInstalled = true;

  const pendingInputs = new Map();
  const pendingPickers = new Map();
  let seq = 0;

  function isImageFile(file) {
    if (!file) return false;
    return (
      (file.type && file.type.startsWith('image/')) ||
      /\.(png|jpe?g|webp|bmp)$/i.test(file.name || '')
    );
  }

  function hookFileInputElement(inputEl) {
    if (!inputEl || inputEl.__piiguardHooked) return;
    inputEl.__piiguardHooked = true;
    try {
      if (typeof inputEl.setAttribute === 'function') {
        inputEl.setAttribute('data-piiguard-hooked', '1');
      }
    } catch {
      // ignore
    }

    inputEl.addEventListener(
      'change',
      async (e) => {
        if (
          inputEl.type !== 'file' ||
          inputEl.__piiguardBypass ||
          inputEl.__piiguardInternal ||
          inputEl.getAttribute('data-piiguard-bypass') === '1' ||
          inputEl.getAttribute('data-piiguard-internal') === '1'
        ) {
          return;
        }
        const files = Array.from(inputEl.files || []);
        const imgFile = files.find(isImageFile);
        if (!imgFile) return;

        // Block ChatGPT's own onchange / React listeners immediately
        e.preventDefault();
        e.stopImmediatePropagation();
        try {
          if (typeof inputEl.setAttribute === 'function') {
            inputEl.setAttribute('data-piiguard-handled-ts', String(Date.now()));
          }
        } catch {
          // ignore
        }

        let buf = null;
        let copiedFile = imgFile;
        try {
          buf = await imgFile.arrayBuffer();
          copiedFile = new File([buf], imgFile.name || 'image.png', {
            type: imgFile.type || 'image/png',
          });
        } catch {
          // Keep original reference if buffer clone fails, still blocked from ChatGPT
        }

        try {
          inputEl.value = '';
        } catch {
          // ignore
        }

        const requestId = `pg-input-${++seq}-${Date.now()}`;
        pendingInputs.set(requestId, inputEl);
        window.postMessage(
          {
            source: 'piiguard-page-hook',
            type: 'INTERCEPTED_IMAGE',
            requestId,
            file: copiedFile,
            fileBuffer: buf,
            fileName: copiedFile.name || 'image.png',
            fileType: copiedFile.type || 'image/png',
            sourceKind: 'upload',
          },
          '*'
        );
      },
      true
    );
  }

  // Catch any attached <input type="file"> that already existed before hookFileInputElement
  window.addEventListener(
    'change',
    (e) => {
      const target = e.target;
      if (target instanceof HTMLInputElement && target.type === 'file') {
        if (
          target.__piiguardBypass ||
          target.__piiguardInternal ||
          target.getAttribute('data-piiguard-bypass') === '1' ||
          target.getAttribute('data-piiguard-internal') === '1'
        ) {
          return;
        }
        // Only handle here if hookFileInputElement wasn't already attached on this element
        if (!target.__piiguardHooked) {
          hookFileInputElement(target);
          // Manually trigger the interception flow for this first change
          const files = Array.from(target.files || []);
          const imgFile = files.find(isImageFile);
          if (!imgFile) return;
          e.preventDefault();
          e.stopImmediatePropagation();
          imgFile
            .arrayBuffer()
            .then((buf) => new File([buf], imgFile.name || 'image.png', { type: imgFile.type || 'image/png' }))
            .catch(() => imgFile)
            .then((copiedFile) => {
              try {
                target.value = '';
              } catch {
                // ignore
              }
              const requestId = `pg-input-${++seq}-${Date.now()}`;
              pendingInputs.set(requestId, target);
              window.postMessage(
                {
                  source: 'piiguard-page-hook',
                  type: 'INTERCEPTED_IMAGE',
                  requestId,
                  file: copiedFile,
                  sourceKind: 'upload',
                },
                '*'
              );
            });
        }
      }
    },
    true
  );

  // Hook document.createElement / createElementNS so capture listener attaches BEFORE page scripts
  const origCreateElement = Document.prototype.createElement;
  Document.prototype.createElement = function (tagName, options) {
    const el = origCreateElement.call(this, tagName, options);
    if (typeof tagName === 'string' && tagName.toLowerCase() === 'input') {
      hookFileInputElement(el);
    }
    return el;
  };

  if (typeof Document.prototype.createElementNS === 'function') {
    const origCreateElementNS = Document.prototype.createElementNS;
    Document.prototype.createElementNS = function (ns, qualifiedName, options) {
      const el = origCreateElementNS.call(this, ns, qualifiedName, options);
      if (typeof qualifiedName === 'string' && qualifiedName.toLowerCase() === 'input') {
        hookFileInputElement(el);
      }
      return el;
    };
  }

  if (typeof Node !== 'undefined' && typeof Node.prototype?.cloneNode === 'function') {
    const origCloneNode = Node.prototype.cloneNode;
    Node.prototype.cloneNode = function (deep) {
      const cloned = origCloneNode.call(this, deep);
      if (cloned && cloned.tagName && String(cloned.tagName).toLowerCase() === 'input') {
        hookFileInputElement(cloned);
      }
      return cloned;
    };
  }

  // Hook HTMLInputElement.prototype.click & showPicker for pre-existing or detached <input type="file">
  const origClick = HTMLInputElement.prototype.click;
  HTMLInputElement.prototype.click = function (...args) {
    if (
      this.type === 'file' &&
      !this.__piiguardInternal &&
      this.getAttribute('data-piiguard-internal') !== '1'
    ) {
      hookFileInputElement(this);
    }
    return origClick.apply(this, args);
  };

  if (typeof HTMLInputElement.prototype.showPicker === 'function') {
    const origShowPicker = HTMLInputElement.prototype.showPicker;
    HTMLInputElement.prototype.showPicker = function (...args) {
      if (
        this.type === 'file' &&
        !this.__piiguardInternal &&
        this.getAttribute('data-piiguard-internal') !== '1'
      ) {
        hookFileInputElement(this);
      }
      return origShowPicker.apply(this, args);
    };
  }

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    const hookExistingInputs = () => {
      try {
        document.querySelectorAll('input[type="file"]').forEach(hookFileInputElement);
      } catch {
        // ignore
      }
    };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', hookExistingInputs, { once: true });
    } else {
      hookExistingInputs();
    }
  }

  // Also hook window.showOpenFilePicker if ChatGPT uses the File System Access API
  if (typeof window.showOpenFilePicker === 'function') {
    const origPicker = window.showOpenFilePicker.bind(window);
    window.showOpenFilePicker = async function (options) {
      const handles = await origPicker(options);
      const outHandles = [];
      for (const handle of handles) {
        const rawFile = await handle.getFile();
        if (!isImageFile(rawFile)) {
          outHandles.push(handle);
          continue;
        }
        const buf = await rawFile.arrayBuffer();
        const copiedFile = new File([buf], rawFile.name || 'image.png', {
          type: rawFile.type || 'image/png',
        });
        const requestId = `pg-picker-${++seq}-${Date.now()}`;

        const sanitizedFile = await new Promise((resolve, reject) => {
          pendingPickers.set(requestId, { resolve, reject });
          window.postMessage(
            {
              source: 'piiguard-page-hook',
              type: 'INTERCEPTED_IMAGE',
              requestId,
              file: copiedFile,
              sourceKind: 'picker',
            },
            '*'
          );
        });

        outHandles.push({
          kind: 'file',
          name: sanitizedFile.name,
          getFile: async () => sanitizedFile,
          isSameEntry: async () => false,
          queryPermission: async () => 'granted',
          requestPermission: async () => 'granted',
        });
      }
      return outHandles;
    };
  }

  // Receive sanitized file or cancellation back from ISOLATED content.js
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.source !== 'piiguard-content') return;
    const { type, requestId, file } = e.data;

    if (type === 'ATTACH_SANITIZED_IMAGE') {
      if (pendingPickers.has(requestId)) {
        const { resolve } = pendingPickers.get(requestId);
        pendingPickers.delete(requestId);
        resolve(file);
        return;
      }

      const inputEl = pendingInputs.get(requestId);
      pendingInputs.delete(requestId);
      if (inputEl && file) {
        const dt = new DataTransfer();
        dt.items.add(file);
        inputEl.__piiguardBypass = true;
        inputEl.setAttribute('data-piiguard-bypass', '1');
        inputEl.files = dt.files;
        inputEl.dispatchEvent(new Event('change', { bubbles: true }));
        inputEl.dispatchEvent(new Event('input', { bubbles: true }));
        setTimeout(() => {
          inputEl.__piiguardBypass = false;
          inputEl.removeAttribute('data-piiguard-bypass');
        }, 500);
      }
    } else if (type === 'CANCEL_IMAGE') {
      if (pendingPickers.has(requestId)) {
        const { reject } = pendingPickers.get(requestId);
        pendingPickers.delete(requestId);
        reject(new DOMException('PIIGuard blocked unredacted image upload.', 'AbortError'));
      }
      pendingInputs.delete(requestId);
    }
  });
})();
