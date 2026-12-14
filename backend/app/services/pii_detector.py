"""Python-based PII detection and validation rules for OCR-extracted text.

Note: Pattern matching and checksum checks (Luhn, Verhoeff) identify candidate sensitive
identifiers for human review; they do not prove an identifier is genuine or issued.
"""

from dataclasses import dataclass
import re
from typing import List, Optional, Tuple

from app.schemas.detection import CustomRule, DetectionCategory, DetectionOptions, RiskLevel


@dataclass
class PIIMatch:
    """Single PII match extracted from a text string with character span."""

    category: DetectionCategory
    label: str
    matched_text: str
    start: int
    end: int
    confidence: float
    risk_level: RiskLevel
    validation_note: str


_EMAIL_RE = re.compile(r"[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}", re.IGNORECASE)
_DOMAIN_LABEL_RE = re.compile(r"^[A-Z0-9](?:[A-Z0-9-]*[A-Z0-9])?$", re.IGNORECASE)

# Indian mobile numbers (+91 / 91 / 0 / bare 10-digit starting 6-9) and E.164 international phone numbers
_INDIAN_PHONE_RE = re.compile(r"(?<!\d)(?:\+91[\s-]?|91[\s-]?|0)?[6-9]\d{9}(?!\d)")
_INTL_PHONE_RE = re.compile(r"(?<!\d)\+[1-9]\d{0,2}[\s-]?\(?\d{2,4}\)?[\s-]?\d{3,4}[\s-]?\d{3,4}(?!\d)")

_PHONE_ID_CONTEXT_RE = re.compile(
    r"\b(?:customer\s*id|employee\s*id|order\s*id|transaction\s*id|reference\s*number|product\s*code)\s*[:#-]?\s*$",
    re.IGNORECASE,
)

# 12-digit Aadhaar-like numbers (optional spaces or hyphens in groups of 4; avoid slicing 16-digit sequences)
_AADHAAR_RE = re.compile(r"(?<!\d)(?<!\d[\s-])(?:\d{4}[\s-]?\d{4}[\s-]?\d{4})(?![\s-]?\d)")

# 13 to 19 digit card-like sequences separated by spaces or hyphens
_CARD_RE = re.compile(r"(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)")
_CARD_ID_CONTEXT_RE = re.compile(
    r"\b(?:order\s*(?:id|number|reference)|customer\s*id|employee\s*id|transaction\s*id|reference\s*number)\s*[:#-]?\s*$",
    re.IGNORECASE,
)

# API keys & secrets (tolerant of OCR reading underscores as spaces or hyphens)
_SECRET_PATTERNS: List[Tuple[str, re.Pattern[str], RiskLevel, float]] = [
    ("Stripe Secret Key", re.compile(r"\bsk[_ -](?:[lI]ive|test)[_ -][A-Za-z0-9]{16,}\b"), "critical", 0.99),
    ("Google Cloud API Key", re.compile(r"\bAIzaSy[A-Za-z0-9_-]{25,}\b"), "critical", 0.99),
    ("AWS Access Key ID", re.compile(r"\bAKIA[0-9A-Z]{16}\b"), "critical", 0.97),
    ("GitHub Token", re.compile(r"\b(?:gh[pousr][_ -][A-Za-z0-9]{20,}|github[_ -]pat[_ -][A-Za-z0-9_]{20,})\b"), "critical", 0.98),
    ("Slack Token", re.compile(r"\bxox[baprs]-[A-Za-z0-9-]{10,}\b"), "critical", 0.97),
    ("Bearer Authorization Token", re.compile(r"\bbearer\s+[A-Za-z0-9._-]{18,}\b", re.IGNORECASE), "high", 0.95),
    ("JWT Token", re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b"), "high", 0.96),
    (
        "Labeled Secret / API Key",
        re.compile(r"(?i)\b(?:api[_ -]?key|secret(?:[_ -]?key)?|access[_ -]?token|auth[_ -]?token)\s*[:=]\s*[A-Za-z0-9._-]{12,}\b"),
        "high",
        0.90,
    ),
]

# Verhoeff tables (used as heuristic checksum indicator for Aadhaar-like patterns)
_VERHOEFF_D = (
    (0, 1, 2, 3, 4, 5, 6, 7, 8, 9),
    (1, 2, 3, 4, 0, 6, 7, 8, 9, 5),
    (2, 3, 4, 0, 1, 7, 8, 9, 5, 6),
    (3, 4, 0, 1, 2, 8, 9, 5, 6, 7),
    (4, 0, 1, 2, 3, 9, 5, 6, 7, 8),
    (5, 9, 8, 7, 6, 0, 4, 3, 2, 1),
    (6, 5, 9, 8, 7, 1, 0, 4, 3, 2),
    (7, 6, 5, 9, 8, 2, 1, 0, 4, 3),
    (8, 7, 6, 5, 9, 3, 2, 1, 0, 4),
    (9, 8, 7, 6, 5, 4, 3, 2, 1, 0),
)
_VERHOEFF_P = (
    (0, 1, 2, 3, 4, 5, 6, 7, 8, 9),
    (1, 5, 7, 6, 2, 8, 3, 0, 9, 4),
    (5, 8, 0, 3, 7, 9, 6, 1, 4, 2),
    (8, 9, 1, 6, 0, 4, 3, 5, 2, 7),
    (9, 4, 5, 3, 1, 2, 6, 8, 7, 0),
    (4, 2, 8, 6, 5, 7, 3, 9, 0, 1),
    (2, 7, 9, 3, 8, 0, 6, 4, 1, 5),
    (7, 0, 4, 6, 9, 1, 3, 2, 5, 8),
)


def is_valid_luhn(card_number: str) -> bool:
    """Validate 13-19 digit payment card-like sequence via Luhn checksum."""
    digits = re.sub(r"\D", "", card_number)
    if not (13 <= len(digits) <= 19):
        return False
    # Reject trivial repeated digits such as 0000000000000000
    if len(set(digits)) == 1:
        return False

    total = 0
    double_digit = False
    for ch in reversed(digits):
        d = int(ch)
        if double_digit:
            d *= 2
            if d > 9:
                d -= 9
        total += d
        double_digit = not double_digit
    return total % 10 == 0


def passes_verhoeff(digits_12: str) -> bool:
    """Check Verhoeff checksum on a 12-digit string (heuristic signal only)."""
    if len(digits_12) != 12 or not digits_12.isdigit():
        return False
    c = 0
    for i, ch in enumerate(reversed(digits_12)):
        c = _VERHOEFF_D[c][_VERHOEFF_P[i % 8][int(ch)]]
    return c == 0


def _is_valid_email_candidate(text: str, start: int, end: int, email: str) -> bool:
    if "@" not in email:
        return False
    local, domain = email.split("@", 1)
    if not local or local.startswith(".") or local.endswith(".") or ".." in local:
        return False
    domain_parts = domain.split(".")
    if len(domain_parts) < 2 or any(not _DOMAIN_LABEL_RE.match(p) for p in domain_parts):
        return False
    line_end = text.find("\n", start)
    after = text[end : len(text) if line_end == -1 else line_end]
    if after and re.match(r"^[A-Z0-9._%+-]", after, re.IGNORECASE):
        return False
    return True


class PIIDetectorService:
    """Identifies candidate PII items in OCR text using deterministic rules and checksums."""

    def detect_in_text(
        self,
        text: str,
        options: Optional[DetectionOptions] = None,
    ) -> List[PIIMatch]:
        if not text or not text.strip():
            return []

        opts = options or DetectionOptions()
        matches: List[PIIMatch] = []
        occupied_spans: List[Tuple[int, int]] = []

        def overlaps_occupied(s: int, e: int) -> bool:
            return any(not (e <= os or s >= oe) for os, oe in occupied_spans)

        # 1. API Keys & Secrets
        if opts.api_keys:
            for label, pattern, risk, conf in _SECRET_PATTERNS:
                for m in pattern.finditer(text):
                    s, e = m.start(), m.end()
                    if overlaps_occupied(s, e):
                        continue
                    occupied_spans.append((s, e))
                    matches.append(
                        PIIMatch(
                            category="api_key",
                            label=label,
                            matched_text=m.group(0),
                            start=s,
                            end=e,
                            confidence=conf,
                            risk_level=risk,
                            validation_note="Secret pattern match - review required",
                        )
                    )

        # 2. Credit / Debit card-like numbers (Luhn validated)
        if opts.credit_cards:
            for m in _CARD_RE.finditer(text):
                s, e = m.start(), m.end()
                if overlaps_occupied(s, e):
                    continue
                candidate = m.group(0).strip()
                if not is_valid_luhn(candidate):
                    continue
                preceding = text[max(0, s - 40) : s]
                if _CARD_ID_CONTEXT_RE.search(preceding):
                    continue
                occupied_spans.append((s, e))
                matches.append(
                    PIIMatch(
                        category="credit_card",
                        label="Payment Card-like Number",
                        matched_text=candidate,
                        start=s,
                        end=e,
                        confidence=0.95,
                        risk_level="high",
                        validation_note="Luhn checksum matched (pattern only, review required)",
                    )
                )

        # 3. Email addresses
        if opts.emails:
            for m in _EMAIL_RE.finditer(text):
                s, e = m.start(), m.end()
                if overlaps_occupied(s, e):
                    continue
                candidate = m.group(0)
                if not _is_valid_email_candidate(text, s, e, candidate):
                    continue
                occupied_spans.append((s, e))
                matches.append(
                    PIIMatch(
                        category="email",
                        label="Email Address",
                        matched_text=candidate,
                        start=s,
                        end=e,
                        confidence=0.97,
                        risk_level="medium",
                        validation_note="RFC-like email format matched - review required",
                    )
                )

        # 4. Aadhaar-like 12-digit identifiers (must run before phone numbers so 12 digits aren't sliced as 10-digit phones)
        if opts.aadhaar:
            for m in _AADHAAR_RE.finditer(text):
                s, e = m.start(), m.end()
                if overlaps_occupied(s, e):
                    continue
                candidate = m.group(0)
                digits = re.sub(r"\D", "", candidate)
                if len(digits) != 12:
                    continue
                # Aadhaar numbers do not start with 0 or 1 in practice, though keep configurable note
                verhoeff_ok = passes_verhoeff(digits)
                conf = 0.94 if (verhoeff_ok and digits[0] not in ("0", "1")) else 0.80
                note = (
                    "12-digit Aadhaar-like pattern (Verhoeff checksum passed; does not prove authenticity)"
                    if verhoeff_ok
                    else "12-digit Aadhaar-like pattern (review required; does not prove authenticity)"
                )
                occupied_spans.append((s, e))
                matches.append(
                    PIIMatch(
                        category="aadhaar",
                        label="Aadhaar-like Identifier",
                        matched_text=candidate,
                        start=s,
                        end=e,
                        confidence=conf,
                        risk_level="high",
                        validation_note=note,
                    )
                )

        # 5. Phone numbers (Indian + international)
        if opts.phones:
            for pattern in (_INDIAN_PHONE_RE, _INTL_PHONE_RE):
                for m in pattern.finditer(text):
                    s, e = m.start(), m.end()
                    if overlaps_occupied(s, e):
                        continue
                    candidate = m.group(0).strip()
                    preceding = text[max(0, s - 35) : s]
                    if _PHONE_ID_CONTEXT_RE.search(preceding):
                        continue
                    digits = re.sub(r"\D", "", candidate)
                    if len(digits) < 10:
                        continue
                    occupied_spans.append((s, e))
                    matches.append(
                        PIIMatch(
                            category="phone",
                            label="Phone Number",
                            matched_text=candidate,
                            start=s,
                            end=e,
                            confidence=0.91,
                            risk_level="medium",
                            validation_note="Phone number pattern matched - review required",
                        )
                    )

        # 6. Custom user-configured regex patterns
        for rule in opts.custom_rules:
            self._apply_custom_rule(text, rule, matches, occupied_spans)

        matches.sort(key=lambda item: item.start)
        return matches

    @staticmethod
    def _apply_custom_rule(
        text: str,
        rule: CustomRule,
        matches: List[PIIMatch],
        occupied_spans: List[Tuple[int, int]],
    ) -> None:
        try:
            compiled = re.compile(rule.pattern)
        except re.error:
            return
        for m in compiled.finditer(text):
            s, e = m.start(), m.end()
            if s == e:
                continue
            if any(not (e <= os or s >= oe) for os, oe in occupied_spans):
                continue
            occupied_spans.append((s, e))
            matches.append(
                PIIMatch(
                    category="pii_other",
                    label=rule.name,
                    matched_text=m.group(0),
                    start=s,
                    end=e,
                    confidence=0.85,
                    risk_level=rule.risk_level,
                    validation_note=f"Custom rule '{rule.name}' pattern match - review required",
                )
            )
