import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, test, expect } from 'vitest';

function createBackgroundHarness(mockFetch) {
  const extDir = path.resolve(process.cwd(), '../extension');
  const code = fs.readFileSync(path.join(extDir, 'background.js'), 'utf8');

  let messageListener = null;
  const chromeMock = {
    runtime: {
      onInstalled: { addListener: () => {} },
      onMessage: {
        addListener: (fn) => {
          messageListener = fn;
        },
      },
    },
    contextMenus: {
      removeAll: (cb) => cb && cb(),
      create: () => {},
      onClicked: { addListener: () => {} },
    },
    tabs: { sendMessage: () => {} },
  };

  // Deliberately omit FileReader to match Chrome MV3 ServiceWorkerGlobalScope
  const sandbox = {
    chrome: chromeMock,
    fetch: mockFetch,
    FormData,
    Blob,
    Uint8Array,
    Promise,
    atob: globalThis.atob,
    btoa: globalThis.btoa,
    encodeURIComponent,
    JSON,
    Error,
    String,
  };

  vm.runInNewContext(code, sandbox, { filename: 'background.js' });

  return function dispatch(msg) {
    return new Promise((resolve) => {
      messageListener(msg, {}, resolve);
    });
  };
}

describe('PIIGuard Extension Background Relay & Fail-Closed Pipeline', () => {
  test('executes upload -> detect -> redact -> export -> delete without FileReader', async () => {
    const calledUrls = [];
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
    const sanitizedBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 9, 9, 9, 9]);

    const mockFetch = async (url, init = {}) => {
      calledUrls.push(`${init.method || 'GET'} ${url}`);
      if (url.endsWith('/api/health')) {
        return new Response(JSON.stringify({ status: 'ok', local_only: true }), { status: 200 });
      }
      if (url.endsWith('/api/images/upload')) {
        return new Response(
          JSON.stringify({
            image_id: '0123456789abcdef0123456789abcdef',
            filename: 'secret.png',
            width: 400,
            height: 300,
            format: 'PNG',
            size_bytes: 12,
          }),
          { status: 201 }
        );
      }
      if (url.endsWith('/detect')) {
        return new Response(
          JSON.stringify({
            image_id: '0123456789abcdef0123456789abcdef',
            width: 400,
            height: 300,
            detections: [
              {
                id: 'face-1',
                category: 'face',
                label: 'Face #1',
                bbox: { x: 10, y: 10, width: 50, height: 50 },
                confidence: 0.95,
                source: 'face_detector',
                selected: true,
              },
            ],
            counts_by_category: { face: 1 },
            engines_used: { face: 'opencv_yunet_onnx' },
          }),
          { status: 200 }
        );
      }
      if (url.endsWith('/original')) {
        return new Response(pngBytes, { status: 200, headers: { 'Content-Type': 'image/png' } });
      }
      if (url.endsWith('/redact')) {
        return new Response(
          JSON.stringify({
            image_id: '0123456789abcdef0123456789abcdef',
            effect: 'pixelate',
            redacted_regions_count: 1,
            width: 400,
            height: 300,
            export_url: '/api/images/0123456789abcdef0123456789abcdef/export',
            security_note: 'Applied pixelate redaction.',
          }),
          { status: 200 }
        );
      }
      if (url.endsWith('/export')) {
        return new Response(sanitizedBytes, { status: 200, headers: { 'Content-Type': 'image/png' } });
      }
      if (init.method === 'DELETE') {
        return new Response(JSON.stringify({ image_id: '0123456789abcdef0123456789abcdef', deleted: true }), {
          status: 200,
        });
      }
      return new Response('Not Found', { status: 404 });
    };

    const dispatch = createBackgroundHarness(mockFetch);

    const health = await dispatch({ type: 'PIIGUARD_CHECK_BACKEND' });
    expect(health.ok).toBe(true);

    const dataUrl = `data:image/png;base64,${btoa(String.fromCharCode(...pngBytes))}`;
    const detected = await dispatch({
      type: 'PIIGUARD_IMAGE_UPLOAD_AND_DETECT',
      filename: 'secret.png',
      dataUrl,
      options: { faces: true },
    });
    expect(detected.ok).toBe(true);
    expect(detected.detections).toHaveLength(1);
    expect(detected.originalDataUrl).toMatch(/^data:image\/png;base64,/);

    const redacted = await dispatch({
      type: 'PIIGUARD_IMAGE_REDACT',
      imageId: detected.imageId,
      regions: [{ id: 'face-1', category: 'face', bbox: { x: 10, y: 10, width: 50, height: 50 } }],
      effect: 'pixelate',
      intensity: 18,
    });
    expect(redacted.ok).toBe(true);
    expect(redacted.previewDataUrl).toBe(
      `data:image/png;base64,${btoa(String.fromCharCode(...sanitizedBytes))}`
    );

    const deleted = await dispatch({ type: 'PIIGUARD_IMAGE_DELETE', imageId: detected.imageId });
    expect(deleted.ok).toBe(true);

    const ocrOnly = await dispatch({
      type: 'PIIGUARD_IMAGE_DETECT_ONLY',
      imageId: detected.imageId,
      options: { faces: false, qr_codes: false, emails: true },
    });
    expect(ocrOnly.ok).toBe(true);
    expect(ocrOnly.detections).toHaveLength(1);

    expect(calledUrls).toEqual([
      'GET http://127.0.0.1:8000/api/health',
      'POST http://127.0.0.1:8000/api/images/upload',
      'POST http://127.0.0.1:8000/api/images/0123456789abcdef0123456789abcdef/detect',
      'GET http://127.0.0.1:8000/api/images/0123456789abcdef0123456789abcdef/original',
      'POST http://127.0.0.1:8000/api/images/0123456789abcdef0123456789abcdef/redact',
      'GET http://127.0.0.1:8000/api/images/0123456789abcdef0123456789abcdef/export',
      'DELETE http://127.0.0.1:8000/api/images/0123456789abcdef0123456789abcdef',
      'POST http://127.0.0.1:8000/api/images/0123456789abcdef0123456789abcdef/detect',
    ]);
  });

  test('fails closed if /export fails during redaction', async () => {
    const mockFetch = async (url) => {
      if (url.endsWith('/redact')) {
        return new Response(
          JSON.stringify({
            image_id: '0123456789abcdef0123456789abcdef',
            effect: 'black',
            redacted_regions_count: 1,
            width: 100,
            height: 100,
            export_url: '/api/images/0123456789abcdef0123456789abcdef/export',
            security_note: 'ok',
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ detail: 'Export error' }), { status: 500 });
    };

    const dispatch = createBackgroundHarness(mockFetch);
    const res = await dispatch({
      type: 'PIIGUARD_IMAGE_REDACT',
      imageId: '0123456789abcdef0123456789abcdef',
      regions: [{ bbox: { x: 0, y: 0, width: 20, height: 20 } }],
      effect: 'black',
    });
    expect(res.ok).toBe(false);
    expect(res.previewDataUrl).toBeUndefined();
  });

  test('content.js enforces fail-closed behavior and has no Upload Original bypass', () => {
    const extDir = path.resolve(process.cwd(), '../extension');
    const contentJs = fs.readFileSync(path.join(extDir, 'content.js'), 'utf8');
    expect(contentJs).not.toContain('Upload Original Anyway');
    expect(contentJs).not.toContain('imgUploadRawBtn');
    expect(contentJs).toContain('PIIGUARD_IMAGE_UPLOAD_AND_DETECT');
    expect(contentJs).toContain('PIIGUARD_IMAGE_REDACT');
    expect(contentJs).toContain('ATTACH_SANITIZED_IMAGE');
  });

  test('page_hook.js intercepts detached <input type="file"> before ChatGPT listener and attaches only sanitized file', async () => {
    const extDir = path.resolve(process.cwd(), '../extension');
    const code = fs.readFileSync(path.join(extDir, 'page_hook.js'), 'utf8');

    const windowListeners = new Map();
    const postedMessages = [];

    class FakeEventTarget {
      constructor() {
        this._listeners = [];
      }
      addEventListener(type, fn, capture = false) {
        this._listeners.push({ type, fn, capture: Boolean(capture) });
      }
      dispatchEvent(evt) {
        evt.target = this;
        let stopped = false;
        evt.preventDefault = () => {
          evt.defaultPrevented = true;
        };
        evt.stopImmediatePropagation = () => {
          stopped = true;
        };
        const ordered = [
          ...this._listeners.filter((l) => l.type === evt.type && l.capture),
          ...this._listeners.filter((l) => l.type === evt.type && !l.capture),
        ];
        for (const l of ordered) {
          if (stopped) break;
          l.fn(evt);
        }
      }
    }

    class FakeInput extends FakeEventTarget {
      constructor() {
        super();
        this.type = '';
        this.files = [];
        this.value = '';
        this._attrs = {};
      }
      getAttribute(k) {
        return this._attrs[k] ?? null;
      }
      setAttribute(k, v) {
        this._attrs[k] = String(v);
      }
      removeAttribute(k) {
        delete this._attrs[k];
      }
      click() {}
    }

    class FakeDataTransfer {
      constructor() {
        this.items = { _arr: [], add: (f) => this.items._arr.push(f) };
      }
      get files() {
        return this.items._arr;
      }
    }

    const fakeDocProto = {
      createElement(tag) {
        return tag === 'input' ? new FakeInput() : new FakeEventTarget();
      },
    };

    const sandbox = {
      Document: { prototype: fakeDocProto },
      HTMLInputElement: { prototype: FakeInput.prototype },
      DataTransfer: FakeDataTransfer,
      Event: class {
        constructor(type, opts = {}) {
          this.type = type;
          this.bubbles = Boolean(opts.bubbles);
        }
      },
      File: class {
        constructor(parts, name, opts = {}) {
          this._parts = parts;
          this.name = name;
          this.type = opts.type || '';
        }
        async arrayBuffer() {
          return new Uint8Array([1, 2, 3, 4]).buffer;
        }
      },
      DOMException: globalThis.DOMException,
      Date,
      Map,
      Array,
      Promise,
      setTimeout,
      window: null,
    };

    sandbox.window = {
      addEventListener: (type, fn) => {
        if (!windowListeners.has(type)) windowListeners.set(type, []);
        windowListeners.get(type).push(fn);
      },
      postMessage: (data) => postedMessages.push(data),
    };

    vm.runInNewContext(code, sandbox, { filename: 'page_hook.js' });

    // Simulate ChatGPT creating a detached <input type="file"> and attaching its own upload listener
    const detachedInput = fakeDocProto.createElement('input');
    detachedInput.type = 'file';
    const chatGptReceivedFiles = [];
    detachedInput.addEventListener('change', () => {
      chatGptReceivedFiles.push(...detachedInput.files);
    });
    detachedInput.click();

    // User picks original sensitive image
    const originalFile = new sandbox.File(['raw'], 'passport.png', { type: 'image/png' });
    detachedInput.files = [originalFile];
    detachedInput.dispatchEvent(new sandbox.Event('change', { bubbles: true }));

    // Allow microtask arrayBuffer() to settle
    await new Promise((r) => setTimeout(r, 20));

    // ChatGPT must NOT have received the original file
    expect(chatGptReceivedFiles).toHaveLength(0);
    expect(postedMessages).toHaveLength(1);
    expect(postedMessages[0].type).toBe('INTERCEPTED_IMAGE');
    expect(postedMessages[0].file.name).toBe('passport.png');

    // Now simulate content.js completing sanitization and posting sanitized PNG back
    const sanitizedFile = new sandbox.File(['clean'], 'piiguard-redacted-passport.png', { type: 'image/png' });
    for (const fn of windowListeners.get('message') || []) {
      fn({
        source: sandbox.window,
        data: {
          source: 'piiguard-content',
          type: 'ATTACH_SANITIZED_IMAGE',
          requestId: postedMessages[0].requestId,
          file: sanitizedFile,
        },
      });
    }

    // ChatGPT now receives ONLY the sanitized PNG
    expect(chatGptReceivedFiles).toHaveLength(1);
    expect(chatGptReceivedFiles[0].name).toBe('piiguard-redacted-passport.png');
  });
});
