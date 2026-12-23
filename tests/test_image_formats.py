"""Regression tests for static and animated uploads in both picture workflows."""
import base64
from io import BytesIO
import unittest

from fastapi import HTTPException
from PIL import Image

from backend.desktop import validated_image
from backend.library_images import clean_image


def encode(fmt, animated=False):
    out = BytesIO()
    first = Image.new("RGB", (256, 256), "white")
    options = {}
    if animated:
        options = {"save_all": True, "append_images": [Image.new("RGB", first.size, "black")],
                   "duration": 100, "loop": 0}
    first.save(out, fmt, **options)
    return base64.b64encode(out.getvalue()).decode("ascii")


class ImageFormats(unittest.TestCase):
    def test_static_jpeg_png_webp_are_accepted_by_both_workflows(self):
        for fmt, subtype in (("JPEG", "jpeg"), ("PNG", "png"), ("WEBP", "webp")):
            with self.subTest(fmt=fmt):
                value = encode(fmt)
                jpeg = clean_image(value)
                desktop = validated_image(f"data:image/{subtype};base64,{value}")
                self.assertTrue(desktop.startswith("data:image/jpeg;base64,"))
                for data in (jpeg, base64.b64decode(desktop.split(",", 1)[1])):
                    with Image.open(BytesIO(data)) as result:
                        self.assertEqual(result.format, "JPEG")
                        self.assertEqual(result.size, (256, 256))

    def test_animated_png_and_webp_are_rejected(self):
        for fmt, subtype in (("PNG", "png"), ("WEBP", "webp")):
            with self.subTest(fmt=fmt):
                value = encode(fmt, animated=True)
                for call in (lambda: clean_image(value),
                             lambda: validated_image(f"data:image/{subtype};base64,{value}")):
                    with self.assertRaises(HTTPException) as exc:
                        call()
                    self.assertEqual(exc.exception.status_code, 422)

    def test_invalid_base64_is_rejected(self):
        for call in (lambda: clean_image("not valid"),
                     lambda: validated_image("data:image/jpeg;base64,not valid")):
            with self.assertRaises(HTTPException) as exc:
                call()
            self.assertEqual(exc.exception.status_code, 422)
