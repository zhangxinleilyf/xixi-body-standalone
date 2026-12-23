import tempfile
import unittest
from pathlib import Path
from backend.exercise_images import apply_exercise_corrections, correction_version, CORRECTIONS


class ExerciseImageCorrections(unittest.TestCase):
    def test_release_wins_over_stale_mount_only_for_corrected_images(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            bundled, mounted = root / "release", root / "mount"
            bundled.mkdir()
            mounted.mkdir()
            index = {}
            for alias, canonical in CORRECTIONS.items():
                file = mounted / (alias + ".jpg")
                file.write_bytes(b"old")
                index[file.name] = file
                (bundled / (canonical + ".jpg")).write_bytes(b"new")
            custom = mounted / "自定义动作.jpg"
            custom.write_bytes(b"custom")
            index[custom.name] = custom
            apply_exercise_corrections(index, bundled)
            for alias, canonical in CORRECTIONS.items():
                path = index[alias + ".jpg"]
                self.assertEqual(path, bundled / (canonical + ".jpg"))
                self.assertEqual(path.read_bytes(), b"new")
                self.assertTrue(correction_version(path))
                self.assertNotEqual(correction_version(path), correction_version(mounted / (canonical + ".jpg")))
            self.assertEqual(index[custom.name], custom)
            self.assertIsNone(correction_version(custom))

    def test_missing_release_file_preserves_existing_mount(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            old = root / "杠铃抱拉.jpg"
            old.write_bytes(b"old")
            index = {old.name: old}
            apply_exercise_corrections(index, root / "missing")
            self.assertEqual(index[old.name], old)
