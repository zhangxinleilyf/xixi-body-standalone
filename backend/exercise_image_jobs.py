"""Admin-only shared illustration jobs through the authenticated Codex device."""
import re
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import Response

from . import desktop, library_images, records, public_exercise_images, public_food_images, personal_exercise_images, personal_food_images
from .auth import require_user, now
from .db import connection
from .store import local_date

# All SQL identifiers below are allowlisted constants, never request input.
Library = Literal["exercise","food"]
def spec(library):
    if library == "exercise":
        return ("exercise_image_generation","exercise_image_job","exercise_id","exercise_name",
                "image_generation_supported",public_exercise_images,public_exercise_images.get_exercise,"动作")
    if library == "food":
        return ("food_image_generation","food_image_job","food_key","food_name",
                "food_image_generation_supported",public_food_images,public_food_images.get_food,"食物")
    raise HTTPException(404,"未知图片库")

router = APIRouter()
jobs = APIRouter(prefix="/api/desktop/{library}-images", dependencies=[Depends(desktop.require_enabled)])


def _admin(user=Depends(require_user)):
    if user["role"] != "admin" or user.get("read_only"):
        raise HTTPException(403, "仅管理员可以生成或发布公共配图")
    return user


def _permission(library, scope, user):
    if scope not in ("public","personal"):
        raise HTTPException(422,"无效的图片库范围")
    if user.get("read_only") or (scope=="public" and user["role"]!="admin"):
        raise HTTPException(403,"没有该图片库的修改权限")
    return user

def _scope(library):
    return "j.scope"

def _item(library,scope,conn,owner,item_id,lock=False):
    if scope=="personal":
        return (personal_exercise_images.get_exercise if library=="exercise" else personal_food_images.get_food)(conn,owner,item_id,lock)
    return spec(library)[6](conn,item_id,lock)

def _images(library,scope):
    return (personal_exercise_images if library=="exercise" else personal_food_images) if scope=="personal" else spec(library)[5]

def _job(conn, library, owner, job_id, lock=False, scope=None):
    kind,table,key_field,name_field,*_ = spec(library)
    result = conn.execute(f"""SELECT m.id,m.status,m.error,m.device_id,m.image_stage,
             EXTRACT(EPOCH FROM (now()-COALESCE(m.started_at,m.created_at))) AS elapsed,
             j.{key_field} AS item_id,j.{name_field} AS item_name,
             j.description,j.source_digest,j.output_jpeg,j.published_at,{_scope(library)} AS scope
             FROM desktop_message m JOIN {table} j ON j.job_id=m.id
             WHERE m.id=%s AND m.owner_id=%s AND m.kind=%s""" + (" FOR UPDATE OF m,j" if lock else ""),
                          (job_id, owner, kind)).fetchone()
    if not result or (scope is not None and result["scope"] != scope):
        raise HTTPException(404, "没有这个生图任务")
    return result


def _public(library,job):
    return {"scope":job["scope"],"id":job["id"],"status":job["status"],"error":job.get("error"),
            **({"exerciseId":job["item_id"],"exerciseName":job["item_name"]} if library=="exercise"
              else {"foodKey":job["item_id"],"foodName":job["item_name"]}),
            "description":job["description"],"published":job["published_at"] is not None,
            "stage":job["image_stage"],"elapsedSeconds":max(0,int(job["elapsed"] or 0)),
            "previewUrl":f"/api/desktop/{library}-images/jobs/{job['id']}/preview" + ("?scope=personal" if job["scope"]=="personal" else "") if job["output_jpeg"] is not None else None}


@jobs.get("/devices")
def available_devices(library: Library,scope: str="public",user=Depends(require_user)):
    _permission(library,scope,user)
    capability = spec(library)[4]
    owner = user["owner_id"]
    with connection() as conn:
        rows = conn.execute(f"""SELECT d.id,d.name,d.{capability} AS "imageGenerationSupported",
                  COALESCE(d.seen_at > now() - interval '20 seconds',FALSE) AND (
                    d.session_token_hash IS NULL OR EXISTS (
                      SELECT 1 FROM standalone_session s WHERE s.token_hash=d.session_token_hash
                        AND s.owner_id=d.owner_id AND s.expires_at>%s AND s.read_only=0)) AS online
                  FROM desktop_device d WHERE d.owner_id=%s ORDER BY d.name,d.id""",
                  (now(),owner)).fetchall()
        return {"ok":True,"devices":rows}


@jobs.get("/jobs")
def active_jobs(library: Library,exerciseId: int | None = None,foodKey: str | None = None,scope: str="public",user=Depends(require_user)):
    _permission(library,scope,user)
    _,table,key_field,_,_,_,get_item,_ = spec(library)
    item_id = exerciseId if library=="exercise" else foodKey
    owner = user["owner_id"]
    with connection() as conn:
        _item(library,scope,conn,owner,item_id)
        rows = conn.execute(f"""SELECT DISTINCT m.device_id FROM desktop_message m
            JOIN {table} j ON j.job_id=m.id WHERE m.owner_id=%s AND j.{key_field}=%s
            AND {_scope(library)}=%s AND m.status IN ('pending','running','draft')""", (owner,item_id,scope)).fetchall()
        for row in rows:
            desktop.expire(conn,row["device_id"])
        latest = conn.execute(f"""SELECT m.id FROM desktop_message m JOIN {table} j ON j.job_id=m.id
             WHERE m.owner_id=%s AND j.{key_field}=%s AND {_scope(library)}=%s AND m.status IN ('pending','running','draft')
             ORDER BY m.created_at DESC LIMIT 1""",(owner,item_id,scope)).fetchone()
        return {"ok":True,"job":_public(library,_job(conn,library,owner,latest["id"])) if latest else None}


@jobs.post("/jobs")
def create(library: Library,body: dict, user=Depends(require_user)):
    scope=body.get("scope","public")
    _permission(library,scope,user)
    kind,table,key_field,name_field,capability,public_images,get_item,label = spec(library)
    owner = user["owner_id"]
    device_id, item_id, description, request_id = (body.get(k) for k in
        ("deviceId", "exerciseId" if library=="exercise" else "foodKey", "description", "requestId"))
    if description is None:
        description = ""
    if (not isinstance(device_id,str) or not re.fullmatch(r"[a-f0-9]{32}", device_id)
        or (library=="exercise" and (type(item_id) is not int or item_id < 1))
        or (library=="food" and (not isinstance(item_id,str) or not item_id or len(item_id)>256))
        or not isinstance(description,str)
        or len(description) > 1000 or not isinstance(request_id,str)
        or not re.fullmatch(r"[a-zA-Z0-9_-]{16,64}", request_id)):
        raise HTTPException(422, "请检查设备、条目、描述和请求编号")
    description = description.strip()
    job_id = desktop.identity()
    with connection() as conn:
        conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s,0))",
                    ("desktop-message:" + owner + ":" + request_id,))
        previous = conn.execute("SELECT id,kind FROM desktop_message WHERE owner_id=%s AND client_request_id=%s",
                               (owner,request_id)).fetchone()
        if previous:
            if previous["kind"] != kind:
                raise HTTPException(409, "请求编号已用于其他消息")
            job = _job(conn,library,owner,previous["id"],scope=scope)
            if job["item_id"] != item_id or job["description"] != description:
                raise HTTPException(409, "请求编号与原任务不一致")
            return {"ok":True, **_public(library,job), "replayed":True}
        item = _item(library,scope,conn,owner,item_id)
        row = conn.execute(f"""SELECT d.{capability} AS supported,
              d.seen_at > now() - interval '20 seconds' AND (
                  d.session_token_hash IS NULL OR EXISTS (SELECT 1 FROM standalone_session s
                    WHERE s.token_hash=d.session_token_hash AND s.owner_id=d.owner_id AND
                          s.expires_at>%s AND s.read_only=0)) AS online
              FROM desktop_device d WHERE d.id=%s AND d.owner_id=%s FOR UPDATE OF d""",
                           (now(),device_id,owner)).fetchone()
        if not row or not row["online"]:
            raise HTTPException(409, "连接器离线，请先连接 Windows 上的 Codex")
        if not row["supported"]:
            raise HTTPException(409, "当前连接器不支持此类生图，请升级客户端后重连")
        desktop.expire(conn,device_id)
        if conn.execute("""SELECT 1 FROM desktop_message WHERE device_id=%s
                             AND status IN ('pending','running')""",(device_id,)).fetchone():
            raise HTTPException(409, "连接器正在处理上一项任务")
        conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s,0))",
                     (scope+"-image-job/" + library + "/" + owner + "/" + str(item_id),))
        if conn.execute(f"""SELECT 1 FROM desktop_message m JOIN {table} j ON j.job_id=m.id
                   WHERE m.owner_id=%s AND j.{key_field}=%s AND {_scope(library)}=%s AND m.status IN ('pending','running','draft')""",
                   (owner,item_id,scope)).fetchone():
            raise HTTPException(409,"已有该条目的生图任务，请先查看或放弃")
        public_images=_images(library,scope)
        original,original_mime = public_images.current(conn,item)
        reference = public_images.reference_jpeg(original,original_mime)
        conn.execute("""INSERT INTO desktop_message(id,owner_id,device_id,kind,date,text,image,status,auto_save,client_request_id)
            VALUES (%s,%s,%s,%s,%s,%s,%s,'pending',false,%s)""",
            (job_id,owner,device_id,kind,local_date(),label+"库 AI 生图",reference,request_id))
        fields = (job_id,item_id,item["name"],description,public_images.fingerprint(original,original_mime))
        conn.execute(f"""INSERT INTO {table}(job_id,{key_field},{name_field},description,source_digest,scope)
                          VALUES (%s,%s,%s,%s,%s,%s)""",(*fields,scope))
        return {"ok":True,**_public(library,_job(conn,library,owner,job_id)),"replayed":False}


@jobs.get("/jobs/{job_id}")
def state(library: Library,job_id: str,scope: str="public",user=Depends(require_user)):
    _permission(library,scope,user)
    with connection() as conn:
        job = _job(conn,library,user["owner_id"],job_id,scope=scope)
        desktop.expire(conn,job["device_id"])
        return {"ok":True,**_public(library,_job(conn,library,user["owner_id"],job_id,scope=scope))}


@jobs.get("/jobs/{job_id}/preview")
def preview(library: Library,job_id: str,scope: str="public",user=Depends(require_user)):
    _permission(library,scope,user)
    with connection() as conn:
        job = _job(conn,library,user["owner_id"],job_id,scope=scope)
        if job["output_jpeg"] is None:
            raise HTTPException(404,"生图尚未完成")
        return Response(bytes(job["output_jpeg"]),media_type="image/jpeg",headers={"Cache-Control":"private, no-store"})


@jobs.post("/jobs/{job_id}/cancel")
def cancel(library: Library,job_id: str,scope: str="public",user=Depends(require_user)):
    _permission(library,scope,user)
    table=spec(library)[1]
    with connection() as conn:
        job = _job(conn,library,user["owner_id"],job_id,True,scope=scope)
        if job["status"] not in ("pending","running","draft","cancelled"):
            raise HTTPException(409,"任务已结束")
        conn.execute("UPDATE desktop_message SET status='cancelled',image=NULL WHERE id=%s",(job_id,))
        conn.execute(f"UPDATE {table} SET output_jpeg=NULL WHERE job_id=%s",(job_id,))
    return {"ok":True}


@jobs.post("/results/{job_id}")
def result(library: Library,job_id: str,body: dict,request: Request):
    table=spec(library)[1]
    with connection() as conn:
        row = desktop.device(conn,request)
        owner = row["owner_id"]
        job = _job(conn,library,owner,job_id,True)
        if job["device_id"] != row["id"]:
            raise HTTPException(404,"不是这台设备的生图任务")
        admin = conn.execute("SELECT role FROM standalone_user WHERE owner_id=%s AND active=1",
                             (owner,)).fetchone()
        if not admin or (job["scope"]=="public" and admin["role"] != "admin"):
            raise HTTPException(403,"管理员权限已失效")
        desktop.expire(conn,row["id"])
        job = _job(conn,library,owner,job_id,True)
        if job["status"] == "cancelled":
            return {"ok":True,"cancelled":True}
        if job["status"] in ("draft","done"):
            return {"ok":True,**_public(library,job)}
        if job["status"] != "running":
            raise HTTPException(409,"生图任务已结束")
        error = body.get("error")
        if error:
            if not records.bounded_text(error,500):
                raise HTTPException(422,"错误内容过长")
            conn.execute("UPDATE desktop_message SET status='error',error=%s,image=NULL WHERE id=%s",
                         (error,job_id))
        else:
            if not isinstance(body.get("image"),str):
                raise HTTPException(422,"Codex 没有返回可验证图片")
            sanitized = desktop.validated_image(body["image"])
            jpeg = library_images.clean_image(sanitized.partition(",")[2])
            conn.execute(f"UPDATE {table} SET output_jpeg=%s WHERE job_id=%s",(jpeg,job_id))
            conn.execute("UPDATE desktop_message SET status='draft',image=NULL,error=NULL WHERE id=%s",(job_id,))
        return {"ok":True,**_public(library,_job(conn,library,owner,job_id))}


@jobs.post("/jobs/{job_id}/publish")
def publish(library: Library,job_id: str,scope: str="public",user=Depends(require_user)):
    _permission(library,scope,user)
    _,table,_,_,_,public_images,get_item,label=spec(library)
    owner = user["owner_id"]
    with connection() as conn:
        job = _job(conn,library,owner,job_id,True,scope=scope)
        if job["published_at"] is not None:
            return {"ok":True,**_public(library,job)}
        if job["status"] != "draft" or job["output_jpeg"] is None:
            raise HTTPException(409,"没有待确认的生图结果")
        desktop.expire(conn,job["device_id"])
        job = _job(conn,library,owner,job_id,True,scope=scope)
        if job["status"] != "draft" or job["output_jpeg"] is None:
            raise HTTPException(409,"生图预览已过期")
        item=_item(library,scope,conn,owner,job["item_id"],True)
        public_images=_images(library,scope)
        if item["name"] != job["item_name"]:
            raise HTTPException(409,label+"名称已修改，请重新生图")
        public_images.publish(conn,item,bytes(job["output_jpeg"]),"image/jpeg",job["source_digest"],owner)
        conn.execute(f"UPDATE {table} SET published_at=now() WHERE job_id=%s",(job_id,))
        conn.execute("UPDATE desktop_message SET status='done' WHERE id=%s",(job_id,))
        return {"ok":True,**_public(library,_job(conn,library,owner,job_id))}

router.include_router(jobs)
router.include_router(personal_exercise_images.router)
router.include_router(personal_food_images.router)
