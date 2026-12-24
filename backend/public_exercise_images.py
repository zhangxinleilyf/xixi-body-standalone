"""Shared, admin-published illustrations. Private account assets never become public."""
import base64
import hashlib
import re
from io import BytesIO
from pathlib import Path
from unicodedata import normalize

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from PIL import Image, ImageOps, ImageSequence

from . import api, library_images
from .auth import require_user
from .db import connection

router = APIRouter(prefix="/api/admin/exercises",tags=["public-exercise-images"])
MAX_BYTES = 5 * 1024 * 1024
TYPES = {"image/jpeg":"JPEG","image/png":"PNG","image/gif":"GIF","image/webp":"WEBP"}


def require_admin(user=Depends(require_user)):
    if user["role"] != "admin" or user.get("read_only"):
        raise HTTPException(403,"仅管理员可以维护公共动作配图")
    return user


def get_exercise(conn, exercise_id, lock=False):
    row = conn.execute("""SELECT id,name,image_name,archived FROM public_exercise
                  WHERE id=%s""" + (" FOR UPDATE" if lock else ""), (exercise_id,)).fetchone()
    if not row or row["archived"]:
        raise HTTPException(404,"找不到有效的公共动作")
    return row


def current(conn, exercise, lock=False):
    """Return shared original bytes and MIME; never read a personal image override."""
    row = conn.execute("""SELECT image_bytes,media_type FROM public_exercise_image
                           WHERE public_exercise_id=%s""" + (" FOR UPDATE" if lock else ""),
                       (exercise["id"],)).fetchone()
    if row:
        return bytes(row["image_bytes"]), row["media_type"]
    name = exercise["image_name"] or exercise["name"]
    path = api.IMAGES.get(normalize("NFC",name)+".jpg")
    if not path and re.match(r"跑步机坡走\s*[（(]", name):
        path=api.IMAGES.get("跑步机坡走.jpg")
    if path and Path(path).is_file():
        if Path(path).stat().st_size > MAX_BYTES:
            raise HTTPException(422,"原公共配图过大，请先调整图片")
        return Path(path).read_bytes(),"image/jpeg"
    return None,None


def fingerprint(raw, mime):
    return hashlib.sha256((mime or "").encode()+b"\0"+(raw or b"")).hexdigest()


def _white_frame(source, scale=768):
    frame = ImageOps.exif_transpose(source.copy()).convert("RGBA")
    frame.thumbnail((scale,scale),Image.Resampling.LANCZOS)
    clean = Image.new("RGB",frame.size,"white")
    clean.paste(frame,mask=frame.getchannel("A"))
    return clean


def reference_jpeg(raw, mime):
    """Native Codex input is a single still; animated originals use the first frame."""
    if raw is None:
        return None
    try:
        with Image.open(BytesIO(raw),formats=tuple(TYPES.values())) as source:
            if source.width*source.height>12_000_000 or max(source.size)>4096:
                raise ValueError
            source.seek(0)
            out=BytesIO()
            _white_frame(source,1200).save(out,"JPEG",quality=85)
            return "data:image/jpeg;base64,"+base64.b64encode(out.getvalue()).decode("ascii")
    except (ValueError,OSError,SyntaxError,Image.DecompressionBombError) as exc:
        raise HTTPException(422,"公共原图无法读取，请先检查图片") from exc


def clean_upload(image):
    if not isinstance(image,str) or len(image)>8_000_000:
        raise HTTPException(422,"配图最大 5 MiB")
    prefix,_,encoded=image.partition(",")
    mime=prefix.removeprefix("data:").removesuffix(";base64")
    if mime not in TYPES or prefix != f"data:{mime};base64":
        raise HTTPException(422,"仅支持 JPEG、PNG、GIF 或 WebP")
    if not library_images.IMAGE_WORK.acquire(blocking=False):
        raise HTTPException(429,"另一张图片处理中，请稍后重试")
    try:
        raw=base64.b64decode(encoded,validate=True)
        if not raw or len(raw)>MAX_BYTES:
            raise ValueError
        with Image.open(BytesIO(raw),formats=(TYPES[mime],)) as source:
            width,height=source.size
            frames=getattr(source,"n_frames",1)
            if min(width,height)<128 or max(width,height)>4096 or width*height>12_000_000 \
                    or frames>120 or width*height*frames>64_000_000:
                raise ValueError
            out=BytesIO()
            if frames==1:
                _white_frame(source).save(out,"JPEG",quality=88)
                result_mime="image/jpeg"
            else:
                if mime not in ("image/gif","image/webp"):
                    raise ValueError
                images,times=[],[]
                loop=source.info.get("loop",0)
                for frame in ImageSequence.Iterator(source):
                    images.append(_white_frame(frame))
                    # Keep timings, but avoid pathological zero-duration animation.
                    times.append(max(20,min(10000,int(frame.info.get("duration",100)))))
                images[0].save(out,"WEBP",save_all=True,append_images=images[1:],duration=times,
                               loop=max(0,min(65535,int(loop))),quality=82,method=4)
                result_mime="image/webp"
            data=out.getvalue()
            if not data or len(data)>MAX_BYTES:
                raise ValueError
            return data,result_mime
    except (ValueError,OSError,SyntaxError,Image.DecompressionBombError) as exc:
        raise HTTPException(422,"图片无效或超限：5 MiB、128–4096 像素，动图最多120帧且总像素不超过6400万") from exc
    finally:
        library_images.IMAGE_WORK.release()


def _url(row):
    return f"/ui/public-exercise-image/{row['public_exercise_id']}?v={int(row['updated_at'].timestamp()*1000)}"


def publish(conn, exercise, data, mime, expected_digest, actor):
    """Only an explicit admin confirmation publishes globally, atomically with revision history."""
    if mime not in ("image/jpeg","image/webp","image/gif"):
        raise HTTPException(422,"不支持的发布格式")
    old_override=conn.execute("""SELECT image_bytes,media_type FROM public_exercise_image
                       WHERE public_exercise_id=%s FOR UPDATE""",(exercise["id"],)).fetchone()
    old,old_mime=current(conn,exercise,True)
    if fingerprint(old,old_mime)!=expected_digest:
        raise HTTPException(409,"公共原图已更新，请刷新并重新确认")
    if old is not None:
        conn.execute("""INSERT INTO public_exercise_image_revision(public_exercise_id,image_bytes,media_type,actor_owner_id)
                        VALUES (%s,%s,%s,%s)""",(exercise["id"],old,old_mime,actor))
    if old_override:
        saved=conn.execute("""UPDATE public_exercise_image SET image_bytes=%s,media_type=%s,updated_at=now()
                               WHERE public_exercise_id=%s RETURNING public_exercise_id,updated_at""",
                           (data,mime,exercise["id"])).fetchone()
    else:
        saved=conn.execute("""INSERT INTO public_exercise_image(public_exercise_id,image_bytes,media_type)
                        VALUES (%s,%s,%s) ON CONFLICT DO NOTHING RETURNING public_exercise_id,updated_at""",
                           (exercise["id"],data,mime)).fetchone()
        if not saved:
            raise HTTPException(409,"公共原图有并发更新，请刷新")
    return _url(saved)


@router.get("/{exercise_id}/image")
def info(exercise_id:int,user=Depends(require_admin)):
    with connection() as conn:
        exercise=get_exercise(conn,exercise_id)
        raw,mime=current(conn,exercise)
        return {"ok":True,"digest":fingerprint(raw,mime),"mediaType":mime,"hasImage":raw is not None}


@router.post("/{exercise_id}/image")
def upload(exercise_id:int,body:dict,user=Depends(require_admin)):
    expected=body.get("expectedDigest")
    if not isinstance(expected,str) or not re.fullmatch(r"[0-9a-f]{64}",expected):
        raise HTTPException(422,"请先读取原图版本再确认替换")
    data,mime=clean_upload(body.get("image"))
    with connection() as conn:
        exercise=get_exercise(conn,exercise_id,True)
        return {"ok":True,"image":publish(conn,exercise,data,mime,expected,user["owner_id"]),"mediaType":mime}
