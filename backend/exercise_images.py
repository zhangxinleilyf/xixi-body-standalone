"""Explicit bundled exercise illustration corrections override stale mounted copies.
Other mounted/custom images retain their original precedence.
"""
from functools import lru_cache
from hashlib import sha256
from unicodedata import normalize

CORRECTIONS = {
    "龙门架绳索Y字侧平举": "龙门架绳索Y字侧平举",
    "龙门架绳索Y举": "龙门架绳索Y字侧平举",
    "单臂龙门架绳索下拉": "单臂龙门架绳索下拉",
    "龙门架绳索单臂下拉": "单臂龙门架绳索下拉",
    "器械划船": "器械划船",
    "器械单边划船": "器械划船",
    "器械杠铃划船": "器械划船",
    "杠铃抱拉": "杠铃抱拉",
}
CORRECTED_FILES = {name + ".jpg" for name in CORRECTIONS.values()}


def apply_exercise_corrections(index, bundled_root):
    for alias, canonical in CORRECTIONS.items():
        path = bundled_root / (canonical + ".jpg")
        if path.is_file():
            index[normalize("NFC", alias + ".jpg")] = path
    return index


@lru_cache(maxsize=16)
def correction_version(path):
    if path.name in CORRECTED_FILES:
        return sha256(path.read_bytes()).hexdigest()[:12]
    return None
