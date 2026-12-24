"""Admin-only exercise illustration jobs through the authenticated Codex device."""
import re

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import Response

from . import desktop, library_images, records, public_exercise_images as public_images
from .auth import require_user, now
from .db import connection
from .store import local_date

KIND = "exercise_image_generation"
router = APIRouter(prefix="/api/desktop/exercise-images", dependencies=[Depends(desktop.require_enabled)])


def _admin(user=Depends(require_user)):
    if user["role"] != "admin" or user.get("read_only"):
        raise HTTPException(403, "仅管理员可以生成或发布动作图片")
    return user


def _job(conn, owner, job_id, lock=False):
    result = conn.execute("""SELECT m.id,m.status,m.error,m.device_id,j.exercise_id,j.exercise_name,
             j.description,j.source_digest,j.output_jpeg,j.published_at
             FROM desktop_message m JOIN exercise_image_job j ON j.job_id=m.id
             WHERE m.id=%s AND m.owner_id=%s AND m.kind=%s""" + (" FOR UPDATE OF m,j" if lock else ""),
                          (job_id, owner, KIND)).fetchone()
    if not result:
        raise HTTPException(404, "没有这个生图任务")
    return result


def _public(job):
    return {"id":job["id"],"status":job["status"],"error":job.get("error"),
            "exerciseId":job["exercise_id"],"exerciseName":job["exercise_name"],
            "description":job["description"],"published":job["published_at"] is not None,
            "previewUrl":f"/api/desktop/exercise-images/jobs/{job['id']}/preview" if job["output_jpeg"] is not None else None}


@router.get("/devices")
def available_devices(user=Depends(_admin)):
    owner = user["owner_id"]
    with connection() as conn:
        rows = conn.execute("""SELECT d.id,d.name,d.image_generation_supported AS "imageGenerationSupported",
                  COALESCE(d.seen_at > now() - interval '20 seconds',FALSE) AND (
                    d.session_token_hash IS NULL OR EXISTS (
                      SELECT 1 FROM standalone_session s WHERE s.token_hash=d.session_token_hash
                        AND s.owner_id=d.owner_id AND s.expires_at>%s AND s.read_only=0)) AS online
                  FROM desktop_device d WHERE d.owner_id=%s ORDER BY d.name,d.id""",
                  (now(),owner)).fetchall()
        return {"ok":True,"devices":rows}


@router.get("/jobs")
def active_jobs(exerciseId: int,user=Depends(_admin)):
    owner = user["owner_id"]
    with connection() as conn:
        public_images.get_exercise(conn,exerciseId)
        rows = conn.execute("""SELECT DISTINCT m.device_id FROM desktop_message m
            JOIN exercise_image_job j ON j.job_id=m.id WHERE m.owner_id=%s AND j.exercise_id=%s
            AND m.status IN ('pending','running','draft')""", (owner,exerciseId)).fetchall()
        for row in rows:
            desktop.expire(conn,row["device_id"])
        latest = conn.execute("""SELECT m.id FROM desktop_message m JOIN exercise_image_job j ON j.job_id=m.id
             WHERE m.owner_id=%s AND j.exercise_id=%s AND m.status IN ('pending','running','draft')
             ORDER BY m.created_at DESC LIMIT 1""",(owner,exerciseId)).fetchone()
        return {"ok":True,"job":_public(_job(conn,owner,latest["id"])) if latest else None}


@router.post("/jobs")
def create(body: dict, user=Depends(_admin)):
    owner = user["owner_id"]
    device_id, exercise_id, description, request_id = (body.get(k) for k in
        ("deviceId", "exerciseId", "description", "requestId"))
    if description is None:
        description = ""
    if (not isinstance(device_id,str) or not re.fullmatch(r"[a-f0-9]{32}", device_id)
        or type(exercise_id) is not int or exercise_id < 1 or not isinstance(description,str)
        or len(description) > 1000 or not isinstance(request_id,str)
        or not re.fullmatch(r"[a-zA-Z0-9_-]{16,64}", request_id)):
        raise HTTPException(422, "请检查设备、动作、描述和请求编号")
    description = description.strip()
    job_id = desktop.identity()
    with connection() as conn:
        conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s,0))",
                    ("desktop-message:" + owner + ":" + request_id,))
        previous = conn.execute("SELECT id,kind FROM desktop_message WHERE owner_id=%s AND client_request_id=%s",
                               (owner,request_id)).fetchone()
        if previous:
            if previous["kind"] != KIND:
                raise HTTPException(409, "请求编号已用于其他消息")
            job = _job(conn,owner,previous["id"])
            if job["exercise_id"] != exercise_id or job["description"] != description:
                raise HTTPException(409, "请求编号与原任务不一致")
            return {"ok":True, **_public(job), "replayed":True}
        exercise = public_images.get_exercise(conn,exercise_id)
        row = conn.execute("""SELECT d.image_generation_supported,
              d.seen_at > now() - interval '20 seconds' AND (
                  d.session_token_hash IS NULL OR EXISTS (SELECT 1 FROM standalone_session s
                    WHERE s.token_hash=d.session_token_hash AND s.owner_id=d.owner_id AND
                          s.expires_at>%s AND s.read_only=0)) AS online
              FROM desktop_device d WHERE d.id=%s AND d.owner_id=%s FOR UPDATE OF d""",
                           (now(),device_id,owner)).fetchone()
        if not row or not row["online"]:
            raise HTTPException(409, "连接器离线，请先连接 Windows 上的 Codex")
        if not row["image_generation_supported"]:
            raise HTTPException(409, "当前 Windows 连接器不支持生图，请升级客户端后重连")
        desktop.expire(conn,device_id)
        if conn.execute("""SELECT 1 FROM desktop_message WHERE device_id=%s
                             AND status IN ('pending','running')""",(device_id,)).fetchone():
            raise HTTPException(409, "连接器正在处理上一项任务")
        conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s,0))",
                     ("public-image-job/" + owner + "/" + str(exercise_id),))
        if conn.execute("""SELECT 1 FROM desktop_message m JOIN exercise_image_job j ON j.job_id=m.id
                   WHERE m.owner_id=%s AND j.exercise_id=%s AND m.status IN ('pending','running','draft')""",
                   (owner,exercise_id)).fetchone():
            raise HTTPException(409,"已有该动作生图任务，请先查看或放弃")
        original,original_mime = public_images.current(conn,exercise)
        reference = public_images.reference_jpeg(original,original_mime)
        conn.execute("""INSERT INTO desktop_message(id,owner_id,device_id,kind,date,text,image,status,auto_save,client_request_id)
            VALUES (%s,%s,%s,%s,%s,%s,%s,'pending',false,%s)""",
            (job_id,owner,device_id,KIND,local_date(),"动作库 AI 生图",reference,request_id))
        conn.execute("""INSERT INTO exercise_image_job(job_id,exercise_id,exercise_name,description,source_digest)
                        VALUES (%s,%s,%s,%s,%s)""",
                     (job_id,exercise_id,exercise["name"],description,public_images.fingerprint(original,original_mime)))
        return {"ok":True,**_public(_job(conn,owner,job_id)),"replayed":False}


@router.get("/jobs/{job_id}")
def state(job_id: str,user=Depends(_admin)):
    with connection() as conn:
        job = _job(conn,user["owner_id"],job_id)
        desktop.expire(conn,job["device_id"])
        return {"ok":True,**_public(_job(conn,user["owner_id"],job_id))}


@router.get("/jobs/{job_id}/preview")
def preview(job_id: str,user=Depends(_admin)):
    with connection() as conn:
        job = _job(conn,user["owner_id"],job_id)
        if job["output_jpeg"] is None:
            raise HTTPException(404,"生图尚未完成")
        return Response(bytes(job["output_jpeg"]),media_type="image/jpeg",headers={"Cache-Control":"private, no-store"})


@router.post("/jobs/{job_id}/cancel")
def cancel(job_id: str,user=Depends(_admin)):
    with connection() as conn:
        job = _job(conn,user["owner_id"],job_id,True)
        if job["status"] not in ("pending","running","draft","cancelled"):
            raise HTTPException(409,"任务已结束")
        conn.execute("UPDATE desktop_message SET status='cancelled',image=NULL WHERE id=%s",(job_id,))
        conn.execute("UPDATE exercise_image_job SET output_jpeg=NULL WHERE job_id=%s",(job_id,))
    return {"ok":True}


@router.post("/results/{job_id}")
def result(job_id: str,body: dict,request: Request):
    with connection() as conn:
        row = desktop.device(conn,request)
        owner = row["owner_id"]
        job = _job(conn,owner,job_id,True)
        if job["device_id"] != row["id"]:
            raise HTTPException(404,"不是这台设备的生图任务")
        admin = conn.execute("SELECT role FROM standalone_user WHERE owner_id=%s AND active=1",
                             (owner,)).fetchone()
        if not admin or admin["role"] != "admin":
            raise HTTPException(403,"管理员权限已失效")
        desktop.expire(conn,row["id"])
        job = _job(conn,owner,job_id,True)
        if job["status"] == "cancelled":
            return {"ok":True,"cancelled":True}
        if job["status"] in ("draft","done"):
            return {"ok":True,**_public(job)}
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
            conn.execute("UPDATE exercise_image_job SET output_jpeg=%s WHERE job_id=%s",(jpeg,job_id))
            conn.execute("UPDATE desktop_message SET status='draft',image=NULL,error=NULL WHERE id=%s",(job_id,))
        return {"ok":True,**_public(_job(conn,owner,job_id))}


@router.post("/jobs/{job_id}/publish")
def publish(job_id: str,user=Depends(_admin)):
    owner = user["owner_id"]
    with connection() as conn:
        job = _job(conn,owner,job_id,True)
        if job["published_at"] is not None:
            return {"ok":True,**_public(job)}
        if job["status"] != "draft" or job["output_jpeg"] is None:
            raise HTTPException(409,"没有待确认的生图结果")
        desktop.expire(conn,job["device_id"])
        job = _job(conn,owner,job_id,True)
        if job["status"] != "draft" or job["output_jpeg"] is None:
            raise HTTPException(409,"生图预览已过期")
        exercise=public_images.get_exercise(conn,job["exercise_id"],True)
        if exercise["name"] != job["exercise_name"]:
            raise HTTPException(409,"公共动作名称已修改，请重新生图")
        public_images.publish(conn,exercise,bytes(job["output_jpeg"]),"image/jpeg",job["source_digest"],owner)
        conn.execute("UPDATE exercise_image_job SET published_at=now() WHERE job_id=%s",(job_id,))
        conn.execute("UPDATE desktop_message SET status='done' WHERE id=%s",(job_id,))
        return {"ok":True,**_public(_job(conn,owner,job_id))}
