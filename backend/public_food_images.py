"""Shared food illustration overrides; exact public keys, never personal uploads."""
from pathlib import Path
from unicodedata import normalize

from fastapi import HTTPException

from . import api
from .public_exercise_images import MAX_BYTES, fingerprint, reference_jpeg


def get_food(conn, key, lock=False):
    if not isinstance(key, str) or not key or len(key)>256:
        raise HTTPException(422,"无效食物编号")
    name = api.public_food_names().get(key)
    if not name:
        raise HTTPException(404,"找不到公共食物，个人食物不可发布为公共配图")
    if lock:
        conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s,0))", ("public-food-image/"+key,))
    return {"id":key, "name":name}


def current(conn, food, lock=False):
    row=conn.execute("SELECT image_bytes,media_type FROM public_food_image WHERE food_key=%s"
                     + (" FOR UPDATE" if lock else ""), (food["id"],)).fetchone()
    if row:
        return bytes(row["image_bytes"]),row["media_type"]
    # The exact shared static image is the only permitted original.
    path=next((path for name,path in api.STEMS.items() if api.food_key(name)==food["id"]),None)
    if path and Path(path).is_file():
        if Path(path).stat().st_size>MAX_BYTES:
            raise HTTPException(422,"原公共配图过大，请先调整图片")
        return Path(path).read_bytes(),"image/jpeg"
    return None,None


def publish(conn, food, data, mime, expected_digest, actor):
    if mime != "image/jpeg":
        raise HTTPException(422,"不支持的发布格式")
    old,old_mime=current(conn,food,True)
    if fingerprint(old,old_mime)!=expected_digest:
        raise HTTPException(409,"公共原图已更新，请刷新并重新确认")
    if old is not None:
        conn.execute("""INSERT INTO public_food_image_revision(food_key,image_bytes,media_type,actor_owner_id)
                        VALUES (%s,%s,%s,%s)""",(food["id"],old,old_mime,actor))
    row=conn.execute("""INSERT INTO public_food_image(food_key,image_bytes,media_type) VALUES (%s,%s,%s)
                     ON CONFLICT(food_key) DO UPDATE SET image_bytes=excluded.image_bytes,
                     media_type=excluded.media_type,updated_at=now() RETURNING food_key,updated_at""",
                     (food["id"],data,mime)).fetchone()
    return api.public_food_url(row)
