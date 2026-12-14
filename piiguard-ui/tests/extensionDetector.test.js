import fs from 'node:fs';
import path from 'node:path';
import { describe, test, expect } from 'vitest';
import detector from '../../extension/detector.js';

describe('PIIGuard Chrome Extension Detector & Manifest', () => {
  test('manifest.json is valid MV3 and references existing files', () => {
    const extDir = path.resolve(process.cwd(), '../extension');
    const manifest = JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8'));

    expect(manifest.manifest_version).toBe(3);
    expect(manifest.content_scripts[0].matches).toContain('https://chatgpt.com/*');
    expect(manifest.content_scripts[0].matches).toContain('https://chat.openai.com/*');

    for (const iconPath of Object.values(manifest.icons)) {
      expect(fs.existsSync(path.join(extDir, iconPath))).toBe(true);
    }
    for (const scriptEntry of manifest.content_scripts) {
      for (const jsFile of scriptEntry.js) {
        expect(fs.existsSync(path.join(extDir, jsFile))).toBe(true);
      }
    }
    expect(manifest.content_scripts.some((s) => s.world === 'MAIN' && s.js.includes('page_hook.js'))).toBe(true);
    expect(manifest.host_permissions).toContain('http://127.0.0.1:8000/*');
    expect(fs.existsSync(path.join(extDir, manifest.background.service_worker))).toBe(true);
    expect(fs.existsSync(path.join(extDir, manifest.action.default_popup))).toBe(true);
  });

  test('detects multiple PII & secret categories and redacts selectively by ID', () => {
    const sample =
      'Send invoice to alice@example.org or +91 9876543210. ' +
      'Card: 4111 1111 1111 1111, Aadhaar: 4589 1234 8901, ' +
      'Key: sk_' + 'live_51AbCdEfGhIjKlMnOpQrStUv';

    const result = detector.scanText(sample);
    const categories = result.items.map((i) => i.category);
    expect(categories).toContain('email');
    expect(categories).toContain('phone');
    expect(categories).toContain('credit_card');
    expect(categories).toContain('aadhaar');
    expect(categories).toContain('api_key');

    // Keep email unredacted via disabledIds, redact all others
    const emailItem = result.items.find((i) => i.category === 'email');
    const redacted = detector.applyRedactions(sample, result.items, new Set([emailItem.id]));

    expect(redacted).toContain('alice@example.org');
    expect(redacted).not.toContain('9876543210');
    expect(redacted).not.toContain('4111 1111 1111 1111');
    expect(redacted).not.toContain('4589 1234 8901');
    expect(redacted).not.toContain('sk_' + 'live_51AbCdEfGhIjKlMnOpQrStUv');
    expect(redacted).toContain('[REDACTED_PHONE]');
    expect(redacted).toContain('[REDACTED_CARD]');
    expect(redacted).toContain('[REDACTED_NATIONAL_ID]');
    expect(redacted).toContain('[REDACTED_STRIPE_KEY]');
  });

  test('ignores ID-labeled numbers and invalid Luhn card numbers', () => {
    const text = 'Customer ID: 9876543210, Order ID: 4111111111111111, Invalid card: 1234 5678 9012 3456';
    const result = detector.scanText(text);
    expect(result.total).toBe(0);
  });
});
