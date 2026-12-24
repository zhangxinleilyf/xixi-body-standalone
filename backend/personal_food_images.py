"""Private owner-scoped personal food image revisions; never public."""
import re
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from .auth import require_user
from .db import connection
from .api import food_key
from .public_exercise_images import fingerprint, reference_jpeg, clean_upload

router=APIRouter(prefix="/api/personal/foods")

def writable(user=Depends(require_user)):
    if user.get("read_only"):
        raise HTTPException(403,"只读连接不能修改个人食物图片")
    return user

def get_food(conn, owner, food_id, lock=False):
    if isinstance(food_id,str):
        if not re.fullmatch(r"personal:[1-9][0-9]{0,18}",food_id):
            raise HTTPException(404,"没有有效的本人个人食物")
        food_id=int(food_id.split(":")[1])
    if type(food_id) is not int or not 0<food_id<2**63:
        raise HTTPException(404,"没有有效的本人个人食物")
    row=conn.execute("""SELECT id,name,owner_id FROM food WHERE owner_id=%s AND id=%s
          AND archived=0 AND (source='custom' OR source LIKE 'custom:%%')""" + (" FOR UPDATE" if lock else ""), (owner,food_id)).fetchone()
    if not row:
        raise HTTPException(404,"没有有效的本人个人食物")
    return {**row,"food_id":row["id"],"id":"personal:"+str(row["id"])}

def current(conn, item):
    row=conn.execute("SELECT image_bytes,media_type FROM personal_food_image WHERE owner_id=%s AND food_id=%s",
        (item["owner_id"],item["food_id"])).fetchone()
    if row:
        return bytes(row["image_bytes"]),row["media_type"]
    legacy=conn.execute("SELECT jpeg FROM library_image WHERE owner_id=%s AND kind='food' AND item_key=%s",
        (item["owner_id"],food_key(item["name"]))).fetchone()
    return (bytes(legacy["jpeg"]),"image/jpeg") if legacy else (None,None)

def _url(id,updated):
    return f"/api/personal/foods/{id}/image/content?v={int(updated.timestamp()*1000)}"

def image_index(owner):
    with connection() as conn:
        rows=conn.execute("""SELECT e.id,i.updated_at FROM personal_food_image i JOIN food e
           ON e.owner_id=i.owner_id AND e.id=i.food_id WHERE e.owner_id=%s AND e.archived=0
           AND (e.source='custom' OR e.source LIKE 'custom:%%')""",(owner,)).fetchall()
    return {r["id"]:_url(r["id"],r["updated_at"]) for r in rows}

def publish(conn,item,data,mime,expected_digest,actor):
    if item["owner_id"]!=actor or mime not in ("image/jpeg","image/webp","image/gif"):
        raise HTTPException(403,"个人图片只能由本人保存")
    item=get_food(conn,actor,item["id"],True)
    old,old_mime=current(conn,item)
    if fingerprint(old,old_mime)!=expected_digest:
        raise HTTPException(409,"原图已更新，请刷新后重试")
    if old is not None:
        conn.execute("""INSERT INTO personal_food_image_revision(owner_id,food_id,image_bytes,media_type)
                       VALUES (%s,%s,%s,%s)""",(actor,item["food_id"],old,old_mime))
    saved=conn.execute("""INSERT INTO personal_food_image(owner_id,food_id,image_bytes,media_type)
        VALUES (%s,%s,%s,%s) ON CONFLICT(owner_id,food_id) DO UPDATE
        SET image_bytes=EXCLUDED.image_bytes,media_type=EXCLUDED.media_type,updated_at=now()
        RETURNING updated_at""",(actor,item["food_id"],data,mime)).fetchone()
    return _url(item["food_id"],saved["updated_at"])

@router.get("/{food_id}/image")
def info(food_id:int,user=Depends(writable)):
    with connection() as conn:
        item=get_food(conn,user["owner_id"],food_id)
        raw,mime=current(conn,item)
        return {"ok":True,"digest":fingerprint(raw,mime),"mediaType":mime,"hasImage":raw is not None}

@router.get("/{food_id}/image/content")
def content(food_id:int,user=Depends(require_user)):
    with connection() as conn:
        item=get_food(conn,user["owner_id"],food_id)
        raw,mime=current(conn,item)
    if raw is None:
        raise HTTPException(404,"没有个人图片")
    return Response(raw,media_type=mime,headers={"Cache-Control":"private, no-store"})

@router.post("/{food_id}/image")
def upload(food_id:int,body:dict,user=Depends(writable)):
    expected=body.get("expectedDigest")
    if not isinstance(expected,str) or not re.fullmatch(r"[0-9a-f]{64}",expected):
        raise HTTPException(422,"请先读取原图版本")
    with connection() as conn:
        item=get_food(conn,user["owner_id"],food_id,True)
        data,mime=clean_upload(body.get("image"))
        return {"ok":True,"image":publish(conn,item,data,mime,expected,user["owner_id"]),"mediaType":mime}
