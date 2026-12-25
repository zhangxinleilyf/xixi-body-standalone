"""Account-scoped device pairing and desktop recording drafts."""

import base64
import hashlib
import json
import os
import re
import secrets
from io import BytesIO
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from PIL import Image, ImageOps
from psycopg.types.json import Jsonb
from pydantic import ValidationError

from . import mcp, records, desktop_progress
from .auth import require_user, token as browser_token, digest as browser_digest, now
from .db import connection

def enabled():
    return os.environ.get("BODY_DESKTOP_RECORDING_ENABLED") == "1"


def member_request(request):
    """Member browser features are separate from desktop connector availability."""
    if request is None or request.headers.get("authorization"):
        return False
    path=request.scope["path"]
    if not (path in ("/api/desktop/state", "/api/desktop/messages") or
            path.startswith(("/api/desktop/messages/","/api/desktop/exercise-images/",
                             "/api/desktop/food-images/","/api/desktop/reviews/"))):
        return False
    if "/results/" in path:
        return False
    from . import member_ai
    try:
        owner=require_user(request)["owner_id"]
        if member_ai.get_mode(owner)=="member":
            return True
        match=re.search(r"/(?:messages|jobs)/([a-f0-9]{32})(?:/|$)",path)
        if match:
            from .member_jobs import is_member_device
            with connection() as conn:
                job=conn.execute("SELECT device_id FROM desktop_message WHERE owner_id=%s AND id=%s",(owner,match.group(1))).fetchone()
                return bool(job and is_member_device(job["device_id"]))
        return False
    except HTTPException:
        return False


def require_enabled(request: Request = None):
    if not enabled() and not member_request(request):
        raise HTTPException(404, "AI 记录未启用")


router = APIRouter(prefix="/api/desktop", dependencies=[Depends(require_enabled)])
KINDS = ("meals", "workouts", "water", "body", "profile", "image")
MCP_WRITES = {"profile": "update_body_profile", "image": "add_library_image"}


def digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def identity():
    return uuid4().hex


def expire(db, device_id):
    from .member_jobs import is_member_device
    expired = [] if is_member_device(device_id) else db.execute(
        """UPDATE desktop_message SET status='error', image=NULL, error='电脑连接超时，请重新发送'
           WHERE device_id=%s AND (
             (status='pending' AND created_at < now() - interval '20 seconds') OR
             (status='running' AND started_at < now() - CASE WHEN kind IN ('exercise_image_generation','food_image_generation') THEN interval '8 minutes' ELSE interval '3 minutes' END)
           ) RETURNING id""", (device_id,),
    ).fetchall()
    for row in expired:
        desktop_progress.clear(row["id"])
    db.execute(
        """UPDATE desktop_message SET status='error',draft=NULL,error='补图草稿已过期'
           WHERE device_id=%s AND kind='image' AND status='draft'
           AND created_at < now() - interval '24 hours'""", (device_id,),
    )


    db.execute("""UPDATE desktop_message SET status='error',error='生图预览已过期'
                  WHERE device_id=%s AND kind IN ('exercise_image_generation','food_image_generation') AND status='draft'
                  AND created_at < now() - interval '24 hours'""",(device_id,))
    for table in ('exercise_image_job','food_image_job'):
        db.execute(f"""UPDATE {table} j SET output_jpeg=NULL FROM desktop_message m
                      WHERE m.id=j.job_id AND m.device_id=%s AND m.status='error'
                        AND j.published_at IS NULL AND j.output_jpeg IS NOT NULL""",(device_id,))

    db.execute("""UPDATE assessment_review_job j SET payload=NULL FROM desktop_message m WHERE m.id=j.job_id AND m.device_id=%s AND m.status IN ('error','cancelled') AND j.payload IS NOT NULL""",(device_id,))


def device(db, request):
    header = request.headers.get("authorization", "")
    if not header.startswith("Bearer ") or len(header) > 128:
        raise HTTPException(401, "需要设备凭据")
    row = db.execute(
        """SELECT d.* FROM desktop_device d JOIN standalone_user u USING(owner_id)
           WHERE d.token_hash=%s AND u.active=1 AND (
             d.session_token_hash IS NULL OR EXISTS (
               SELECT 1 FROM standalone_session s WHERE s.token_hash=d.session_token_hash
                 AND s.owner_id=d.owner_id AND s.expires_at>%s AND s.read_only=0
             )
           ) FOR UPDATE OF d""",
        (digest(header[7:]), now()),
    ).fetchone()
    if not row:
        raise HTTPException(401, "设备未配对或已解绑")
    return row


@router.post("/connect")
def connect_device(body: dict, request: Request, user=Depends(require_user)):
    """Authorize using the existing LoopBody browser session, never a QR code."""
    name, previous = body.get("name"), body.get("previousToken")
    if not records.text(name, 80):
        raise HTTPException(422, "请填写设备名称")
    session_value = browser_token(request)
    if not session_value:
        raise HTTPException(401, "请在 Windows 版 LoopBody 登录账号")
    session_hash = browser_digest(session_value)
    token = secrets.token_urlsafe(32)
    with connection() as db:
        valid = db.execute("""SELECT 1 FROM standalone_session
                              WHERE owner_id=%s AND token_hash=%s AND expires_at>%s AND read_only=0""",
                           (user["owner_id"], session_hash, now())).fetchone()
        if not valid:
            raise HTTPException(401, "当前登录已失效")
        row = None
        if isinstance(previous, str) and re.fullmatch(r"[A-Za-z0-9_-]{43,128}", previous):
            row = db.execute(
                "SELECT id FROM desktop_device WHERE owner_id=%s AND token_hash=%s FOR UPDATE",
                (user["owner_id"], digest(previous)),
            ).fetchone()
        if row:
            device_id = row["id"]
            desktop_progress.clear_device(device_id)
            db.execute("UPDATE desktop_device SET name=%s,token_hash=%s,session_token_hash=%s,seen_at=NULL,image_generation_supported=FALSE,food_image_generation_supported=FALSE,review_supported=FALSE,review_provider=NULL,review_model=NULL WHERE id=%s",
                       (name.strip(), digest(token), session_hash, device_id))
            db.execute("""UPDATE desktop_message SET status='error',image=NULL,error='电脑重新连接'
                          WHERE device_id=%s AND status IN ('pending','running')""", (device_id,))
        else:
            device_id = identity()
            db.execute("INSERT INTO desktop_device(id,owner_id,name,token_hash,session_token_hash) VALUES(%s,%s,%s,%s,%s)",
                       (device_id, user["owner_id"], name.strip(), digest(token), session_hash))
    return {"ok": True, "deviceId": device_id, "token": token}


@router.post("/connection/check")
def connection_check(body: dict, request: Request, user=Depends(require_user)):
    token = body.get("deviceToken")
    if not isinstance(token, str) or not re.fullmatch(r"[A-Za-z0-9_-]{43,128}", token):
        raise HTTPException(401, "设备授权已失效")
    with connection() as db:
        cookie = browser_token(request)
        row = db.execute("""SELECT id FROM desktop_device WHERE owner_id=%s AND token_hash=%s
                            AND session_token_hash=%s""",
                         (user["owner_id"], digest(token), browser_digest(cookie or ""))).fetchone()
        if not row:
            raise HTTPException(401, "当前账号与连接器不一致，请重新连接")
    return {"ok": True, "deviceId": row["id"]}


@router.post("/pair/start")
def pair_start(body: dict):
    name = body.get("name")
    if not records.text(name, 80):
        raise HTTPException(422, "请填写设备名称")
    code = secrets.token_hex(5).upper()
    secret = secrets.token_urlsafe(32)
    with connection() as db:
        db.execute("SELECT pg_advisory_xact_lock(775310002)")
        db.execute("DELETE FROM desktop_pair WHERE expires_at <= now()")
        if db.execute("SELECT count(*) AS n FROM desktop_pair").fetchone()["n"] >= 200:
            raise HTTPException(429, "配对请求过多，请稍后再试")
        db.execute(
            """INSERT INTO desktop_pair(code,name,secret_hash,expires_at)
               VALUES(%s,%s,%s,now() + interval '5 minutes')""",
            (code, name.strip(), digest(secret)),
        )
    return {"code": code, "secret": secret}


def pair(db, body):
    code = body.get("code")
    if not isinstance(code, str) or not re.fullmatch("[0-9A-Fa-f]{10}", code):
        raise HTTPException(422, "配对码应为 10 位")
    row = db.execute(
        "SELECT * FROM desktop_pair WHERE code=%s AND expires_at>now() FOR UPDATE",
        (code.upper(),),
    ).fetchone()
    if not row:
        raise HTTPException(404, "配对码无效或已过期")
    return row


@router.post("/pair/confirm")
def pair_confirm(body: dict, user=Depends(require_user)):
    with connection() as db:
        row = pair(db, body)
        if row["device_id"]:
            raise HTTPException(409, "此配对码已使用")
        device_id = identity()
        db.execute("INSERT INTO desktop_device(id,owner_id,name,token_hash) VALUES(%s,%s,%s,%s)",
                   (device_id, user["owner_id"], row["name"], row["secret_hash"]))
        db.execute("UPDATE desktop_pair SET device_id=%s WHERE code=%s", (device_id, row["code"]))
    return {"ok": True, "deviceId": device_id}


@router.get("/pair/{code}")
def pair_preview(code: str, user=Depends(require_user)):
    with connection() as db:
        row = pair(db, {"code": code})
        if row["device_id"]:
            raise HTTPException(409, "此配对码已使用")
    return {"ok": True, "name": row["name"]}


@router.get("/profile")
def current_profile(user=Depends(require_user)):
    return mcp.tool_service(user["owner_id"], "get_body_profile", None, {})


@router.get("/missing-images")
def missing_images(library: str, query: str = "", user=Depends(require_user)):
    if library not in ("food", "exercise") or len(query) > 120:
        raise HTTPException(422, "请检查配图类别和名称")
    return mcp.tool_service(user["owner_id"], "list_missing_images", None, {
        "library": library, "query": query, "offset": 0, "limit": 30,
    })


@router.post("/pair/claim")
def pair_claim(body: dict):
    secret = body.get("secret")
    if not records.text(secret, 64):
        raise HTTPException(401, "无效设备凭据")
    with connection() as db:
        row = pair(db, body)
        if not secrets.compare_digest(row["secret_hash"], digest(secret)):
            raise HTTPException(401, "无效设备凭据")
        if not row["device_id"]:
            return {"pending": True}
    return {"deviceId": row["device_id"], "token": secret}


@router.get("/state")
def state(user=Depends(require_user)):
    from . import member_jobs, member_ai
    owner = user["owner_id"]
    mode=member_ai.get_mode(owner)
    with connection() as db:
        devices = db.execute(
            """SELECT d.id,d.name,d.image_generation_supported AS "imageGenerationSupported",d.food_image_generation_supported AS "foodImageGenerationSupported",COALESCE(d.seen_at > now() - interval '20 seconds', FALSE) AND (
                 d.session_token_hash IS NULL OR EXISTS (SELECT 1 FROM standalone_session s
                   WHERE s.token_hash=d.session_token_hash AND s.owner_id=d.owner_id
                     AND s.expires_at>%s AND s.read_only=0)) AS online
               FROM desktop_device d WHERE d.owner_id=%s ORDER BY d.name,d.id""", (now(), owner),
        ).fetchall()
        for row in devices:
            expire(db, row["id"])
        if mode=="member":
            devices=[member_jobs.virtual_device(owner,"chat")]
        expire(db,member_jobs.device_id(owner))
        messages = db.execute(
            """SELECT id,device_id,auto_save,kind,date,text,status,reply,error,draft,receipt,member_provider,member_model,
                      EXISTS (SELECT 1 FROM desktop_message_photo p WHERE p.message_id=desktop_message.id) AS "hasImage"
               FROM desktop_message WHERE owner_id=%s AND kind NOT IN ('exercise_image_generation','food_image_generation','assessment_review') ORDER BY created_at DESC,id DESC LIMIT 50""",
            (owner,),
        ).fetchall()
    for message in messages:
        if member_jobs.is_member_device(message["device_id"]):
            message["mode"]="member"
            message["memberActions"]=member_jobs.public_draft(message) if message["status"]=="draft" else None
            message["draft"]=None
        else:
            message.pop("member_provider",None)
            message.pop("member_model",None)
        if message["status"] == "running":
            live = desktop_progress.get(message["id"], owner)
            if live:
                message["reply"] = live["reply"]
                message["liveProgress"] = live["events"]
    return {"ok": True, **({"mode":"member"} if mode=="member" else {}),"devices": devices, "messages": list(reversed(messages))}


@router.get("/messages/{job_id}/photo")
def message_photo(job_id: str, user=Depends(require_user)):
    """Serve only the signed-in owner's sanitized photo; never cache shared data."""
    with connection() as db:
        photo = db.execute(
            """SELECT p.jpeg FROM desktop_message_photo p JOIN desktop_message m ON m.id=p.message_id
               WHERE p.message_id=%s AND m.owner_id=%s AND m.kind NOT IN ('exercise_image_generation','food_image_generation','assessment_review')""",
            (job_id, user["owner_id"]),
        ).fetchone()
    if not photo:
        raise HTTPException(404, "照片不存在")
    return Response(content=bytes(photo["jpeg"]), media_type="image/jpeg",
                    headers={"Cache-Control": "private, no-store"})


@router.delete("/devices/{device_id}")
def revoke(device_id: str, user=Depends(require_user)):
    from .member_jobs import is_member_device
    owner = user["owner_id"]
    if is_member_device(device_id):
        raise HTTPException(403,"会员 AI 不是本机设备，请在 AI 配置中管理")
    with connection() as db:
        deleted = db.execute("DELETE FROM desktop_device WHERE id=%s AND owner_id=%s RETURNING id", (device_id, owner)).fetchone()
        if deleted:
            desktop_progress.clear_device(device_id)
        db.execute(
            """UPDATE desktop_message SET status='error',image=NULL,error='设备已解绑'
               WHERE device_id=%s AND owner_id=%s AND status IN ('pending','running')""",
            (device_id, owner),
        )
    return {"ok": True}


def validated_image(image):
    if image is None:
        return None
    if not isinstance(image, str) or len(image) > 8_000_000:
        raise HTTPException(422, "图片太大")
    prefix, _, content = image.partition(",")
    if prefix not in ("data:image/jpeg;base64", "data:image/png;base64", "data:image/webp;base64"):
        raise HTTPException(422, "仅支持 JPEG、PNG 或 WebP")
    try:
        data = base64.b64decode(content, validate=True)
    except ValueError:
        raise HTTPException(422, "无效图片") from None
    valid = {
        "data:image/jpeg;base64": data.startswith(b"\xff\xd8\xff"),
        "data:image/png;base64": data.startswith(b"\x89PNG\r\n\x1a\n"),
        "data:image/webp;base64": data.startswith(b"RIFF") and data[8:12] == b"WEBP",
    }
    if not valid[prefix]:
        raise HTTPException(422, "无效图片")
    try:
        with Image.open(BytesIO(data), formats=("JPEG", "PNG", "WEBP")) as source:
            if source.width * source.height > 12_000_000 or getattr(source, "is_animated", False):
                raise ValueError
            cleaned = ImageOps.exif_transpose(source)
            cleaned.thumbnail((1200, 1200))
            target = BytesIO()
            cleaned.convert("RGB").save(target, "JPEG", quality=85)
    except (ValueError, OSError, SyntaxError, Image.DecompressionBombError):
        raise HTTPException(422, "无效图片或像素过大") from None
    return "data:image/jpeg;base64," + base64.b64encode(target.getvalue()).decode("ascii")


@router.post("/messages")
def send(body: dict, user=Depends(require_user)):
    owner = user["owner_id"]
    device_id, kind, text, date = (body.get(key) for key in ("deviceId", "kind", "text", "date"))
    auto_save = body.get("autoSave") is True
    allowed_kinds = (*KINDS, "auto") if auto_save else KINDS
    if not records.text(device_id, 32) or kind not in allowed_kinds or not records.valid_date(date):
        raise HTTPException(422, "请检查设备、日期和记录类型")
    image = validated_image(body.get("image"))
    if not records.bounded_text(text, 4000) or not (image or (text or "").strip()):
        raise HTTPException(422, "请填写文字或选择图片")
    request_id = body.get("requestId")
    if request_id is not None and (
        not isinstance(request_id, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{16,64}", request_id)
    ):
        raise HTTPException(422, "消息编号无效")
    job_id = identity()
    with connection() as db:
        if request_id is not None:
            db.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))",
                       ("desktop-message:" + owner + ":" + request_id,))
            previous = db.execute(
                "SELECT id,status FROM desktop_message WHERE owner_id=%s AND client_request_id=%s",
                (owner, request_id),
            ).fetchone()
            if previous:
                return {"ok": True, **previous}
        from . import member_jobs
        mode=member_jobs.assert_mode(owner,"chat")
        member=mode=="member"
        if member:
            if device_id!=member_jobs.device_id(owner):
                raise HTTPException(409,"AI 服务已切换，请刷新后重试")
            db.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s,0))",("member-chat:"+owner,))
        else:
            if member_jobs.is_member_device(device_id):
                raise HTTPException(409,"AI 服务已切换，请刷新后重试")
            require_enabled()
            row = db.execute(
                """SELECT d.seen_at > now() - interval '20 seconds' AND (
                     d.session_token_hash IS NULL OR EXISTS (SELECT 1 FROM standalone_session s
                       WHERE s.token_hash=d.session_token_hash AND s.owner_id=d.owner_id
                         AND s.expires_at>%s AND s.read_only=0)) AS online FROM desktop_device d
                   WHERE d.id=%s AND d.owner_id=%s FOR UPDATE OF d""", (now(), device_id, owner),
            ).fetchone()
            if not row or not row["online"]:
                raise HTTPException(409, "电脑离线，请上线后重试")
        expire(db, device_id)
        if db.execute("SELECT 1 FROM desktop_message WHERE device_id=%s AND owner_id=%s AND status IN ('pending','running') AND kind NOT IN ('exercise_image_generation','food_image_generation','assessment_review')",
                      (device_id,owner)).fetchone():
            raise HTTPException(409, "会员 AI 正在处理上一条消息" if member else "电脑正在处理上一条消息")
        if not member and db.execute("SELECT 1 FROM desktop_message WHERE device_id=%s AND status IN ('pending','running')",(device_id,)).fetchone():
            raise HTTPException(409,"电脑正在处理上一项任务")
        db.execute(
            """INSERT INTO desktop_message(id,owner_id,device_id,kind,date,text,image,status,auto_save,client_request_id)
               VALUES(%s,%s,%s,%s,%s,%s,%s,'pending',%s,%s)""",
            (job_id, owner, device_id, kind, date, text or "", image, auto_save, request_id),
        )
        if image and auto_save:
            db.execute("INSERT INTO desktop_message_photo(message_id,jpeg) VALUES(%s,%s)",
                       (job_id, base64.b64decode(image.split(",", 1)[1], validate=True)))
    return {"ok": True, "id": job_id, "status": "pending"}


@router.post("/messages/{job_id}/cancel")
def cancel_message(job_id: str, user=Depends(require_user)):
    with connection() as db:
        row = db.execute(
            """UPDATE desktop_message SET status='cancelled',image=NULL,draft=NULL
               WHERE id=%s AND owner_id=%s AND auto_save AND receipt IS NULL
               AND (status IN ('pending','running','cancelled') OR (status='draft' AND device_id LIKE 'm-%%'))
               RETURNING id""", (job_id, user["owner_id"]),
        ).fetchone()
        if not row:
            raise HTTPException(409, "消息已结束，请查看最新回执")
        desktop_progress.clear(job_id)
    return {"ok": True}


@router.post("/poll")
def poll(request: Request, body: dict | None = None):
    with connection() as db:
        row = device(db, request)
        device_id = row["id"]
        image_generation_supported = bool(body and body.get("imageGenerationSupported") is True)
        food_image_generation_supported = image_generation_supported and bool(body and body.get("foodImageGenerationSupported") is True)
        review_provider=(body or {}).get("reviewProvider")
        review_model=(body or {}).get("reviewModel")
        review_supported=bool((body or {}).get("reviewSupported") is True and review_provider in ("official","local") and isinstance(review_model,str) and 0<len(review_model)<=120)
        db.execute("UPDATE desktop_device SET seen_at=now(),image_generation_supported=%s,food_image_generation_supported=%s,review_supported=%s,review_provider=%s,review_model=%s WHERE id=%s",
                   (image_generation_supported,food_image_generation_supported,review_supported,review_provider if review_supported else None,review_model if review_supported else None,device_id))
        expire(db, device_id)
        if body and body.get("busy") is True:
            if isinstance(body.get("jobId"), str):
                running = db.execute(
                    "SELECT kind FROM desktop_message WHERE id=%s AND device_id=%s AND status='running'",
                    (body["jobId"], device_id),
                ).fetchone()
                stage=body.get('imageStage')
                if (running and running['kind'] in ('exercise_image_generation','food_image_generation')
                        and stage in ('preparing','generating','finalizing','uploading')):
                    db.execute("UPDATE desktop_message SET image_stage=%s WHERE id=%s AND device_id=%s AND status='running'",
                               (stage,body['jobId'],device_id))
                return {"job": None, "cancelled": not running}
            return {"job": None}
        job = db.execute(
            """SELECT id,kind,date,text,image,auto_save FROM desktop_message WHERE device_id=%s AND status='pending'
               AND (kind<>'exercise_image_generation' OR %s)
               AND (kind<>'food_image_generation' OR %s)
               AND (kind<>'assessment_review' OR %s)
               ORDER BY created_at LIMIT 1 FOR UPDATE""", (device_id,image_generation_supported,food_image_generation_supported,review_supported),
        ).fetchone()
        if job:
            if job["kind"] == "assessment_review":
                params=db.execute("SELECT payload,provider,model FROM assessment_review_job WHERE job_id=%s",(job["id"],)).fetchone()
                if not params or params["provider"]!=review_provider or params["model"]!=review_model:
                    db.execute("UPDATE desktop_message SET status='error',error='模型已变化，请重新生成' WHERE id=%s",(job["id"],))
                    return {"job":None}
                job["review"]=params
                job["history"]=[]
                db.execute("UPDATE desktop_message SET status='running',started_at=now() WHERE id=%s",(job["id"],))
                return {"job":job}
            if job["kind"] in ('exercise_image_generation','food_image_generation'):
                food = job["kind"] == 'food_image_generation'
                sql = ('SELECT food_name AS name,description FROM food_image_job WHERE job_id=%s' if food else
                       'SELECT exercise_name AS name,description FROM exercise_image_job WHERE job_id=%s')
                params = db.execute(sql, (job["id"],)).fetchone()
                if not params:
                    db.execute("UPDATE desktop_message SET status='error',image=NULL,error='生图任务信息缺失' WHERE id=%s",(job["id"],))
                    return {"job":None}
                job["imageGeneration"] = dict(params)
                job["history"] = []
                db.execute("UPDATE desktop_message SET status='running',started_at=now(),image=NULL,image_stage='preparing' WHERE id=%s",(job["id"],))
                return {"job":job}
            job["history"] = list(reversed(db.execute(
                """SELECT text,reply,kind,date,receipt IS NOT NULL AS saved FROM desktop_message
                   WHERE owner_id=%s AND id<>%s AND status='done' AND kind NOT IN ('exercise_image_generation','food_image_generation','assessment_review')
                   ORDER BY created_at DESC,id DESC LIMIT 6""",
                (row["owner_id"], job["id"]),
            ).fetchall()))
            db.execute("UPDATE desktop_message SET status='running',started_at=now(),image=CASE WHEN auto_save THEN image ELSE NULL END WHERE id=%s",
                       (job["id"],))
    return {"job": job}


@router.post("/offline")
def offline(request: Request):
    with connection() as db:
        device_id = device(db, request)["id"]
        db.execute("UPDATE desktop_device SET seen_at=NULL,image_generation_supported=FALSE,food_image_generation_supported=FALSE,review_supported=FALSE,review_provider=NULL,review_model=NULL WHERE id=%s", (device_id,))
        desktop_progress.clear_device(device_id)
        db.execute(
            """UPDATE desktop_message SET status='error',image=NULL,error='电脑已离线'
               WHERE device_id=%s AND status IN ('pending','running')""", (device_id,),
        )
    return {"ok": True}


def valid_draft(kind, draft):
    if not isinstance(draft, dict) or not records.valid_date(draft.get("date")):
        return False
    if kind in MCP_WRITES:
        try:
            return bool(mcp_payload(kind, draft))
        except ValidationError:
            return False
    return records.bounded_text(draft.get("note"), 1000) and records.valid_record(kind, draft)


def mcp_payload(kind, draft):
    model, _, _ = mcp.TOOLS[MCP_WRITES[kind]]
    fields = {key: value for key, value in draft.items() if key != "date"}
    return model.model_validate(fields).model_dump(mode="json", exclude_none=True)


def save_record(owner, kind, job_id, draft):
    if kind in MCP_WRITES:
        value = mcp.tool_service(owner, MCP_WRITES[kind], kind, mcp_payload(kind, draft))
        return {"ok": True, "kind": kind, "date": draft["date"], "result": value}
    _, receipt = records.record(owner, kind, "desktop-" + job_id, draft)
    return receipt


def saved_reply(receipt, reply):
    lines = [f"已保存到 {receipt['date']}。"]
    if receipt["kind"] == "meals":
        result = receipt["result"]
        ids = set(result["ids"])
        units = {"g": "克", "ml": "毫升", "serving": "份"}
        items = [
            item for meal in result["day"]["meals"].values() for item in meal["items"]
            if item["id"] in ids
        ]
        if items:
            names = "、".join(f"{item['food_name']} {item['amount']:g} {units.get(item['unit'], item['unit'])}"
                            for item in items)
            kcal = sum(item["kcal"] or 0 for item in items)
            lines.append(f"{names}。本次入账约 {kcal:g} 千卡。")
            if result["unknown"]:
                lines.append("部分食物缺少营养数据，可以在饮食记录中补充。")
    elif reply:
        lines.append(reply)
    return "\n".join(lines)


@router.post("/progress/{job_id}")
def progress(job_id: str, body: dict, request: Request):
    reply, events, seq = body.get("reply", ""), body.get("events", []), body.get("sequence")
    if not isinstance(reply, str) or not records.bounded_text(reply, 6000):
        raise HTTPException(422, "回复太长")
    if (not isinstance(events, list) or len(events) > 24 or
        any(not isinstance(event, dict) or event.get("kind") not in ("step", "summary", "tool") or
            not isinstance(event.get("text"), str) or len(event["text"]) > 1200 for event in events) or
        (seq is not None and (type(seq) is not int or not 0 <= seq <= 1000000))):
        raise HTTPException(422, "进度格式无效")
    with connection() as db:
        row = device(db, request)
        running = db.execute("""SELECT id FROM desktop_message WHERE id=%s AND device_id=%s
                                AND owner_id=%s AND status='running' AND auto_save FOR UPDATE""",
                             (job_id, row["id"], row["owner_id"])).fetchone()
        if running:
            desktop_progress.update(job_id, row["id"], row["owner_id"], reply,
                                     [{"kind": event["kind"], "text": event["text"]} for event in events], seq)
    return {"ok": True}


@router.post("/results/{job_id}")
def result(job_id: str, body: dict, request: Request):
    with connection() as db:
        row = device(db, request)
        expire(db, row["id"])
        job = db.execute(
            """SELECT * FROM desktop_message WHERE id=%s AND device_id=%s
               AND owner_id=%s FOR UPDATE""",
            (job_id, row["id"], row["owner_id"]),
        ).fetchone()
        if not job:
            raise HTTPException(409, "记录已结束")
        if job["kind"] in ('exercise_image_generation','food_image_generation','assessment_review'):
            raise HTTPException(409, "请使用专用生图结果接口")
        if job["status"] == "cancelled":
            return {"ok": True, "cancelled": True, "receipt": None}
        if job["auto_save"] and job["status"] == "done":
            return {"ok": True, "receipt": job["receipt"]}
        if job["status"] != "running":
            raise HTTPException(409, "记录已结束")
        reply, draft, error = (body.get(key) for key in ("reply", "draft", "error"))
        if not records.bounded_text(reply, 6000) or not records.bounded_text(error, 500):
            raise HTTPException(422, "回复太长")
        kind = body.get("kind") if job["kind"] == "auto" and draft is not None else job["kind"]
        if not error and draft is not None and (kind not in KINDS or not valid_draft(kind, draft)):
            error = "Codex 返回的草稿格式无效"
        desktop_progress.clear(job_id)
        if job["auto_save"] and body.get("viaMcp") is True:
            if draft is not None:
                raise HTTPException(422, "MCP 会话不得重复提交草稿")
            receipt = job["receipt"]
            if receipt:
                reply = reply or "操作已保存，请查看记录。"
                if error:
                    reply += "\n部分回复未完成，已保存的操作不会撤销。"
                error = None
            db.execute("""UPDATE desktop_message SET status=%s,reply=%s,error=%s,image=NULL WHERE id=%s""",
                       ("error" if error else "done", None if error else reply, error, job_id))
            return {"ok": True, "receipt": receipt}
        if job["auto_save"]:
            receipt = None
            if not error and draft is not None:
                try:
                    with connection():
                        receipt = save_record(row["owner_id"], kind, job_id, draft)
                        if kind == "image" and not receipt["result"]["added"]:
                            raise HTTPException(409, "该条目已有配图")
                except HTTPException as exc:
                    error = str(exc.detail)[:500]
                    receipt = None
                else:
                    reply = saved_reply(receipt, reply)
            elif not error:
                reply = "本条未入账。" + (f"\n{reply}" if reply else "")
            db.execute(
                """UPDATE desktop_message SET kind=%s,date=%s,status=%s,reply=%s,error=%s,receipt=%s,image=NULL
                   WHERE id=%s""",
                (kind if receipt else job["kind"], receipt["date"] if receipt else job["date"],
                 "error" if error else "done", None if error else reply, error,
                 Jsonb(receipt) if receipt else None, job_id),
            )
            return {"ok": True, "receipt": receipt}
        status = "error" if error else "draft" if draft is not None else "done"
        if status == "draft":
            db.execute(
                """UPDATE desktop_message SET status='error',draft=NULL,error='已有更新的草稿'
                   WHERE owner_id=%s AND device_id=%s AND kind=%s AND date=%s AND status='draft'
                   AND created_at < %s""",
                (row["owner_id"], row["id"], job["kind"], job["date"], job["created_at"]),
            )
        db.execute(
            "UPDATE desktop_message SET status=%s,reply=%s,error=%s,draft=%s WHERE id=%s",
            (status, reply, error, Jsonb(draft) if status == "draft" else None, job_id),
        )
    return {"ok": True}


@router.post("/messages/{job_id}/member-confirm")
def member_confirm(job_id: str, body: dict, user=Depends(require_user)):
    from .member_jobs import confirm_actions
    if body.get("confirmed") is not True:
        raise HTTPException(422,"请明确确认待保存操作")
    return confirm_actions(user["owner_id"],job_id)


@router.post("/messages/{job_id}/confirm")
def confirm(job_id: str, body: dict, user=Depends(require_user)):
    owner = user["owner_id"]
    draft = body.get("draft")
    with connection() as db:
        job = db.execute("SELECT * FROM desktop_message WHERE id=%s AND owner_id=%s FOR UPDATE",
                         (job_id, owner)).fetchone()
        from .member_jobs import is_member_device
        if not job or is_member_device(job["device_id"]) or job["status"] not in ("draft", "done") or job["draft"] is None:
            raise HTTPException(404, "未找到可确认的草稿")
        if not valid_draft(job["kind"], draft):
            raise HTTPException(422, "草稿记录内容无效")
        confirm_hash = digest(json.dumps(draft, sort_keys=True, ensure_ascii=False))
        if job["receipt"] is not None:
            if confirm_hash != job["confirm_hash"] and draft != job["draft"]:
                raise HTTPException(409, "此草稿已确认，请刷新")
            return job["receipt"]
        kind = job["kind"]
        receipt = save_record(owner, kind, job_id, draft)
        saved_draft = {key: value for key, value in draft.items() if key != "imageBase64"}
        db.execute("UPDATE desktop_message SET status='done',draft=%s,receipt=%s,confirm_hash=%s WHERE id=%s",
                   (Jsonb(saved_draft), Jsonb(receipt), confirm_hash, job_id))
    return receipt


def desktop_mcp_principal(request):
    require_enabled()
    with connection() as db:
        row = device(db, request)
        return {"owner_id": row["owner_id"], "scopes": {"read", "write"}}


def desktop_mcp_call(request, params):
    """Every tool call is scoped to the device's running auto-save message."""
    job_id = request.query_params.get("job")
    if not isinstance(job_id, str) or not re.fullmatch(r"[a-f0-9]{32}", job_id):
        return mcp.reply_error("需要有效的 AI 记录会话")
    with connection() as db:
        row = device(db, request)
        expire(db, row["id"])
        job = db.execute("""SELECT * FROM desktop_message
                            WHERE id=%s AND device_id=%s AND owner_id=%s AND auto_save
                            AND status='running' FOR UPDATE""",
                         (job_id, row["id"], row["owner_id"])).fetchone()
        if not job:
            return mcp.reply_error("会话已经结束或取消，请重新发送消息")
        name = params.get("name")
        definition = mcp.TOOLS.get(name) if isinstance(name, str) else None
        if not definition:
            return mcp.reply_error("未知工具")
        args = params.get("arguments", {})
        if not isinstance(args, dict):
            return mcp.reply_error("工具参数无效")
        if name == "add_library_image" and not args.get("imageBase64"):
            encoded = (job["image"] or "").partition(",")[2]
            if not encoded or len(encoded) > 1398104:
                return mcp.reply_error("请在本条消息上传不超过 1 MiB 的图片")
            args = {**args, "imageBase64": encoded}
        if name=="submit_feedback" and args.get("useMessageImage") and not args.get("screenshots"):
            from .member_jobs import feedback_image
            if not job["image"]:
                return mcp.reply_error("本条消息没有截图")
            try: args={**args,"screenshots":[feedback_image(job["image"])]}
            except (HTTPException,ValueError): return mcp.reply_error("截图过大或不可读取")
        # Stable per-message key even if the model supplies a different requestId on retry.
        if "requestId" in args:
            canonical = json.dumps({k: v for k, v in args.items() if k != "requestId"},
                                   sort_keys=True, ensure_ascii=False)
            request_id=("desktop-"+job_id+"-"+digest(name+canonical)[:32] if name=="submit_feedback"
                        else "desktop:" + job_id + ":" + digest(name + canonical)[:32])
            args = {**args, "requestId": request_id}
        if name in ("delete_personal_exercise", "delete_personal_food"):
            from .personal_catalog_delete import apply
            try:
                data = definition[0].model_validate(args).model_dump(mode="json")
                result = mcp.reply_result(apply(row["owner_id"], "exercise" if name.endswith("exercise") else "food",
                                                data, desktop_job=job))
            except ValidationError:
                return mcp.reply_error("工具参数无效")
            except HTTPException as exc:
                return mcp.reply_error(str(exc.detail))
        else:
            result = mcp.run_tool(row["owner_id"], {"read", "write"}, {"name": name, "arguments": args})
        if name == "preview_personal_catalog_delete" and not result.get("isError"):
            from .personal_catalog_delete import bind_desktop_preview
            result = mcp.reply_result(bind_desktop_preview(db,row["owner_id"],job_id,result["structuredContent"]))
        if definition[1] and not result.get("isError"):
            value = result.get("structuredContent", {})
            if name in ("replace_workout_exercise", "delete_personal_exercise", "delete_personal_food") and not value.get("changed"):
                return result
            if name in ("add_library_image", "add_public_library_image", "add_food", "add_exercise") and not value.get("added"):
                return result
            receipt = job["receipt"] or {"kind": definition[1], "date": value.get("date") or job["date"], "tools": []}
            if name not in receipt["tools"]:
                receipt["tools"].append(name)
            db.execute("UPDATE desktop_message SET receipt=%s WHERE id=%s", (Jsonb(receipt), job_id))
        return result
