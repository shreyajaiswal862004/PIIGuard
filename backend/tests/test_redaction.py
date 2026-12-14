"""Tests for pixel-level redaction engine (blur, pixelate, black, brush strokes)."""

import numpy as np

from app.schemas.detection import BoundingBox, Point, RedactionRegion
from app.services.redaction_engine import RedactionEngine


def _make_patterned_image(width: int = 300, height: int = 200) -> np.ndarray:
    img = np.zeros((height, width, 3), dtype=np.uint8)
    # Distinct checkerboard + color stripes so blur/pixelate/black changes are measurable
    for y in range(height):
        for x in range(width):
            img[y, x] = [(x * 7) % 255, (y * 11) % 255, ((x + y) * 5) % 255]
    return img


def test_solid_black_redaction_preserves_unselected_regions():
    orig = _make_patterned_image()
    region = RedactionRegion(bbox=BoundingBox(x=40, y=30, width=80, height=50))
    out = RedactionEngine.apply_redactions(orig, [region], default_effect="black")

    # Original image array must not be mutated
    assert not np.array_equal(orig[30:80, 40:120], np.zeros((50, 80, 3), dtype=np.uint8))
    # Redacted region must be strictly solid black
    assert np.all(out[30:80, 40:120] == 0)
    # Unselected regions must be pixel-identical
    assert np.array_equal(out[0:25, 0:35], orig[0:25, 0:35])
    assert np.array_equal(out[100:200, 150:300], orig[100:200, 150:300])


def test_pixelate_redaction_alters_region_and_preserves_rest():
    orig = _make_patterned_image()
    region = RedactionRegion(bbox=BoundingBox(x=50, y=40, width=100, height=80))
    out = RedactionEngine.apply_redactions(orig, [region], default_effect="pixelate", intensity=20)

    assert not np.array_equal(out[40:120, 50:150], orig[40:120, 50:150])
    assert np.array_equal(out[0:30, 0:40], orig[0:30, 0:40])
    assert np.array_equal(out[130:200, 160:300], orig[130:200, 160:300])


def test_blur_redaction_alters_region_and_preserves_rest():
    orig = _make_patterned_image()
    region = RedactionRegion(bbox=BoundingBox(x=60, y=50, width=90, height=70))
    out = RedactionEngine.apply_redactions(orig, [region], default_effect="blur", intensity=15)

    assert not np.array_equal(out[50:120, 60:150], orig[50:120, 60:150])
    assert np.array_equal(out[0:40, 0:50], orig[0:40, 0:50])


def test_manual_brush_stroke_redaction():
    orig = _make_patterned_image()
    stroke = RedactionRegion(
        bbox=BoundingBox(x=10, y=10, width=120, height=40),
        points=[Point(x=20, y=30), Point(x=120, y=30)],
        stroke_width=20,
    )
    out = RedactionEngine.apply_redactions(orig, [stroke], default_effect="black")

    # Center of brush path must be black
    assert np.all(out[25:35, 30:110] == 0)
    # Far corner must remain identical
    assert np.array_equal(out[120:200, 150:300], orig[120:200, 150:300])
