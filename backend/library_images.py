"""Account-scoped, insert-only library illustrations."""
import base64
from io import BytesIO
from threading import BoundedSemaphore

from fastapi import HTTPException
from PIL import Image, ImageOps

from . import api
from .db import connection

IMAGE_WORK = BoundedSemaphore(1)


def entries(owner, library):
    if library == "food":
        return api.food_rows(owner)
    return {row["name"]: row for row in api.exercise_rows(owner)}


def missing(owner, library, query, offset, limit):
    term = api.food_key(query)
    rows = [row for row in entries(owner, library).values() if not row.get("image")
            and any(term in api.food_key(row.get(k) or "") for k in ("name", "alias"))]
    rows.sort(key=lambda row: row["name"])
    items = [{k: row[k] for k in ("name", "muscle", "equipment") if row.get(k)}
             for row in rows[offset:offset + limit]]
    return {"library": library, "total": len(rows), "items": items,
            "nextOffset": offset + limit if offset + limit < len(rows) else None}


def clean_image(encoded):
    try:
        raw = base64.b64decode(encoded, validate=True)
        if len(raw) > 1048576:
            raise ValueError
        with Image.open(BytesIO(raw), formats=("JPEG", "PNG", "WEBP")) as source:
            if (min(source.size) < 128 or max(source.size) > 4096
                    or source.width * source.height > 12000000 or getattr(source, "is_animated", False)):
                raise ValueError
            source.thumbnail((768, 768))
            resized = ImageOps.exif_transpose(source).convert("RGBA")
            clean = Image.new("RGB", resized.size, "white")
            clean.paste(resized, mask=resized.getchannel("A"))
            output = BytesIO()
            clean.save(output, "JPEG", quality=88)
            return output.getvalue()
    except (ValueError, OSError, SyntaxError, Image.DecompressionBombError) as exc:
        raise HTTPException(422, "请提供有效的单帧 JPEG、PNG 或 WebP，最大 1 MiB，单边 128–4096 像素且不超过 1200 万像素") from exc


def add(owner, library, name, imageBase64):
    key = api.food_key(name) if library == "food" else name
    row = entries(owner, library).get(key)
    if not row or row["name"] != name:
        raise HTTPException(404, "库中没有该名称，请使用缺图清单中的完整名称")
    result = {"library": library, "name": name, "added": False}
    if row.get("image"):
        return {**result, "reason": "已有配图，未覆盖"}
    if not IMAGE_WORK.acquire(blocking=False):
        raise HTTPException(429, "正在处理另一张配图，请稍后重试")
    try:
        jpeg = clean_image(imageBase64)
    finally:
        IMAGE_WORK.release()
    with connection() as db:
        saved = db.execute(
            "INSERT INTO library_image(owner_id,kind,item_key,jpeg) VALUES (%s,%s,%s,%s) "
            "ON CONFLICT (owner_id,kind,item_key) DO NOTHING RETURNING id",
            (owner, library, key, jpeg),
        ).fetchone()
    return {**result, "added": True} if saved else {**result, "reason": "已有配图，未覆盖"}
