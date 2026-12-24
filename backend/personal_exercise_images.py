"""Private owner-scoped personal exercise image revisions; never public."""
import re
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from .auth import require_user
from .db import connection
from .public_exercise_images import fingerprint, reference_jpeg, clean_upload

router=APIRouter(prefix="/api/personal/exercises")

def writable(user=Depends(require_user)):
    if user.get("read_only"):
        raise HTTPException(403,"只读连接不能修改个人动作图片")
    return user

def get_exercise(conn, owner, exercise_id, lock=False):
    row=conn.execute("""SELECT id,name,owner_id FROM exercise WHERE owner_id=%s AND id=%s
          AND archived=0 AND public_exercise_id IS NULL AND reference_imported=0
          AND merged_into_id IS NULL""" + (" FOR UPDATE" if lock else ""), (owner,exercise_id)).fetchone()
    if not row:
        raise HTTPException(404,"没有有效的本人个人动作")
    return row

def current(conn, item):
    row=conn.execute("SELECT image_bytes,media_type FROM personal_exercise_image WHERE owner_id=%s AND exercise_id=%s",
        (item["owner_id"],item["id"])).fetchone()
    if row:
        return bytes(row["image_bytes"]),row["media_type"]
    legacy=conn.execute("SELECT jpeg FROM library_image WHERE owner_id=%s AND kind='exercise' AND item_key=%s",
        (item["owner_id"],item["name"])).fetchone()
    return (bytes(legacy["jpeg"]),"image/jpeg") if legacy else (None,None)

def _url(id,updated):
    return f"/api/personal/exercises/{id}/image/content?v={int(updated.timestamp()*1000)}"

def image_index(owner):
    with connection() as conn:
        rows=conn.execute("""SELECT e.name,e.id,i.updated_at FROM personal_exercise_image i JOIN exercise e
           ON e.owner_id=i.owner_id AND e.id=i.exercise_id WHERE e.owner_id=%s AND e.archived=0
           AND e.public_exercise_id IS NULL AND e.reference_imported=0 AND e.merged_into_id IS NULL""",(owner,)).fetchall()
    return {r["name"]:_url(r["id"],r["updated_at"]) for r in rows}

def publish(conn,item,data,mime,expected_digest,actor):
    if item["owner_id"]!=actor or mime not in ("image/jpeg","image/webp","image/gif"):
        raise HTTPException(403,"个人图片只能由本人保存")
    item=get_exercise(conn,actor,item["id"],True)
    old,old_mime=current(conn,item)
    if fingerprint(old,old_mime)!=expected_digest:
        raise HTTPException(409,"原图已更新，请刷新后重试")
    if old is not None:
        conn.execute("""INSERT INTO personal_exercise_image_revision(owner_id,exercise_id,image_bytes,media_type)
                       VALUES (%s,%s,%s,%s)""",(actor,item["id"],old,old_mime))
    saved=conn.execute("""INSERT INTO personal_exercise_image(owner_id,exercise_id,image_bytes,media_type)
        VALUES (%s,%s,%s,%s) ON CONFLICT(owner_id,exercise_id) DO UPDATE
        SET image_bytes=EXCLUDED.image_bytes,media_type=EXCLUDED.media_type,updated_at=now()
        RETURNING updated_at""",(actor,item["id"],data,mime)).fetchone()
    return _url(item["id"],saved["updated_at"])

@router.get("/{exercise_id}/image")
def info(exercise_id:int,user=Depends(writable)):
    with connection() as conn:
        item=get_exercise(conn,user["owner_id"],exercise_id)
        raw,mime=current(conn,item)
        return {"ok":True,"digest":fingerprint(raw,mime),"mediaType":mime,"hasImage":raw is not None}

@router.get("/{exercise_id}/image/content")
def content(exercise_id:int,user=Depends(require_user)):
    with connection() as conn:
        item=get_exercise(conn,user["owner_id"],exercise_id)
        raw,mime=current(conn,item)
    if raw is None:
        raise HTTPException(404,"没有个人图片")
    return Response(raw,media_type=mime,headers={"Cache-Control":"private, no-store"})

@router.post("/{exercise_id}/image")
def upload(exercise_id:int,body:dict,user=Depends(writable)):
    expected=body.get("expectedDigest")
    if not isinstance(expected,str) or not re.fullmatch(r"[0-9a-f]{64}",expected):
        raise HTTPException(422,"请先读取原图版本")
    with connection() as conn:
        item=get_exercise(conn,user["owner_id"],exercise_id,True)
        data,mime=clean_upload(body.get("image"))
        return {"ok":True,"image":publish(conn,item,data,mime,expected,user["owner_id"]),"mediaType":mime}
