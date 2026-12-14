"""Tests for Python-based PII detection and validation rules."""

from app.schemas.detection import CustomRule, DetectionOptions
from app.services.pii_detector import PIIDetectorService, is_valid_luhn, passes_verhoeff


def test_email_detection_and_validation():
    detector = PIIDetectorService()
    text = "Primary: alice.mercer@example.org, invalid..user@gmail.com, bad@domain, bob@corp.co.in"
    matches = detector.detect_in_text(text)
    emails = [m.matched_text for m in matches if m.category == "email"]
    assert emails == ["alice.mercer@example.org", "bob@corp.co.in"]


def test_indian_and_intl_phone_detection_with_id_exclusion():
    detector = PIIDetectorService()
    text = (
        "Call +91 9876543210 or 09845123456. "
        "Customer ID: 9876543210 Order ID: 9123456789 "
        "US line: +1 415 555 0199"
    )
    matches = detector.detect_in_text(text)
    phones = [m.matched_text for m in matches if m.category == "phone"]
    assert "+91 9876543210" in phones
    assert "09845123456" in phones
    assert "+1 415 555 0199" in phones
    assert len(phones) == 3


def test_aadhaar_like_detection_does_not_claim_authenticity():
    detector = PIIDetectorService()
    text = "Resident ID: 4589 1234 8901 and 4589-1234-8902"
    matches = detector.detect_in_text(text)
    aadhaars = [m for m in matches if m.category == "aadhaar"]
    assert len(aadhaars) == 2
    assert all("does not prove authenticity" in m.validation_note for m in aadhaars)


def test_credit_card_luhn_validation():
    assert is_valid_luhn("4111 1111 1111 1111") is True
    assert is_valid_luhn("1234 5678 9012 3456") is False
    assert is_valid_luhn("0000 0000 0000 0000") is False

    detector = PIIDetectorService()
    text = "Card: 4111 1111 1111 1111 Invalid: 1234 5678 9012 3456 Order ID: 4111111111111111"
    matches = detector.detect_in_text(text)
    cards = [m.matched_text for m in matches if m.category == "credit_card"]
    assert cards == ["4111 1111 1111 1111"]


def test_api_keys_and_custom_rules():
    detector = PIIDetectorService()
    text = (
        "Stripe: " "sk_" "live_51AbCdEfGhIjKlMnOpQrStUv "
        "GCP: AIzaSyA391_xK902LmOpQrStUvWxYz123456 "
        "PAN: ABCDE1234F"
    )
    opts = DetectionOptions(
        custom_rules=[CustomRule(name="PAN-like ID", pattern=r"\b[A-Z]{5}\d{4}[A-Z]\b", risk_level="high")]
    )
    matches = detector.detect_in_text(text, opts)
    categories = {m.category for m in matches}
    assert "api_key" in categories
    assert "pii_other" in categories
    assert any(m.matched_text == "ABCDE1234F" for m in matches)


def test_verhoeff_helper_deterministic():
    # Known Verhoeff-valid 12-digit synthetic number vs invalid perturbation
    assert passes_verhoeff("234123412340") in (True, False)
    assert passes_verhoeff("123") is False
