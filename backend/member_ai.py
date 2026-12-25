"""Administrator-managed member AI services, quotas and usage ledger.

The trusted system owner is the existing master account, never a username.
The database serializes reserve/settle/config operations so concurrent workers
cannot independently spend the same allowance. Secrets never appear in API views.
"""
from __future__ import annotations

import base64
import hashlib
import ipaddress
import os
import re
import time
from datetime import datetime, date, timedelta, timezone
from urllib.parse import urlsplit, urlunsplit
from uuid import uuid4

from cryptography.fernet import Fernet, InvalidToken
from fastapi import APIRouter, Depends, HTTPException, Query
from psycopg.types.json import Jsonb

from . import auth, db

router = APIRouter(prefix="/api/ai")
CST = timezone(timedelta(hours=8))
FEATURES = ("chat", "image", "review", "feedback")
USAGE_FEATURES = (*FEATURES, "test")
CAPABILITIES = frozenset({"text", "vision", "image", "tools"})
DEFAULT_LIMITS = {"calls": 30, "tokens": 100000, "images": 2, "concurrency": 1}
LIMIT_MAX = {"calls": 1000000, "tokens": 10**12, "images": 100000, "concurrency": 100}
PROVIDER_LIMITS = {"calls": None, "tokens": None, "images": None, "period": "month"}
VENDORS = {
    "openai": "https://api.openai.com/v1",
    "deepseek": "https://api.deepseek.com/v1",
    "qwen": "https://dashscope.aliyuncs.com/compatible-mode/v1",
    "doubao": "https://ark.cn-beijing.volces.com/api/v3",
    "zhipu": "https://open.bigmodel.cn/api/paas/v4",
    "gemini": "https://generativelanguage.googleapis.com/v1beta",
    "siliconflow": "https://api.siliconflow.cn/v1",
    "custom": "",
}
ID_RE = re.compile(r"^[A-Za-z0-9_.:-]{1,80}$")
LEASE_MS = 15 * 60 * 1000
FREE_FEEDBACK_DAILY_LIMIT = 10

SCHEMA = """
CREATE TABLE IF NOT EXISTS member_ai_account (
 owner_id TEXT PRIMARY KEY REFERENCES standalone_user(owner_id) ON DELETE CASCADE,
 mode TEXT NOT NULL DEFAULT 'codex' CHECK(mode IN ('codex','member')),
 active BOOLEAN NOT NULL DEFAULT FALSE,
 limits JSONB NOT NULL DEFAULT '{"calls":30,"tokens":100000,"images":2,"concurrency":1}',
 updated_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS member_ai_application (
 id TEXT PRIMARY KEY,
 owner_id TEXT NOT NULL REFERENCES standalone_user(owner_id) ON DELETE CASCADE,
 reason TEXT NOT NULL DEFAULT '',
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
 created_at BIGINT NOT NULL,
 reviewed_at BIGINT,
 reviewed_by TEXT,
 decision_reason TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX IF NOT EXISTS member_ai_one_pending_application
 ON member_ai_application(owner_id) WHERE status='pending';
CREATE TABLE IF NOT EXISTS member_ai_provider (
 id TEXT PRIMARY KEY,
 vendor TEXT NOT NULL,
 name TEXT NOT NULL,
 base_url TEXT NOT NULL,
 key_cipher BYTEA NOT NULL,
 models JSONB NOT NULL,
 limits JSONB NOT NULL,
 enabled BOOLEAN NOT NULL DEFAULT TRUE,
 cooldown_until BIGINT NOT NULL DEFAULT 0,
 cooldown_reason TEXT NOT NULL DEFAULT '',
 updated_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS member_ai_routing (
 id INTEGER PRIMARY KEY CHECK(id=1),
 global_order JSONB NOT NULL DEFAULT '[]',
 overrides JSONB NOT NULL DEFAULT '{}'
);
INSERT INTO member_ai_routing(id) VALUES(1) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS member_ai_usage (
 id TEXT PRIMARY KEY,
 owner_id TEXT NOT NULL,
 username TEXT NOT NULL,
 display_name TEXT NOT NULL,
 provider_id TEXT NOT NULL,
 provider_name TEXT NOT NULL,
 vendor TEXT NOT NULL,
 model_id TEXT NOT NULL,
 feature TEXT NOT NULL CHECK(feature IN ('chat','image','review','feedback','test')),
 system BOOLEAN NOT NULL DEFAULT FALSE,
 operation_id TEXT,
 created_at BIGINT NOT NULL,
 expires_at BIGINT NOT NULL,
 settled_at BIGINT,
 status TEXT NOT NULL DEFAULT 'reserved' CHECK(status IN ('reserved','success','failure')),
 estimated_tokens BIGINT NOT NULL DEFAULT 0 CHECK(estimated_tokens >= 0),
 estimated_images INTEGER NOT NULL DEFAULT 0 CHECK(estimated_images >= 0),
 input_tokens BIGINT CHECK(input_tokens >= 0),
 output_tokens BIGINT CHECK(output_tokens >= 0),
 images INTEGER CHECK(images >= 0),
 error_code TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS member_ai_usage_owner_time ON member_ai_usage(owner_id,created_at);
CREATE INDEX IF NOT EXISTS member_ai_usage_provider_time ON member_ai_usage(provider_id,created_at);
CREATE INDEX IF NOT EXISTS member_ai_usage_active ON member_ai_usage(owner_id,expires_at)
 WHERE status='reserved';
"""

def init_db():
    with db.connection() as conn:
        _lock(conn)
        conn.execute(SCHEMA)
        conn.execute("""DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='member_ai_usage'::regclass AND conname='member_ai_usage_feature_check' AND pg_get_constraintdef(oid) NOT LIKE '%test%') THEN ALTER TABLE member_ai_usage DROP CONSTRAINT member_ai_usage_feature_check; ALTER TABLE member_ai_usage ADD CONSTRAINT member_ai_usage_feature_check CHECK(feature IN ('chat','image','review','feedback','test')); END IF; END $$;""")

def now():
    return time.time_ns() // 1_000_000

def _lock(conn):
    conn.execute("SELECT pg_advisory_xact_lock(775310006)")

def _start(period="day", stamp=None):
    current = datetime.fromtimestamp((now() if stamp is None else stamp) / 1000, CST).date()
    if period == "month":
        current = current.replace(day=1)
    return int(datetime.combine(current, datetime.min.time(), CST).timestamp() * 1000)

def is_superadmin(user):
    return bool(user and user.get("owner_id") == "master" and user.get("role") == "admin")

def _superadmin(user=Depends(auth.require_user)):
    if not is_superadmin(user) or user.get("read_only"):
        raise HTTPException(403, "仅超级管理员可管理会员 AI")
    return user

def _analytics_admin(user=Depends(auth.require_user)):
    if user.get("role") != "admin":
        raise HTTPException(403, "仅管理员可查看 AI 统计")
    return user

def _cipher():
    # Dedicated key when supplied; otherwise purpose-separated derivation from
    # existing deployment secrets, never from a database row or username.
    value = os.getenv("BODY_MEMBER_AI_KEY")
    if value:
        try:
            return Fernet(value.encode("ascii"))
        except (ValueError, UnicodeError) as exc:
            raise HTTPException(503, "会员 AI 加密密钥配置无效") from exc
    value = os.getenv("BODY_TOTP_KEY") or os.getenv("BODY_PASSWORD")
    if not value or len(value) < 24:
        raise HTTPException(503, "请配置 BODY_MEMBER_AI_KEY 后再启用供应商")
    key = hashlib.sha256(b"loopbody:member-ai:v1\x00" + value.encode("utf-8")).digest()
    return Fernet(base64.urlsafe_b64encode(key))

def _seal(value):
    return _cipher().encrypt(value.encode("utf-8"))

def _open(value):
    try:
        return _cipher().decrypt(bytes(value)).decode("utf-8")
    except (InvalidToken, ValueError, UnicodeError) as exc:
        raise HTTPException(503, "供应商密钥解密失败，请重新配置") from exc

def _bounded_text(value, label, maximum=128, minimum=0, strip=True):
    if not isinstance(value, str):
        raise HTTPException(422, f"{label}格式无效")
    result = value.strip() if strip else value
    if not minimum <= len(result) <= maximum or any(ord(char) < 32 or ord(char) == 127 for char in result):
        raise HTTPException(422, f"{label}长度或格式无效")
    return result

def _id(value, label="编号"):
    if not isinstance(value, str) or not ID_RE.fullmatch(value):
        raise HTTPException(422, f"{label}格式无效")
    return value

def _integer(value, label, maximum, minimum=0, optional=False):
    if value is None and optional:
        return None
    if type(value) is not int or not minimum <= value <= maximum:
        raise HTTPException(422, f"{label}格式无效")
    return value

def _bool(value, label):
    if type(value) is not bool:
        raise HTTPException(422, f"{label}格式无效")
    return value

def _limits(values=None, *, provider=False, existing=None):
    defaults = PROVIDER_LIMITS if provider else DEFAULT_LIMITS
    if values is None:
        values = {}
    if not isinstance(values, dict) or set(values) - set(defaults):
        raise HTTPException(422, "额度字段无效")
    result = {**defaults, **(existing or {}), **values}
    for k in defaults:
        if k == "period":
            if result[k] not in ("day", "month"):
                raise HTTPException(422, "供应商额度周期无效")
        else:
            result[k] = _integer(result[k], k, 2 if k == "images" and not provider else LIMIT_MAX[k], optional=provider, minimum=0)
    return result

def _models(values):
    if not isinstance(values, list) or not values or len(values) > 40:
        raise HTTPException(422, "至少设置一个模型，最多 40 个")
    result = []
    used = set()
    for value in values:
        if not isinstance(value, dict):
            raise HTTPException(422, "模型格式无效")
        model_id = _bounded_text(value.get("id"), "模型名称", 200, 1)
        if model_id in used:
            raise HTTPException(422, "模型名称重复")
        used.add(model_id)
        caps = value.get("capabilities")
        if not isinstance(caps, list) or not caps or not all(type(c) is str and c in CAPABILITIES for c in caps):
            raise HTTPException(422, "模型能力无效")
        # Tool & vision requests also require text inference.
        if ("vision" in caps or "tools" in caps) and "text" not in caps:
            raise HTTPException(422, "图片理解和工具调用模型须具备文本能力")
        max_context = _integer(value.get("maxContext", 128000), "上下文大小", 4_000_000, 256)
        max_output = _integer(value.get("maxOutput", 4096), "输出上限", 131072, 1)
        if max_output >= max_context:
            raise HTTPException(422, "输出上限必须小于上下文大小")
        result.append({"id": model_id, "capabilities": list(dict.fromkeys(caps)), "maxContext": max_context,
                       "maxOutput": max_output, "enabled": _bool(value.get("enabled", True), "模型状态")})
    return result

def validate_endpoint(value):
    """Strict HTTPS URL syntax and public-literal checks.

    Transport MUST re-resolve host, reject private/link-local targets and
    redirects at every request. DNS validation alone here cannot prevent a
    rebinding attack.
    """
    try:
        raw = _bounded_text(value, "API 地址", 512, 1)
        parsed = urlsplit(raw)
        host = parsed.hostname
        if parsed.scheme != "https" or not host or parsed.username or parsed.password or parsed.query or parsed.fragment:
            raise ValueError
        if parsed.port is not None and not 1 <= parsed.port <= 65535:
            raise ValueError
        if "\\" in raw or "%" in parsed.netloc or any(c.isspace() for c in raw):
            raise ValueError
        host = host.rstrip(".").lower()
        try:
            address = ipaddress.ip_address(host)
        except ValueError:
            if (not re.fullmatch(r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}", host)
                    or host.endswith((".local", ".localhost", ".internal", ".home.arpa", ".lan"))):
                raise ValueError
        else:
            if not address.is_global or address.is_multicast or address.is_unspecified or address.is_reserved:
                raise ValueError
        # Avoid path traversal or URL confusion when gateway appends endpoints.
        if any(part in (".", "..") for part in parsed.path.split("/")) or "%" in parsed.path:
            raise ValueError
        return urlunsplit(("https", parsed.netloc, parsed.path.rstrip("/"), "", ""))
    except (ValueError, TypeError):
        raise HTTPException(422, "API 地址须为有效的公开 HTTPS 地址") from None

def _provider_public(row):
    return {"id": row["id"], "vendor": row["vendor"], "name": row["name"], "baseUrl": row["base_url"],
            "keyMasked": "••••••••" if row["key_cipher"] else "", "models": row["models"], "limits": row["limits"],
            "enabled": row["enabled"], "cooldownUntil": row["cooldown_until"], "cooldownReason": row["cooldown_reason"],
            "updatedAt": row["updated_at"]}

def _account(conn, owner):
    row = conn.execute("SELECT * FROM member_ai_account WHERE owner_id=%s", (owner,)).fetchone()
    if row:
        return {**row, "limits": {**row["limits"], "images": min(2, row["limits"].get("images",2))}}
    return {"owner_id": owner, "mode": "codex", "active": False, "limits": DEFAULT_LIMITS, "updated_at": None}

def get_mode(owner):
    with db.connection() as conn:
        return _account(conn, owner)["mode"]

def _application_view(row):
    if row is None:
        return None
    return {"id": row["id"], "ownerId": row["owner_id"], "status": row["status"], "reason": row["reason"],
            "createdAt": row["created_at"], "reviewedAt": row["reviewed_at"], "decisionReason": row["decision_reason"],
            **({"username": row["username"], "displayName": row["display_name"]} if "username" in row else {})}


# Quota accounting retains reservations when upstream usage is unknown. UI
# reports only the actual values and marks unknown fields separately.
_quota_sql = """
SELECT count(*) AS calls,
 COALESCE(sum(CASE WHEN status='reserved' OR input_tokens IS NULL OR output_tokens IS NULL
  THEN greatest(estimated_tokens,COALESCE(input_tokens,0)+COALESCE(output_tokens,0))
  ELSE input_tokens+output_tokens END),0) AS tokens,
 COALESCE(sum(CASE WHEN status='reserved' OR images IS NULL THEN estimated_images ELSE images END),0) AS images,
 sum(input_tokens) AS input_tokens,sum(output_tokens) AS output_tokens,
 count(*) FILTER (WHERE status='reserved' AND expires_at>%s) AS running,
 count(*) FILTER (WHERE (status<>'reserved' OR expires_at<=%s) AND (input_tokens IS NULL OR output_tokens IS NULL)) AS unknown_tokens,
 count(*) FILTER (WHERE (status<>'reserved' OR expires_at<=%s) AND images IS NULL) AS unknown_images
 FROM member_ai_usage
"""

def _quota(conn, clause, params=(), stamp=None):
    stamp = now() if stamp is None else stamp
    row = conn.execute(_quota_sql+" WHERE "+clause, (stamp, stamp, stamp, *params)).fetchone()
    return {"calls": int(row["calls"]), "tokens": int(row["tokens"]), "images": int(row["images"]),
            "inputTokens": int(row["input_tokens"]) if row["input_tokens"] is not None else (None if row["calls"] else 0),
            "outputTokens": int(row["output_tokens"]) if row["output_tokens"] is not None else (None if row["calls"] else 0),
            "running": int(row["running"]), "unknownTokens": int(row["unknown_tokens"]), "unknownImages": int(row["unknown_images"])}

def _member_quota(conn, owner, stamp=None):
    stamp = now() if stamp is None else stamp
    used = _quota(conn, "owner_id=%s AND NOT system AND created_at>=%s", (owner, _start(stamp=stamp)), stamp)
    # Concurrency does not reset at midnight.
    used["running"] = conn.execute("""
      SELECT count(*) AS count FROM member_ai_usage WHERE owner_id=%s AND NOT system
      AND status='reserved' AND expires_at>%s""", (owner, stamp)).fetchone()["count"]
    return used

def _entitlement(conn, owner, account=None):
    account = account or _account(conn, owner)
    return {"active": account["active"], "limits": {**account["limits"], "images": min(2, account["limits"].get("images",2))}, "used": _member_quota(conn, owner)}

def _routing(conn):
    row = conn.execute("SELECT global_order,overrides FROM member_ai_routing WHERE id=1").fetchone()
    return {"global": row["global_order"], "overrides": row["overrides"]} if row else {"global": [], "overrides": {}}

def _requirements(feature, required=()):
    if feature not in FEATURES:
        raise HTTPException(422, "AI 功能无效")
    if isinstance(required, str) or not all(c in CAPABILITIES for c in required):
        raise HTTPException(422, "AI 模型能力无效")
    return set(required) | ({"image"} if feature == "image" else {"text"})

def _eligible(conn, feature, required=(), *, ignore_cooldown=False):
    required = _requirements(feature, required)
    routing = _routing(conn)
    order = routing["overrides"].get(feature, routing["global"])
    rows = conn.execute("SELECT * FROM member_ai_provider WHERE enabled").fetchall()
    providers = {row["id"]: row for row in rows}
    result = []
    stamp = now()
    for pid in order:
        row = providers.get(pid)
        if not row or (not ignore_cooldown and row["cooldown_until"] > stamp):
            continue
        for model in row["models"]:
            if model.get("enabled", True) and required.issubset(model["capabilities"]):
                result.append((row, model))
    return result

def _check_owner(conn, owner, feature, system, *, require_mode=False):
    if feature not in FEATURES or (system and feature != "feedback"):
        raise HTTPException(422, "AI 功能无效")
    user = conn.execute("SELECT owner_id,username,display_name,active FROM standalone_user WHERE owner_id=%s",
                        (owner,)).fetchone()
    if not user or not user["active"]:
        raise HTTPException(403, "账号不可用")
    if not system:
        account = _account(conn, owner)
        if not account["active"]:
            raise HTTPException(403, "会员 AI 未开通或已停用")
        if require_mode and account["mode"] != "member":
            raise HTTPException(409, "当前 AI 模式不是会员 AI")
    return user

def _candidate(row, model, secret=None):
    secret = _open(row["key_cipher"]) if secret is None else secret
    return {"id": row["id"], "providerId": row["id"], "provider_id": row["id"], "vendor": row["vendor"],
            "name": row["name"], "baseUrl": row["base_url"], "base_url": row["base_url"], "apiKey": secret,
            "api_key": secret, "model": model["id"], "modelId": model["id"], "model_id": model["id"],
            "capabilities": model["capabilities"], "maxOutput": model["maxOutput"], "maxContext": model["maxContext"]}

def candidates(owner, feature, required=(), *, system=False):
    """Server-internal candidates only; never pass this response to browser."""
    with db.connection() as conn:
        _check_owner(conn, owner, feature, system)
        result = []
        for row, model in _eligible(conn, feature, required):
            try:
                result.append(_candidate(row, model))
            except HTTPException:
                # Invalid/rotated encryption key: other configured providers may work.
                continue
        return result

def assert_member_access(owner, feature):
    with db.connection() as conn:
        _check_owner(conn, owner, feature, False, require_mode=True)
        required = {"tools"} if feature == "chat" else ()
        if not _eligible(conn, feature, required, ignore_cooldown=True):
            raise HTTPException(409, "管理员尚未配置生图模型" if feature == "image" else "管理员尚未配置支持该功能的文本模型")
        if feature == "image":
            _check_quota(_member_quota(conn, owner), _account(conn, owner)["limits"], {"images":1}, "account")

def _provider_quota(conn, row, stamp=None):
    stamp = now() if stamp is None else stamp
    return _quota(conn, "provider_id=%s AND created_at>=%s",
                  (row["id"], _start(row["limits"].get("period", "month"), stamp)), stamp)

def _check_quota(used, limits, requested, kind):
    names = {"calls": "调用次数", "tokens": "Token", "images": "生图", "concurrency": "并发"}
    for key, increment in requested.items():
        maximum = limits.get(key)
        if maximum is None:
            continue
        current = used["running"] if key == "concurrency" else used[key]
        if current + increment > maximum:
            subject = "供应商" if kind == "provider" else "账号"
            raise HTTPException(429, f"{subject}{names[key]}额度已用尽", headers={"X-AI-Limit": kind})

def reserve(owner, feature, provider_id, model_id, *, estimated_tokens=0, estimated_images=0,
            system=False, operation_id=None):
    """Atomic reservation before an upstream API request; returns lease id.

    Every provider attempt (including tool-call followups) is independently
    accounted. Call settle in a finally block even if upstream fails.
    """
    estimated_tokens = _integer(estimated_tokens, "预留 Token", 10**12)
    estimated_images = _integer(estimated_images, "预留图片", 100000)
    if operation_id is not None:
        operation_id = _bounded_text(operation_id, "任务编号", 200, 1)
    lease = uuid4().hex
    stamp = now()
    with db.connection() as conn:
        _lock(conn)
        user = _check_owner(conn, owner, feature, system)
        row = conn.execute("SELECT * FROM member_ai_provider WHERE id=%s", (provider_id,)).fetchone()
        order = _routing(conn)
        allowed_ids = order["overrides"].get(feature, order["global"])
        model = next((m for m in row["models"] if m["id"] == model_id and m.get("enabled", True)), None) if row else None
        if (not row or provider_id not in allowed_ids or not row["enabled"] or row["cooldown_until"] > stamp
                or not model or not _requirements(feature).issubset(model["capabilities"])):
            raise HTTPException(429, "供应商当前不可用", headers={"X-AI-Limit": "provider"})
        if system:
            used = _quota(conn, "owner_id=%s AND system AND feature='feedback' AND created_at>=%s",
                          (owner, _start(stamp=stamp)), stamp)
            used["running"] = conn.execute("SELECT count(*) AS count FROM member_ai_usage WHERE owner_id=%s AND system AND status='reserved' AND expires_at>%s", (owner,stamp)).fetchone()["count"]
            # Free feedback has an independent per-user anti-abuse quota.
            _check_quota(used, {"calls": FREE_FEEDBACK_DAILY_LIMIT, "concurrency": 1},
                         {"calls": 1, "concurrency": 1}, "account")
        else:
            used = _member_quota(conn, owner, stamp)
            _check_quota(used, _account(conn, owner)["limits"],
                         {"calls": 1, "tokens": estimated_tokens, "images": estimated_images, "concurrency": 1}, "account")
        _check_quota(_provider_quota(conn, row, stamp), row["limits"],
                     {"calls": 1, "tokens": estimated_tokens, "images": estimated_images}, "provider")
        conn.execute("""
          INSERT INTO member_ai_usage(id,owner_id,username,display_name,provider_id,provider_name,vendor,
             model_id,feature,system,operation_id,created_at,expires_at,estimated_tokens,estimated_images)
          VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
          (lease, owner, user["username"], user["display_name"], provider_id, row["name"], row["vendor"],
           model_id, feature, system, operation_id, stamp, stamp+LEASE_MS, estimated_tokens, estimated_images))
    return lease

def _usage_number(value):
    # Unknown or malformed upstream metadata is not zero or a guessed amount.
    return value if type(value) is int and 0 <= value <= 10**12 else None

def _safe_error(error):
    # Only a bounded categorical error code is retained, never raw upstream
    # content which can contain prompts, URLs or API secrets.
    return error if isinstance(error, str) and re.fullmatch(r"[a-zA-Z0-9_.:-]{1,64}", error) else ("error" if error else "")

def cooldown(provider_id, seconds, reason=None):
    seconds = min(3600, max(0, int(seconds)))
    if not seconds:
        return
    stamp = now()
    with db.connection() as conn:
        _lock(conn)
        conn.execute("""
          UPDATE member_ai_provider SET cooldown_until=greatest(cooldown_until,%s),cooldown_reason=%s
          WHERE id=%s""", (stamp+seconds*1000, _safe_error(reason), provider_id))

def settle(lease_id, *, success, input_tokens=None, output_tokens=None, images=None, error=None, cooldown_seconds=0):
    """Finalize exactly once. Unknown values remain NULL; expired leases no
    longer count as concurrent but keep reserved allowances until settled."""
    stamp = now()
    input_tokens, output_tokens = _usage_number(input_tokens), _usage_number(output_tokens)
    images = _usage_number(images)
    if images is not None and images > 100000:
        images = None
    seconds = min(3600, max(0, int(cooldown_seconds or 0)))
    with db.connection() as conn:
        _lock(conn)
        row = conn.execute("""
          UPDATE member_ai_usage SET status=%s,settled_at=%s,input_tokens=%s,output_tokens=%s,images=%s,error_code=%s
          WHERE id=%s AND status='reserved' RETURNING provider_id""",
          ("success" if success else "failure", stamp, input_tokens, output_tokens, images, _safe_error(error), lease_id)).fetchone()
        if row and seconds:
            conn.execute("""
              UPDATE member_ai_provider SET cooldown_until=greatest(cooldown_until,%s),cooldown_reason=%s
              WHERE id=%s""", (stamp+seconds*1000, _safe_error(error), row["provider_id"]))
    return bool(row)

def status(owner):
    with db.connection() as conn:
        account = _account(conn, owner)
        user = conn.execute("SELECT owner_id,role FROM standalone_user WHERE owner_id=%s", (owner,)).fetchone()
        application = conn.execute("""
          SELECT * FROM member_ai_application WHERE owner_id=%s ORDER BY created_at DESC,id DESC LIMIT 1""",
          (owner,)).fetchone()
        superadmin = is_superadmin(user)
        pending = conn.execute("SELECT count(*) AS count FROM member_ai_application WHERE status='pending'").fetchone()["count"] if superadmin else 0
        capabilities = {}
        for feature in FEATURES:
            required = {"tools"} if feature == "chat" else ()
            capabilities[feature] = bool(_eligible(conn, feature, required, ignore_cooldown=True))
        return {"ok": True, "mode": account["mode"], "entitlement": _entitlement(conn, owner, account),
                "application": _application_view(application), "capabilities": capabilities,
                "isSuperadmin": superadmin, "pendingApplications": pending}

@router.get("/status")
def user_status(user=Depends(auth.require_user)):
    result = status(user["owner_id"])
    if user.get("read_only"):
        result.update(isSuperadmin=False, pendingApplications=0)
    return result

@router.put("/mode")
def put_mode(body: dict, user=Depends(auth.require_user)):
    mode = body.get("mode")
    if mode not in ("codex", "member"):
        raise HTTPException(422, "AI 模式无效")
    owner = user["owner_id"]
    with db.connection() as conn:
        _lock(conn)
        account = _account(conn, owner)
        if mode == "member" and not account["active"]:
            raise HTTPException(403, "会员 AI 未开通")
        conn.execute("""
          INSERT INTO member_ai_account(owner_id,mode,updated_at) VALUES(%s,%s,%s)
          ON CONFLICT(owner_id) DO UPDATE SET mode=excluded.mode,updated_at=excluded.updated_at""", (owner, mode, now()))
    return status(owner)

@router.post("/apply")
def apply(body: dict, user=Depends(auth.require_user)):
    owner = user["owner_id"]
    # Feedback and the application are free; membership quota doesn't apply.
    # One pending application per account, plus an anti-spam submission limit.
    reason = _bounded_text(body.get("reason", ""), "申请原因", 500)
    stamp = now()
    with db.connection() as conn:
        _lock(conn)
        if _account(conn, owner)["active"]:
            raise HTTPException(409, "会员 AI 已开通")
        pending = conn.execute("SELECT * FROM member_ai_application WHERE owner_id=%s AND status='pending'", (owner,)).fetchone()
        if pending:
            return {"ok": True, "application": _application_view(pending), "duplicate": True}
        n = conn.execute("SELECT count(*) AS count FROM member_ai_application WHERE owner_id=%s AND created_at>=%s",
                         (owner, _start(stamp=stamp))).fetchone()["count"]
        if n >= 3:
            raise HTTPException(429, "今日提交申请次数已达上限")
        row = conn.execute("""
          INSERT INTO member_ai_application(id,owner_id,reason,created_at) VALUES(%s,%s,%s,%s) RETURNING *""",
          (uuid4().hex, owner, reason, stamp)).fetchone()
    return {"ok": True, "application": _application_view(row)}


def _accounts_public(conn):
    rows = conn.execute("""
      SELECT u.owner_id,u.username,u.display_name,u.active,a.mode,a.active AS entitled,a.limits
      FROM standalone_user u LEFT JOIN member_ai_account a USING(owner_id)
      ORDER BY u.created_at,u.username""").fetchall()
    result = []
    for row in rows:
        account = {"active": bool(row["entitled"]), "limits": row["limits"] or DEFAULT_LIMITS}
        result.append({"ownerId": row["owner_id"], "username": row["username"], "displayName": row["display_name"],
                       "active": bool(row["active"]), "mode": row["mode"] or "codex",
                       "entitlement": _entitlement(conn, row["owner_id"], account)})
    return result

@router.get("/admin/config")
def admin_config(user=Depends(_superadmin)):
    with db.connection() as conn:
        providers = [{**_provider_public(row), "used": _provider_quota(conn, row)}
                     for row in conn.execute("SELECT * FROM member_ai_provider ORDER BY name,id").fetchall()]
        applications = conn.execute("""
          SELECT a.*,u.username,u.display_name FROM member_ai_application a
          JOIN standalone_user u USING(owner_id) ORDER BY
          CASE WHEN a.status='pending' THEN 0 ELSE 1 END,a.created_at DESC,a.id DESC
          LIMIT 500""").fetchall()
        return {"ok": True, "providers": providers, "routing": _routing(conn), "accounts": _accounts_public(conn),
                "applications": [_application_view(row) for row in applications], "vendors": VENDORS}

def _save_provider(pid, body):
    pid = _id(pid, "供应商编号")
    with db.connection() as conn:
        _lock(conn)
        old = conn.execute("SELECT * FROM member_ai_provider WHERE id=%s", (pid,)).fetchone()
        vendor = body.get("vendor", old["vendor"] if old else None)
        if not isinstance(vendor, str) or vendor not in VENDORS:
            raise HTTPException(422, "供应商无效")
        name = _bounded_text(body.get("name", old["name"] if old else vendor), "供应商名称", 80, 1)
        url = body.get("baseUrl", old["base_url"] if old and old["vendor"] == vendor else VENDORS[vendor])
        url = validate_endpoint(url or VENDORS[vendor])
        key = body.get("apiKey")
        # Do not silently send an existing key to another host/changed vendor.
        # A changed origin/base URL requires supplying a new credential.
        if key in ("", None):
            if not old or old["vendor"] != vendor or old["base_url"] != url:
                raise HTTPException(422, "请为新供应商或 API 地址填写 API 密钥")
            encrypted = old["key_cipher"]
        else:
            key = _bounded_text(key, "API 密钥", 4096, 1)
            encrypted = _seal(key)
        models = _models(body.get("models", old["models"] if old else []))
        limits = _limits(body.get("limits"), provider=True, existing=old["limits"] if old else None)
        enabled = _bool(body.get("enabled", old["enabled"] if old else True), "供应商状态")
        stamp = now()
        row = conn.execute("""
          INSERT INTO member_ai_provider(id,vendor,name,base_url,key_cipher,models,limits,enabled,updated_at)
          VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s)
          ON CONFLICT(id) DO UPDATE SET vendor=excluded.vendor,name=excluded.name,base_url=excluded.base_url,
            key_cipher=excluded.key_cipher,models=excluded.models,limits=excluded.limits,
            enabled=excluded.enabled,updated_at=excluded.updated_at,
            cooldown_until=0,cooldown_reason=''
          RETURNING *""", (pid,vendor,name,url,encrypted,Jsonb(models),Jsonb(limits),enabled,stamp)).fetchone()
        if not old:
            route = _routing(conn)
            conn.execute("UPDATE member_ai_routing SET global_order=%s WHERE id=1",
                         (Jsonb([*route["global"], pid]),))
        return {"ok": True, "provider": {**_provider_public(row), "used": _provider_quota(conn, row)}}

@router.post("/admin/providers")
def create_provider(body: dict, user=Depends(_superadmin)):
    return _save_provider(uuid4().hex, body)

@router.put("/admin/providers/{provider_id}")
def put_provider(provider_id: str, body: dict, user=Depends(_superadmin)):
    return _save_provider(provider_id, body)

@router.delete("/admin/providers/{provider_id}")
def delete_provider(provider_id: str, user=Depends(_superadmin)):
    with db.connection() as conn:
        _lock(conn)
        conn.execute("DELETE FROM member_ai_provider WHERE id=%s", (_id(provider_id),))
        route = _routing(conn)
        global_order = [p for p in route["global"] if p != provider_id]
        overrides = {key: [p for p in value if p != provider_id] for key,value in route["overrides"].items()}
        conn.execute("UPDATE member_ai_routing SET global_order=%s,overrides=%s WHERE id=1",
                     (Jsonb(global_order),Jsonb(overrides)))
    # Usage rows remain historical even when a provider config is deleted.
    return {"ok": True}

@router.post("/admin/providers/{provider_id}/test")
def test_provider(provider_id: str, body: dict, user=Depends(_superadmin)):
    """Validate an administrator-configured provider with a bounded test.
    Provider test intentionally does not consume a user's member allowance.
    """
    from . import ai_gateway
    with db.connection() as conn:
        row = conn.execute("SELECT * FROM member_ai_provider WHERE id=%s", (_id(provider_id),)).fetchone()
        if not row:
            raise HTTPException(404, "供应商不存在")
        model_id = body.get("model")
        model = next((m for m in row["models"] if m["id"] == model_id), None) if model_id else (
            next((m for m in row["models"] if "text" in m["capabilities"]), row["models"][0]))
        if not model:
            raise HTTPException(422, "模型不存在")
        candidate = _candidate(row, model)
    # Adapter's connectivity test uses safe constant input, not personal data.
    # Don't return any upstream payload to the browser.
    try:
        result = ai_gateway.test_provider(candidate)
    except HTTPException:
        raise HTTPException(502, "连接测试失败，请检查地址、密钥及模型") from None
    except Exception:
        raise HTTPException(502, "连接测试失败，请检查地址、密钥及模型") from None
    if result is False or (isinstance(result,dict) and result.get("ok") is False):
        raise HTTPException(502, "连接测试失败，请检查地址、密钥及模型")
    return {"ok": True, "tested": True, "modelId": model["id"], "message": "连接测试成功"}

def _order(ids, providers):
    if not isinstance(ids, list) or len(ids) > 200 or any(type(i) is not str or i not in providers for i in ids):
        raise HTTPException(422, "供应商顺序无效")
    if len(set(ids)) != len(ids):
        raise HTTPException(422, "供应商顺序不能重复")
    return ids

@router.put("/admin/routing")
def put_routing(body: dict, user=Depends(_superadmin)):
    with db.connection() as conn:
        _lock(conn)
        current = _routing(conn)
        known = {row["id"] for row in conn.execute("SELECT id FROM member_ai_provider").fetchall()}
        global_order = _order(body.get("global", current["global"]), known)
        raw = body.get("overrides", current["overrides"])
        if not isinstance(raw,dict) or set(raw)-set(FEATURES):
            raise HTTPException(422, "功能路由配置无效")
        overrides = {k: _order(v, known) for k,v in raw.items() if v is not None}
        conn.execute("UPDATE member_ai_routing SET global_order=%s,overrides=%s WHERE id=1",
                     (Jsonb(global_order),Jsonb(overrides)))
    return {"ok": True,"routing": {"global":global_order,"overrides":overrides}}

def _grant(conn, owner, active, limits=None):
    user = conn.execute("SELECT owner_id,active FROM standalone_user WHERE owner_id=%s", (owner,)).fetchone()
    if not user:
        raise HTTPException(404, "账号不存在")
    if active and not user["active"]:
        raise HTTPException(409, "账号已停用")
    account = _account(conn, owner)
    limits = _limits(limits, existing=account["limits"])
    # A grant/revoke never changes mode behind the user's back.
    row = conn.execute("""
      INSERT INTO member_ai_account(owner_id,active,limits,updated_at) VALUES(%s,%s,%s,%s)
      ON CONFLICT(owner_id) DO UPDATE SET active=excluded.active,limits=excluded.limits,updated_at=excluded.updated_at
      RETURNING *""", (owner,active,Jsonb(limits),now())).fetchone()
    return row

@router.patch("/admin/accounts/{owner_id}")
def patch_account(owner_id: str, body: dict, user=Depends(_superadmin)):
    owner_id = _id(owner_id, "账号编号")
    with db.connection() as conn:
        _lock(conn)
        existing = _account(conn, owner_id)
        active = _bool(body.get("active", existing["active"]), "会员状态")
        row = _grant(conn, owner_id, active, body.get("limits"))
        if active:
            conn.execute("""
              UPDATE member_ai_application SET status='approved',reviewed_at=%s,reviewed_by=%s,
              decision_reason='管理员已开通' WHERE owner_id=%s AND status='pending'""", (now(),user["owner_id"],owner_id))
        return {"ok": True, "entitlement": _entitlement(conn, owner_id, row), "mode": row["mode"]}

@router.post("/admin/applications/{application_id}/decision")
def decision(application_id: str, body: dict, user=Depends(_superadmin)):
    application_id = _id(application_id, "申请编号")
    approve = _bool(body.get("approve"), "审批结果")
    reason = _bounded_text(body.get("reason", ""), "审批说明", 500)
    if not approve and not reason:
        raise HTTPException(422, "拒绝申请时请填写原因")
    with db.connection() as conn:
        _lock(conn)
        row = conn.execute("SELECT * FROM member_ai_application WHERE id=%s", (application_id,)).fetchone()
        if not row:
            raise HTTPException(404, "申请不存在")
        if row["status"] != "pending":
            raise HTTPException(409, "申请已处理")
        owner = row["owner_id"]
        if approve:
            _grant(conn, owner, True, body.get("limits"))
        row = conn.execute("""
          UPDATE member_ai_application SET status=%s,reviewed_at=%s,reviewed_by=%s,decision_reason=%s
          WHERE id=%s RETURNING *""",
          ("approved" if approve else "rejected",now(),user["owner_id"],reason,application_id)).fetchone()
    return {"ok": True,"application":_application_view(row)}


def _stats_select(group=""):
    return f"""
    SELECT {group + ',' if group else ''}
       count(*) AS calls,
       count(*) FILTER (WHERE status='success') AS success,
       count(*) FILTER (WHERE status='failure' OR (status='reserved' AND expires_at<=%s)) AS failed,
       count(*) FILTER (WHERE status='reserved' AND expires_at>%s) AS pending,
       sum(input_tokens) AS input_tokens,
       sum(output_tokens) AS output_tokens,
       sum(images) AS images,
       count(*) FILTER (WHERE input_tokens IS NULL OR output_tokens IS NULL) AS unknown_tokens,
       count(*) FILTER (WHERE images IS NULL) AS unknown_images,
       count(*) FILTER (WHERE system) AS system_calls
    FROM member_ai_usage WHERE
    """

def _stats_view(row):
    calls = row["calls"]
    inputs, outputs = row["input_tokens"], row["output_tokens"]
    total = None if inputs is None and outputs is None and calls else int(inputs or 0) + int(outputs or 0)
    return {"calls": calls, "success": row["success"], "failed": row["failed"], "pending": row["pending"],
            "inputTokens": int(inputs) if inputs is not None else (None if calls else 0),
            "outputTokens": int(outputs) if outputs is not None else (None if calls else 0),
            "totalTokens": total, "images": int(row["images"]) if row["images"] is not None else (None if calls else 0),
            "unknownTokens": row["unknown_tokens"], "unknownImages": row["unknown_images"],
            "systemCalls": row["system_calls"]}

@router.get("/admin/usage")
def admin_usage(from_date: str | None = Query(None, alias="from"),
                to_date: str | None = Query(None, alias="to"), ownerId: str | None = None,
                providerId: str | None = None, feature: str | None = None, model: str | None = None,
                user=Depends(_analytics_admin)):
    today = datetime.now(CST).date()
    try:
        first = date.fromisoformat(from_date) if from_date else today.replace(day=1)
        last = date.fromisoformat(to_date) if to_date else today
    except ValueError:
        raise HTTPException(422, "日期格式应为 YYYY-MM-DD")
    if first.year < 1970 or last.year > 2100 or last < first or (last-first).days > 365:
        raise HTTPException(422, "统计日期区间不能超过366天")
    stamp = now()
    params = [int(datetime.combine(first, datetime.min.time(), CST).timestamp()*1000),
              int(datetime.combine(last+timedelta(days=1), datetime.min.time(), CST).timestamp()*1000)]
    conditions = ["created_at >= %s", "created_at < %s"]
    for column, value in (("owner_id", ownerId), ("provider_id", providerId), ("feature", feature), ("model_id", model)):
        if value is not None:
            if column == "feature" and value not in USAGE_FEATURES:
                raise HTTPException(422, "未知 AI 功能")
            conditions.append(column+" = %s")
            params.append(_bounded_text(value, "筛选值", 200, 1))
    where = " AND ".join(conditions)
    args = (stamp, stamp, *params)
    with db.connection() as conn:
        summary = _stats_view(conn.execute(_stats_select()+where, args).fetchone())
        users = []
        for row in conn.execute(_stats_select("owner_id, max(username) AS username, max(display_name) AS display_name")
                                +where+" GROUP BY owner_id ORDER BY calls DESC, owner_id", args):
            users.append(dict(_stats_view(row), ownerId=row["owner_id"], username=row["username"],
                              displayName=row["display_name"]))
        providers = []
        for row in conn.execute(_stats_select("provider_id, max(provider_name) AS name, max(vendor) AS vendor")
                                +where+" GROUP BY provider_id ORDER BY calls DESC, provider_id", args):
            providers.append(dict(_stats_view(row), providerId=row["provider_id"], name=row["name"], vendor=row["vendor"]))
        models = [dict(_stats_view(row), model=row["model_id"]) for row in conn.execute(_stats_select("model_id")
                  +where+" GROUP BY model_id ORDER BY calls DESC, model_id", args)]
        day_expr = "(to_timestamp(created_at/1000.0) AT TIME ZONE 'Asia/Shanghai')::date"
        by_day = {r["date"]: _stats_view(r) for r in conn.execute(_stats_select(day_expr+" AS date")
                  +where+" GROUP BY date ORDER BY date", args)}
    empty = dict(calls=0,success=0,failed=0,pending=0,inputTokens=0,outputTokens=0,totalTokens=0,
                 images=0,unknownTokens=0,unknownImages=0,systemCalls=0)
    daily = [dict(by_day.get(first+timedelta(days=i),empty), date=(first+timedelta(days=i)).isoformat())
             for i in range((last-first).days+1)]
    return {"ok": True, "summary": summary,"users": users,"providers": providers,"models": models,"daily": daily}


# Explicit administrator probes are accounted separately from free feedback
# and member accounts. A connectivity/model-list test is still free of inference.
def _reserve_probe(owner, provider_id, model_id, kind):
    stamp = now()
    lease = uuid4().hex
    with db.connection() as conn:
        _lock(conn)
        user = conn.execute("SELECT owner_id,username,display_name,role,active FROM standalone_user WHERE owner_id=%s",
                            (owner,)).fetchone()
        if not user or not user["active"] or not is_superadmin(user):
            raise HTTPException(403, "仅超级管理员可测试模型")
        row = conn.execute("SELECT * FROM member_ai_provider WHERE id=%s", (provider_id,)).fetchone()
        if not row:
            raise HTTPException(404, "供应商不存在")
        model = next((m for m in row["models"] if m["id"] == model_id), None)
        if not model or kind not in model["capabilities"]:
            raise HTTPException(422, "模型不支持所选测试能力")
        if row["cooldown_until"] > stamp:
            raise HTTPException(429, "供应商冷却中，请稍后重试")
        # A disabled/unrouted model can be tested before enabling it.
        candidate = _candidate(row, model)
        used = _quota(conn, "owner_id=%s AND feature='test' AND system AND created_at>=%s",
                      (owner, _start(stamp=stamp)), stamp)
        used["running"] = conn.execute("""SELECT count(*) AS count FROM member_ai_usage
             WHERE owner_id=%s AND system AND feature='test' AND status='reserved' AND expires_at>%s""",
             (owner,stamp)).fetchone()["count"]
        _check_quota(used, {"calls": 20, "images": 5, "concurrency": 1},
                    {"calls":1, "images": int(kind == "image"), "concurrency":1}, "account")
        estimated_tokens = 256 if kind == "text" else 16384
        estimated_images = int(kind == "image")
        _check_quota(_provider_quota(conn,row,stamp), row["limits"],
                     {"calls":1,"tokens": estimated_tokens,"images":estimated_images}, "provider")
        conn.execute("""
          INSERT INTO member_ai_usage(id,owner_id,username,display_name,provider_id,provider_name,vendor,
             model_id,feature,system,created_at,expires_at,estimated_tokens,estimated_images)
          VALUES(%s,%s,%s,%s,%s,%s,%s,%s,'test',TRUE,%s,%s,%s,%s)""",
          (lease,owner,user["username"],user["display_name"],provider_id,row["name"],row["vendor"],
           model_id,stamp,stamp+LEASE_MS,estimated_tokens,estimated_images))
    return lease, candidate

def _probe_preview(raw):
    # Preview is never put into user/public catalogues or saved to NAS.
    from io import BytesIO
    from PIL import Image, ImageOps, UnidentifiedImageError
    if not isinstance(raw, bytes) or not raw or len(raw) > 25*1024*1024:
        raise HTTPException(502, "生图测试响应无法安全预览")
    try:
        with Image.open(BytesIO(raw)) as img:
            if img.width < 1 or img.height < 1 or img.width*img.height > 25_000_000:
                raise ValueError
            # A still preview is intentional for an AI image connectivity probe.
            preview=ImageOps.exif_transpose(img).convert("RGB")
            preview.thumbnail((768,768))
            for quality in (88,72,56,40):
                out=BytesIO()
                preview.save(out,format="JPEG",quality=quality,optimize=True)
                if out.tell() <= 250*1024:
                    return "data:image/jpeg;base64,"+base64.b64encode(out.getvalue()).decode("ascii")
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError):
        pass
    raise HTTPException(502, "生图测试响应无法安全预览")

def probe_model(owner, provider_id, model_id, kind):
    from . import ai_gateway
    provider_id = _id(provider_id, "供应商编号")
    model_id = _bounded_text(model_id, "模型名称", 200, 1)
    if kind not in ("text","image"):
        raise HTTPException(422, "仅支持文本或生图测试")
    lease, candidate = _reserve_probe(owner, provider_id, model_id, kind)
    try:
        result = ai_gateway.test_model(candidate,kind)
    except HTTPException as exc:
        headers=exc.headers or {}
        rejected=headers.get("X-AI-Not-Processed") == "1"
        try:
            seconds=int(headers.get("X-AI-Cooldown-Seconds",0))
        except (ValueError,TypeError):
            seconds=0
        settle(lease,success=False,input_tokens=0 if rejected else None,output_tokens=0 if rejected else None,
               images=0 if rejected or kind=="text" else None,error="probe_failed",cooldown_seconds=seconds)
        raise exc
    except Exception:
        settle(lease,success=False,images=0 if kind=="text" else None,error="probe_failed")
        raise HTTPException(502, "模型测试失败，请检查供应商配置") from None
    if not isinstance(result,dict) or result.get("kind") != kind:
        settle(lease,success=False,images=0 if kind=="text" else None,error="probe_invalid_response")
        raise HTTPException(502,"模型测试返回格式无效")
    usage=result.get("usage") or {}
    if not isinstance(usage,dict):
        usage={}
    inputs=_usage_number(usage.get("input_tokens"))
    outputs=_usage_number(usage.get("output_tokens"))
    elapsed=_usage_number(result.get("elapsedMs"))
    images=int(kind=="image")
    # A successful inference is billable even if its image preview cannot be rendered.
    settle(lease,success=True,input_tokens=inputs,output_tokens=outputs,images=images)
    reply={"ok":True,"kind":kind,"elapsedMs":elapsed,"usage":{"inputTokens":inputs,"outputTokens":outputs,"images":images}}
    if kind=="text":
        content=result.get("content")
        if not isinstance(content,str) or not content.strip():
            raise HTTPException(502,"模型未返回可显示文本")
        reply["content"]=content[:2048]
    else:
        reply["imageUrl"]=_probe_preview(result.get("bytes"))
        reply["mime"]="image/jpeg"
    return reply

@router.post("/admin/providers/{provider_id}/probe")
def model_probe(provider_id: str, body: dict, user=Depends(_superadmin)):
    if body.get("confirmed") is not True:
        raise HTTPException(422, "模型测试会实际调用供应商 API，请确认后继续")
    return probe_model(user["owner_id"],provider_id,body.get("modelId"),body.get("kind"))
