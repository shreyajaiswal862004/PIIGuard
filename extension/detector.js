/**
 * PIIGuard Local PII & Secret Detector (runs 100% in-browser with zero network calls).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.PIIGuardDetector = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const DEFAULT_RULES = {
    apiKeys: true,
    creditCards: true,
    emails: true,
    phones: true,
    aadhaar: true,
  };

  function isValidCardNumber(cardNumber) {
    const digits = String(cardNumber || '').replace(/\D/g, '');
    if (digits.length < 13 || digits.length > 19) return false;
    if (/^(\d)\1+$/.test(digits)) return false;

    let sum = 0;
    let doubleDigit = false;
    for (let i = digits.length - 1; i >= 0; i--) {
      let digit = Number(digits[i]);
      if (doubleDigit) {
        digit *= 2;
        if (digit > 9) digit -= 9;
      }
      sum += digit;
      doubleDigit = !doubleDigit;
    }
    return sum % 10 === 0;
  }

  function detectEmailMatches(text) {
    const emailPattern = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
    const results = [];
    for (const match of text.matchAll(emailPattern)) {
      const email = match[0];
      const [local, domain] = email.split('@');
      if (!local || local.startsWith('.') || local.endsWith('.') || local.includes('..')) {
        continue;
      }
      const domainParts = domain.split('.');
      if (
        domainParts.length < 2 ||
        domainParts.some((part) => !/^(?:[A-Z0-9](?:[A-Z0-9-]*[A-Z0-9])?)$/i.test(part))
      ) {
        continue;
      }
      const lineEnd = text.indexOf('\n', match.index);
      const after = text.slice(match.index + email.length, lineEnd === -1 ? text.length : lineEnd);
      if (/^[A-Z0-9._%+-]/i.test(after)) {
        continue;
      }
      results.push({
        match: email,
        start: match.index,
        end: match.index + email.length,
      });
    }
    return results;
  }

  function detectPhoneMatches(text) {
    const patterns = [
      /(?<!\d)(?:\+91[\s-]?|91[\s-]?|0)?[6-9]\d{9}(?!\d)/g,
      /(?<!\d)\+[1-9]\d{0,2}[\s-]?\(?\d{2,4}\)?[\s-]?\d{3,4}[\s-]?\d{3,4}(?!\d)/g,
    ];
    const idContextRe =
      /\b(?:customer\s*id|employee\s*id|order\s*id|transaction\s*id|reference\s*number|product\s*code)\s*[:#-]?\s*$/i;
    const results = [];

    for (const pat of patterns) {
      for (const match of text.matchAll(pat)) {
        const start = match.index;
        const end = start + match[0].length;
        const preceding = text.slice(Math.max(0, start - 35), start);
        if (idContextRe.test(preceding)) continue;
        const digits = match[0].replace(/\D/g, '');
        if (digits.length < 10) continue;
        if (results.some((r) => !(end <= r.start || start >= r.end))) continue;
        results.push({ match: match[0], start, end });
      }
    }
    return results;
  }

  function detectAadhaarMatches(text) {
    const aadhaarPattern = /(?<!\d)(?<!\d[\s-])(?:\d{4}[\s-]?\d{4}[\s-]?\d{4})(?![\s-]?\d)/g;
    const idContextRe =
      /\b(?:order\s*(?:id|number|reference)|customer\s*id|employee\s*id|transaction\s*id|reference\s*number)\s*[:#-]?\s*$/i;
    const results = [];
    for (const match of text.matchAll(aadhaarPattern)) {
      const preceding = text.slice(Math.max(0, match.index - 40), match.index);
      if (idContextRe.test(preceding)) continue;
      results.push({
        match: match[0],
        start: match.index,
        end: match.index + match[0].length,
      });
    }
    return results;
  }

  function detectCardMatches(text) {
    const cardPattern = /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g;
    const idContextRe =
      /\b(?:order\s*(?:id|number|reference)|customer\s*id|employee\s*id|transaction\s*id|reference\s*number)\s*[:#-]?\s*$/i;
    const results = [];
    for (const match of text.matchAll(cardPattern)) {
      const candidate = match[0].trim();
      if (!isValidCardNumber(candidate)) continue;
      const preceding = text.slice(Math.max(0, match.index - 40), match.index);
      if (idContextRe.test(preceding)) continue;
      results.push({
        match: candidate,
        start: match.index,
        end: match.index + match[0].length,
      });
    }
    return results;
  }

  function detectSecretMatches(text) {
    const secretSpecs = [
      { label: 'Stripe Secret Key', placeholder: '[REDACTED_STRIPE_KEY]', risk: 'Critical', re: /\bsk_(?:live|test)_[A-Za-z0-9]{16,}\b/g },
      { label: 'Google Cloud API Key', placeholder: '[REDACTED_GCP_KEY]', risk: 'Critical', re: /\bAIzaSy[A-Za-z0-9_-]{25,}\b/g },
      { label: 'AWS Access Key ID', placeholder: '[REDACTED_AWS_KEY]', risk: 'Critical', re: /\bAKIA[0-9A-Z]{16}\b/g },
      { label: 'GitHub Token', placeholder: '[REDACTED_GITHUB_TOKEN]', risk: 'Critical', re: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g },
      { label: 'Slack Token', placeholder: '[REDACTED_SLACK_TOKEN]', risk: 'Critical', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },
      { label: 'Bearer Token', placeholder: '[REDACTED_BEARER_TOKEN]', risk: 'High', re: /\bbearer\s+[A-Za-z0-9._-]{18,}\b/gi },
      { label: 'JWT Token', placeholder: '[REDACTED_JWT]', risk: 'High', re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g },
      {
        label: 'Labeled API Key / Secret',
        placeholder: '[REDACTED_SECRET]',
        risk: 'High',
        re: /\b(?:api[_-]?key|secret[_-]?key|access[_-]?token|auth[_-]?token)\s*[:=]\s*[A-Za-z0-9._-]{12,}\b/gi,
      },
    ];
    const results = [];
    for (const spec of secretSpecs) {
      for (const match of text.matchAll(spec.re)) {
        const start = match.index;
        const end = start + match[0].length;
        if (results.some((r) => !(end <= r.start || start >= r.end))) continue;
        results.push({
          label: spec.label,
          placeholder: spec.placeholder,
          risk: spec.risk,
          match: match[0],
          start,
          end,
        });
      }
    }
    return results;
  }

  function scanText(text, customRules) {
    const rules = { ...DEFAULT_RULES, ...(customRules || {}) };
    if (!text || !String(text).trim()) {
      return { items: [], total: 0 };
    }

    const items = [];
    const occupied = [];
    const overlaps = (s, e) => occupied.some(([os, oe]) => !(e <= os || s >= oe));

    if (rules.apiKeys) {
      for (const m of detectSecretMatches(text)) {
        if (overlaps(m.start, m.end)) continue;
        occupied.push([m.start, m.end]);
        items.push({
          id: `secret-${m.start}-${m.end}`,
          category: 'api_key',
          label: m.label,
          match: m.match,
          placeholder: m.placeholder,
          risk: m.risk,
          start: m.start,
          end: m.end,
        });
      }
    }

    if (rules.creditCards) {
      for (const m of detectCardMatches(text)) {
        if (overlaps(m.start, m.end)) continue;
        occupied.push([m.start, m.end]);
        items.push({
          id: `card-${m.start}-${m.end}`,
          category: 'credit_card',
          label: 'Payment Card-like Number (Luhn)',
          match: m.match,
          placeholder: '[REDACTED_CARD]',
          risk: 'High',
          start: m.start,
          end: m.end,
        });
      }
    }

    if (rules.emails) {
      for (const m of detectEmailMatches(text)) {
        if (overlaps(m.start, m.end)) continue;
        occupied.push([m.start, m.end]);
        items.push({
          id: `email-${m.start}-${m.end}`,
          category: 'email',
          label: 'Email Address',
          match: m.match,
          placeholder: '[REDACTED_EMAIL]',
          risk: 'Medium',
          start: m.start,
          end: m.end,
        });
      }
    }

    if (rules.aadhaar) {
      for (const m of detectAadhaarMatches(text)) {
        if (overlaps(m.start, m.end)) continue;
        occupied.push([m.start, m.end]);
        items.push({
          id: `aadhaar-${m.start}-${m.end}`,
          category: 'aadhaar',
          label: 'Aadhaar-like 12-Digit ID',
          match: m.match,
          placeholder: '[REDACTED_NATIONAL_ID]',
          risk: 'High',
          start: m.start,
          end: m.end,
        });
      }
    }

    if (rules.phones) {
      for (const m of detectPhoneMatches(text)) {
        if (overlaps(m.start, m.end)) continue;
        occupied.push([m.start, m.end]);
        items.push({
          id: `phone-${m.start}-${m.end}`,
          category: 'phone',
          label: 'Phone Number',
          match: m.match,
          placeholder: '[REDACTED_PHONE]',
          risk: 'Medium',
          start: m.start,
          end: m.end,
        });
      }
    }

    items.sort((a, b) => a.start - b.start);
    return { items, total: items.length };
  }

  function applyRedactions(text, items, disabledSet) {
    if (!text) return '';
    const disabled = disabledSet instanceof Set ? disabledSet : new Set(disabledSet || []);
    const active = [...(items || [])]
      .filter((item) => !disabled.has(item.id))
      .sort((a, b) => b.start - a.start);

    let output = text;
    for (const item of active) {
      if (output.slice(item.start, item.end) === item.match) {
        output = output.slice(0, item.start) + item.placeholder + output.slice(item.end);
      } else {
        output = output.split(item.match).join(item.placeholder);
      }
    }
    return output;
  }

  return {
    DEFAULT_RULES,
    isValidCardNumber,
    detectEmailMatches,
    detectPhoneMatches,
    detectAadhaarMatches,
    detectCardMatches,
    detectSecretMatches,
    scanText,
    applyRedactions,
  };
});
