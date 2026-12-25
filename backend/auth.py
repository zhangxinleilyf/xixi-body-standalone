import base64
import hashlib
import ipaddress
import logging
import re
import secrets
import threading
import time
from uuid import uuid4
import os

from fastapi import APIRouter, HTTPException, Request, Response
from psycopg.errors import UniqueViolation

from .db import connection
from . import totp

router = APIRouter()
logger = logging.getLogger(__name__)
PHONE = re.compile(r"(?:\+86)?1[3-9][0-9]{9}")
DIGITS = ['M10 2C0 2 0 28 10 28S20 2 10 2Z', 'M4 8l7-6v26m-6 0h12', 'M3 8C5-1 19 0 17 9c-1 6-9 10-14 19h15', 'M4 4c14-7 19 8 7 10 12 0 10 17-8 13', 'M13 2 2 19h17M14 8v20', 'M17 2H5L3 14c16-7 21 17 0 13', 'M16 3C4-1 1 11 3 21c2 10 15 9 15-1 0-8-10-10-15-4', 'M3 2h15C13 10 9 16 8 28', 'M10 14C-1 11 2 2 10 2s11 9 0 12C-3 18 0 28 10 28s13-10 0-14Z', 'M4 27c12 5 17-9 13-20C14-1 2 0 2 9c0 8 9 11 16 4']
lock = threading.RLock()
checks = threading.BoundedSemaphore(int(os.getenv("BODY_PASSWORD_CHECKS", "3")))
challenges = {}
budgets = {}
failures = {}
PUBLIC_SESSION_SECONDS = 30 * 24 * 3600
PUBLIC_SESSION_RENEWAL_MS = 10 * 24 * 3600 * 1000


def now():
    return time.time_ns() // 1_000_000


def error(status, detail):
    raise HTTPException(status, detail)


def hardened():
    return os.getenv("BODY_PUBLIC_MODE") == "true"


def address(request):
    client = request.client.host if request.client else "unknown"
    if hardened() and os.getenv("BODY_TRUST_PROXY_CLIENT") == "true" and client in ("127.0.0.1", "::1"):
        try:
            return str(ipaddress.ip_address(request.headers.get("x-loop-body-client", "")))
        except ValueError:
            pass
    return client


def validate_password(password):
    if not isinstance(password, str) or not 8 <= len(password.encode("utf-16-le", "surrogatepass")) // 2 <= 256 or not password.strip():
        error(422, "密码需要 8 至 256 个字符，不能全为空格")


def derive(password, salt):
    return hashlib.scrypt(password.encode(), salt=salt, n=32768, r=8, p=3, maxmem=64 * 1024**2, dklen=64)


def password_hash(password):
    validate_password(password)
    salt = secrets.token_bytes(16)
    return f"scrypt-v1:{salt.hex()}:{derive(password, salt).hex()}"


def matches(password, encoded):
    try:
        version, salt, expected = encoded.split(":")
        return version == "scrypt-v1" and secrets.compare_digest(derive(password, bytes.fromhex(salt)), bytes.fromhex(expected))
    except ValueError:
        return False


def deploy_owners():
    raw = os.getenv("BODY_DEPLOY_USERS") or os.getenv("BODY_DEPLOY_USER", "lulalula")
    return tuple(name.strip() for name in raw.split(",") if name.strip())


def can_deploy(user):
    return bool(user) and user["username"] in deploy_owners() and not user.get("read_only")


def public(user):
    return {"username": user["username"], "displayName": user["display_name"],
            "role": user["role"], "isSuperAdmin": user.get("owner_id") == "master" and user["role"] == "admin" and not user.get("read_only"), "readOnly": bool(user.get("read_only")), "totpRequired": totp.enabled(),
            "canDeploy": can_deploy(user)}


def find_phone(db, phone, active_only=True):
    user = db.execute(
        "SELECT u.* FROM standalone_user u JOIN standalone_phone_identity i USING (owner_id) WHERE i.phone=%s", (phone,)
    ).fetchone()
    return user if user and (user["active"] or not active_only) else None


def verify(client, username, password):
    if not isinstance(password, str) or not password or len(password) > 256:
        error(401, "用户名或密码不正确")
    with lock:
        stamp = now()
        failures_copy = [k for k, (_, until) in failures.items() if until <= stamp]
        for key in failures_copy:
            failures.pop(key, None)
        if failures.get(client, (0, 0))[0] >= 10 or not checks.acquire(blocking=False):
            error(429, "尝试次数过多，请稍后再试")
    identity = username.strip().lower() if isinstance(username, str) else ""
    phone = "+86" + identity[-11:] if PHONE.fullmatch(identity) else None
    try:
        with connection() as db:
            user = find_phone(db, phone, False) if phone else None
            by_phone = user is not None
            user = user or db.execute("SELECT * FROM standalone_user WHERE username=%s", (identity,)).fetchone()
            fallback = user or db.execute("SELECT * FROM standalone_user WHERE owner_id='master'").fetchone()
            matched = fallback and matches(password, fallback["password_hash"])
            current = db.execute("SELECT * FROM standalone_user WHERE owner_id=%s", (user["owner_id"],)).fetchone() if user else None
            linked = find_phone(db, phone, False) if phone else None
        if not matched or not current or current["password_hash"] != user["password_hash"] or (
            by_phone and (not linked or linked["owner_id"] != user["owner_id"])
        ):
            with lock:
                count, until = failures.get(client, (0, now() + 300_000))
                failures[client] = count + 1, until
            error(401, "用户名或密码不正确")
        with lock:
            failures.pop(client, None)
        if not current["active"]:
            error(403, "账号已停用，请联系管理员")
        return {**current, "verified_phone": phone} if by_phone else current
    finally:
        checks.release()


def cookie_name():
    return "__Host-xixi_session" if hardened() else "xixi_session"


def token(request):
    return request.cookies.get(cookie_name())


def digest(value):
    prefix = "public:totp:" if totp.enabled() else "public:" if hardened() else ""
    return hashlib.sha256((prefix + value).encode()).hexdigest()


def optional_user(request, activity=False):
    value = token(request)
    if not value:
        return None
    token_hash = digest(value)
    query = ("SELECT u.*, s.read_only, s.expires_at AS session_expires_at FROM standalone_user u "
             "JOIN standalone_session s USING (owner_id) WHERE u.active=1 AND s.token_hash=%s AND s.expires_at>%s")
    with connection() as db:
        stamp = now()
        user = db.execute(query, (token_hash, stamp)).fetchone()
        if not user or not hardened() or not activity or user["session_expires_at"] > stamp + PUBLIC_SESSION_RENEWAL_MS:
            return user
        incoming = request.headers.get("x-body-user")
        if incoming and incoming != user["username"]:
            return user
        # Only a still-valid session entering the renewal window can be extended. Database time
        # prevents a request delayed by concurrent writes from reviving an expired session.
        renewed = db.execute("""UPDATE standalone_session s
            SET expires_at=(EXTRACT(EPOCH FROM clock_timestamp())*1000)::bigint + %s
            FROM standalone_user u
            WHERE s.owner_id=u.owner_id AND u.active=1 AND s.token_hash=%s
              AND s.expires_at>(EXTRACT(EPOCH FROM clock_timestamp())*1000)::bigint
              AND s.expires_at<=(EXTRACT(EPOCH FROM clock_timestamp())*1000)::bigint + %s
            RETURNING s.expires_at""",
            (PUBLIC_SESSION_SECONDS * 1000, token_hash, PUBLIC_SESSION_RENEWAL_MS)).fetchone()
        if renewed:
            user["session_expires_at"] = renewed["expires_at"]
        else:
            # Another request may have renewed or revoked this session while this request waited.
            user = db.execute(query, (token_hash, now())).fetchone()
        if user:
            request.state.renewed_session_expiry = user["session_expires_at"]
        return user


def require_user(request: Request):
    header = request.headers.get("authorization")
    account_route = request.scope["path"].startswith(("/api/auth/", "/api/users"))
    if header and not account_route and not hardened():
        if header.startswith("Bearer "):
            user = verify(address(request), "body", header[7:])
        elif header.startswith("Basic "):
            try:
                name, value = base64.b64decode(header[6:], validate=True).decode().split(":", 1)
            except (ValueError, UnicodeError):
                error(401, "需要有效的认证信息")
            user = verify(address(request), name, value)
        else:
            error(401, "需要有效的认证信息")
    else:
        user = optional_user(request, activity=True)
    if not user:
        error(401, "请先登录")
    incoming = request.headers.get("x-body-user")
    if incoming and incoming != user["username"]:
        error(401, "当前账号已切换，请刷新页面")
    if request.method not in ("GET", "HEAD") and user.get("read_only"):
        error(403, "只读模式下无法修改数据")
    return user


def cookie(request, response, value="", max_age=0):
    response.set_cookie(cookie_name(), value, max_age=max_age, httponly=True, samesite="strict",
                        secure=hardened() or request.url.scheme == "https" or os.getenv("BODY_SECURE_COOKIE") == "true")


def refresh_renewed_cookie(request, response):
    expiry = getattr(request.state, "renewed_session_expiry", None)
    if expiry is not None and response.status_code < 400 and "set-cookie" not in response.headers:
        remaining = max(0, (expiry - now()) // 1000)
        cookie(request, response, token(request), remaining)


def revoke(db, owner):
    db.execute("DELETE FROM standalone_session WHERE owner_id=%s", (owner,))
    db.execute("UPDATE agent_connection SET revoked_at=%s WHERE owner_id=%s AND revoked_at IS NULL", (now(), owner))


def logout_token(db, current):
    if current:
        db.execute("DELETE FROM standalone_session WHERE token_hash=%s", (digest(current),))


def sign_in(request, response, user, remember=False, read_only=False, phone=None, totp_code=None, activation_code=None):
    value = secrets.token_urlsafe(32)
    lifetime = PUBLIC_SESSION_SECONDS if hardened() else (720 if remember else 12) * 3600
    phone = phone or user.get("verified_phone")
    with connection() as db:
        current = db.execute("SELECT * FROM standalone_user WHERE owner_id=%s FOR UPDATE", (user["owner_id"],)).fetchone()
        if not current or not current["active"] or current["password_hash"] != user["password_hash"]:
            error(401, "登录信息已变化，请重新验证")
        if phone:
            identity = find_phone(db, phone)
            if not identity or identity["owner_id"] != current["owner_id"]:
                error(401, "登录信息已变化，请重新验证")
        if totp.enabled():
            require_totp(db, current, request, totp_code, activation_code)
        stamp = now()
        db.execute("DELETE FROM standalone_session WHERE expires_at<=%s", (stamp,))
        logout_token(db, token(request))
        db.execute("INSERT INTO standalone_session VALUES (%s,%s,%s,%s)",
                   (digest(value), current["owner_id"], int(read_only), stamp + lifetime * 1000))
        db.execute("UPDATE standalone_user SET last_login=%s WHERE owner_id=%s", (stamp, current["owner_id"]))
    cookie(request, response, value, lifetime if hardened() or remember else None)
    return {"ok": True, "user": public({**current, "read_only": read_only})}


def local_view(request):
    host = os.getenv("BODY_LOCAL_VIEW_HOST", "")
    headers = request.headers
    return bool(not hardened() and re.fullmatch(r"127\.0\.0\.1:[0-9]{1,5}", host)
                and headers.get("host") == host and headers.get("sec-fetch-site") == "same-origin"
                and not any(headers.get(name) for name in ("authorization", "forwarded", "x-forwarded-for", "x-forwarded-host")))


def rate(action, client, limit):
    stamp = now()
    for key in [k for k, (_, until) in budgets.items() if until <= stamp]:
        del budgets[key]
    key = action, client
    count, until = budgets.get(key, (0, stamp + 60_000))
    if count >= limit or (key not in budgets and len(budgets) >= 2048):
        error(429, "请求过于频繁，请稍后再试")
    budgets[key] = count + 1, until


def captcha_image(code):
    pieces = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 134 56"><rect width="134" height="56" fill="#f4f6f8"/>']
    for _ in range(24):
        pieces.append(f'<circle cx="{secrets.randbelow(134)}" cy="{secrets.randbelow(56)}" r=".8" fill="#67839c" opacity=".26"/>')
    for index, digit in enumerate(code):
        x = 11 + index * 30 + secrets.randbelow(5)
        y = 12 + secrets.randbelow(5)
        turn = secrets.randbelow(21) - 10
        pieces.append(f'<path d="{DIGITS[int(digit)]}" fill="none" stroke="#253950" stroke-width="3.1" '
                      f'stroke-linecap="round" stroke-linejoin="round" transform="translate({x} {y}) rotate({turn} 10 15)"/>')
    for _ in range(2):
        pieces.append(f'<path d="M0 {8 + secrets.randbelow(41)}Q67 {secrets.randbelow(56)} 134 {8 + secrets.randbelow(41)}" '
                      'fill="none" stroke="#7891aa" opacity=".42"/>')
    pieces.append("</svg>")
    return "data:image/svg+xml;base64," + base64.b64encode("".join(pieces).encode()).decode()


def make_code():
    return f"{secrets.randbelow(10_000):04}"


def require_totp(db, user, request, code, activation_code=None):
    with lock:
        rate("totp-account", user["owner_id"], 5)
    valid = (totp.activate(db, user["owner_id"], activation_code, code)
             if activation_code is not None else totp.consume(db, user["owner_id"], code))
    if not valid:
        logger.warning("TOTP verification rejected from %s", address(request))
        error(401, "动态验证码无效、已使用或尚未配置，请联系管理员")


@router.get("/api/auth/captcha")
def captcha(request: Request):
    if totp.enabled():
        error(404, "未找到接口")
    with lock:
        client = address(request)
        rate("issue", client, 30)
        stamp = now()
        for key in [k for k, (_, _, until) in challenges.items() if until <= stamp]:
            del challenges[key]
        if len(challenges) >= 512:
            error(429, "验证码请求较多，请稍后再试")
        key = secrets.token_urlsafe(24)
        code = make_code()
        challenges[key] = code, client, stamp + 120_000
    return {"ok": True, "id": key, "image": captcha_image(code), "expiresIn": 120}


def verify_captcha(request, data):
    with lock:
        client = address(request)
        rate("attempt", client, 15)
        key = data.get("captchaId")
        entry = challenges.get(key) if isinstance(key, str) else None
        if entry and entry[1] == client:
            del challenges[key]
        answer = data.get("captchaAnswer")
        if not entry or entry[1] != client or entry[2] <= now() or not isinstance(answer, str) or not re.fullmatch(r"[0-9]{4}", answer) or not secrets.compare_digest(entry[0], answer):
            error(422, "验证码错误或已过期，请换一张")


@router.get("/api/auth/session")
def session(request: Request, response: Response):
    from .phone import sms_provider
    user = optional_user(request, activity=request.query_params.get("activity") == "1")
    if hardened() and user:
        # A passive status check only synchronizes the cookie with the database expiry.
        remaining = max(0, (user["session_expires_at"] - now()) // 1000)
        cookie(request, response, token(request), remaining)
    return {"ok": True, "user": public(user) if user else None, "canReadOnly": local_view(request),
            "captchaRequired": not totp.enabled(), "totpRequired": totp.enabled(),
            "canRemember": not hardened(), "phoneAuthEnabled": sms_provider() is not None}


@router.post("/api/auth/login")
def login(request: Request, response: Response, data: dict):
    read_only = data.get("readOnly") is True
    if read_only and not local_view(request):
        error(403, "只读模式仅限配置的本机地址")
    if totp.enabled():
        with lock:
            rate("login", address(request), 15)
        if not isinstance(data.get("totpCode"), str) or not re.fullmatch(r"[0-9]{6}", data["totpCode"]):
            error(422, "请输入 6 位动态验证码")
    else:
        verify_captcha(request, data)
    user = verify(address(request), data.get("username"), data.get("password"))
    return sign_in(request, response, user, not hardened() and data.get("remember") is True, read_only,
                   totp_code=data.get("totpCode"), activation_code=data.get("activationCode"))


@router.post("/api/auth/totp/enroll")
def enroll_totp(request: Request, data: dict):
    if not totp.enabled():
        error(404, "未找到接口")
    with lock:
        rate("login", address(request), 15)
    verified = verify(address(request), data.get("username"), data.get("password"))
    with lock:
        rate("totp-enroll", verified["owner_id"], 5)
    with connection() as db:
        user = db.execute("SELECT * FROM standalone_user WHERE owner_id=%s FOR UPDATE", (verified["owner_id"],)).fetchone()
        if not user or not user["active"] or user["password_hash"] != verified["password_hash"]:
            error(401, "登录信息已变化，请重新验证")
        receipt = totp.begin_enrollment(db, user, data.get("activationCode"))
        if not receipt:
            error(401, "激活码无效、已使用或已过期，请联系管理员")
    return {"ok": True, **receipt}


@router.post("/api/auth/logout")
def logout(request: Request, response: Response):
    with connection() as db:
        logout_token(db, token(request))
    cookie(request, response)
    return {"ok": True}


def display_name(value):
    if not isinstance(value, str) or not 1 <= len(value.strip()) <= 32 or re.search(r"[\x00-\x1f\x7f]", value):
        error(422, "请填写 1 至 32 个字符的昵称")
    return value.strip()


@router.patch("/api/auth/profile")
def rename(request: Request, data: dict):
    user = require_user(request)
    name = display_name(data.get("displayName"))
    with connection() as db:
        db.execute("UPDATE standalone_user SET display_name=%s WHERE owner_id=%s", (name, user["owner_id"]))
    return {"ok": True, "user": public({**user, "display_name": name})}


@router.post("/api/auth/password")
def change_password(request: Request, response: Response, data: dict):
    user = require_user(request)
    current = verify(address(request), user["username"], data.get("currentPassword"))
    password = data.get("password")
    if password == data.get("currentPassword"):
        error(422, "新密码不能和当前密码相同")
    hashed = password_hash(password)
    with connection() as db:
        if totp.enabled():
            locked_user = db.execute("SELECT * FROM standalone_user WHERE owner_id=%s FOR UPDATE", (user["owner_id"],)).fetchone()
            if not locked_user or not locked_user["active"] or locked_user["password_hash"] != current["password_hash"]:
                error(401, "登录已失效，请重新登录")
            require_totp(db, locked_user, request, data.get("totpCode"))
        result = db.execute("UPDATE standalone_user SET password_hash=%s WHERE owner_id=%s AND password_hash=%s",
                            (hashed, user["owner_id"], current["password_hash"]))
        if not result.rowcount:
            error(401, "登录已失效，请重新登录")
        revoke(db, user["owner_id"])
    cookie(request, response)
    return {"ok": True}


def seed_account(owner):
    from . import repo

    repo.seed_exercises(owner)
    repo.seed_foods(owner)


def insert_account(db, owner, username, name, hashed, role):
    user = db.execute("INSERT INTO standalone_user (owner_id,username,display_name,password_hash,role,created_at) "
                      "VALUES (%s,%s,%s,%s,%s,%s) RETURNING *", (owner, username, name, hashed, role, now())).fetchone()
    seed_account(owner)
    return user


def bootstrap():
    from .phone import sms_provider
    sms_provider()
    if totp.enabled():
        dev_totp = os.getenv("BODY_TOTP_DEV_MODE") == "true" and not os.getenv("BODY_PUBLIC_ORIGIN")
        if not hardened() and not dev_totp:
            raise RuntimeError("BODY_TOTP_REQUIRED requires public HTTPS mode")
        totp.cipher()
    with connection() as db:
        cached = db.execute("SELECT 1 FROM standalone_user WHERE owner_id='master'").fetchone()
        if not cached:
            password = os.getenv("BODY_PASSWORD", "")
            if not 24 <= len(password) <= 256 or password == "replace-with-a-long-random-password":
                raise RuntimeError("Set a random BODY_PASSWORD of 24 to 256 characters.")
            insert_account(db, "master", "body", "Body", password_hash(password), "admin")
        else:
            seed_account("master")
        from . import public_exercises
        for account in db.execute("SELECT owner_id FROM standalone_user WHERE owner_id<>'master'").fetchall():
            public_exercises.seed(db, account["owner_id"])
        db.execute("DELETE FROM standalone_session WHERE expires_at<=%s", (now(),))


def reset_admin_from_env():
    password = os.getenv("BODY_PASSWORD", "")
    if not 24 <= len(password) <= 256 or password == "replace-with-a-long-random-password":
        raise RuntimeError("Set a random BODY_PASSWORD of 24 to 256 characters.")
    hashed = password_hash(password)
    with connection() as db:
        result = db.execute("UPDATE standalone_user SET password_hash=%s,active=1 WHERE owner_id='master'", (hashed,))
        if not result.rowcount:
            raise RuntimeError("Initialize the database before recovery.")
        revoke(db, "master")


def admin(request):
    user = require_user(request)
    if user["role"] != "admin" or user.get("read_only"):
        error(403, "仅管理员可以管理用户")
    return user


@router.get("/api/users")
def list_users(request: Request):
    admin(request)
    with connection() as db:
        rows = db.execute('SELECT username,display_name AS "displayName",role,active,created_at AS "createdAt",'
                          "(owner_id='master' AND role='admin') AS \"isSuperAdmin\","
                          'last_login AS "lastLogin", EXISTS(SELECT 1 FROM standalone_totp t WHERE t.owner_id=standalone_user.owner_id) AS "totpEnabled" FROM standalone_user ORDER BY created_at,username').fetchall()
    return {"ok": True, "users": rows}


@router.post("/api/users", status_code=201)
def create(request: Request, data: dict):
    admin(request)
    raw = data.get("username")
    username = raw.strip().lower() if isinstance(raw, str) else ""
    if not re.fullmatch(r"[a-z0-9][a-z0-9._-]{2,31}", username):
        error(422, "用户名为 3 至 32 位，请使用字母、数字、点、短横线或下划线，以字母或数字开头")
    name = display_name(data.get("displayName", username))
    role = data.get("role", "member")
    if role not in ("admin", "member"):
        error(422, "请选择用户角色")
    hashed = password_hash(data.get("password"))
    try:
        with connection() as db:
            user = insert_account(db, str(uuid4()), username, name, hashed, role)
            activation = totp.issue_activation(db, user) if totp.enabled() else None
    except UniqueViolation:
        error(409, "用户名已被使用")
    return {"ok": True, "user": public(user), "activation": activation}


@router.post("/api/users/{username}/totp")
def provision_totp(request: Request, username: str, data: dict):
    if not totp.enabled():
        error(404, "未找到接口")
    actor = admin(request)
    verified = verify(address(request), actor["username"], data.get("currentPassword"))
    with connection() as db:
        current = db.execute("SELECT * FROM standalone_user WHERE owner_id=%s FOR UPDATE", (actor["owner_id"],)).fetchone()
        if not current or not current["active"] or current["role"] != "admin" or current["password_hash"] != verified["password_hash"]:
            error(401, "登录信息已变化，请重新验证")
        user = db.execute("SELECT * FROM standalone_user WHERE username=%s FOR UPDATE", (username,)).fetchone()
        if not user:
            error(404, "找不到这个用户")
        if user["owner_id"] in ("master", actor["owner_id"]):
            error(403, "主管理员和当前账号需通过 NAS 本地恢复动态验证码")
        require_totp(db, current, request, data.get("totpCode"))
        receipt = totp.issue_activation(db, user)
    return {"ok": True, **receipt}


@router.patch("/api/users/{username}")
def edit(request: Request, username: str, data: dict):
    actor = admin(request)
    hashed = password_hash(data["password"]) if "password" in data else None
    name = display_name(data["displayName"]) if "displayName" in data else None
    if "active" in data and not isinstance(data["active"], bool):
        error(422, "无效的用户状态")
    if "role" in data and data["role"] not in ("admin", "member"):
        error(422, "请选择用户角色")
    with connection() as db:
        user = db.execute("SELECT * FROM standalone_user WHERE username=%s FOR UPDATE", (username,)).fetchone()
        if not user:
            error(404, "找不到这个用户")
        if user["owner_id"] in ("master", actor["owner_id"]):
            error(403, "主管理员和当前账号只能在个人设置中修改")
        active = int(data.get("active", user["active"]))
        role = data.get("role", user["role"])
        db.execute("UPDATE standalone_user SET display_name=%s,role=%s,active=%s,password_hash=%s WHERE owner_id=%s",
                   (name or user["display_name"], role, active, hashed or user["password_hash"], user["owner_id"]))
        if hashed or not active:
            db.execute("DELETE FROM standalone_totp_activation WHERE owner_id=%s", (user["owner_id"],))
        if hashed or not active or role != user["role"]:
            revoke(db, user["owner_id"])
    return {"ok": True}


@router.delete("/api/users/{username}")
def delete(request: Request, username: str):
    actor = admin(request)
    with connection() as db:
        user = db.execute("SELECT * FROM standalone_user WHERE username=%s FOR UPDATE", (username,)).fetchone()
        if not user:
            error(404, "账号不存在")
        owner = user["owner_id"]
        if user["role"] != "member" or owner in ("master", actor["owner_id"]):
            error(403, "只能删除其他普通成员")
        db.execute("DELETE FROM workout_set WHERE workout_id IN (SELECT id FROM workout WHERE owner_id=%s)", (owner,))
        for table in ("pr_event", "workout", "exercise", "meal_entry", "food", "water_log", "diet_target", "diet_preferences",
                      "profile", "body_metric", "assessment", "meal_template", "diet_training_plan"):
            db.execute("DELETE FROM " + table + " WHERE owner_id=%s", (owner,))
        db.execute("DELETE FROM standalone_request WHERE key LIKE %s", (owner + "/%",))
        db.execute("DELETE FROM standalone_user WHERE owner_id=%s", (owner,))
    return {"ok": True}


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser()
    parser.add_argument("--reset-admin-from-env", action="store_true", required=True)
    parser.parse_args()
    reset_admin_from_env()
