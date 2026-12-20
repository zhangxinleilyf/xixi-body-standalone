import json
import logging
import os
import re
import secrets
import threading
from functools import lru_cache
from uuid import uuid4

from fastapi import Request, Response
from psycopg.errors import UniqueViolation

from . import auth
from .db import connection

logger = logging.getLogger(__name__)
LIFETIME = 300
BINDING = ("bind", "replace-old", "replace-new")
PUBLIC = ("login", "register", "reset")
pending = {}
sends = {}
lock = threading.RLock()


class SmsProvider:
    def __init__(self, key, secret, sign, template, scheme):
        from alibabacloud_dypnsapi20170525.client import Client
        from alibabacloud_tea_openapi.models import Config
        self.client = Client(Config(access_key_id=key, access_key_secret=secret,
                                    endpoint="dypnsapi.aliyuncs.com", connect_timeout=3000, read_timeout=5000))
        self.sign = sign
        self.template = template
        self.scheme = scheme

    def call(self, method, request):
        try:
            result = method(request).body
        except Exception as exc:
            logger.warning("PNVS request failed (%s)", type(exc).__name__)
            auth.error(502, "短信认证服务暂不可用，请稍后重试")
        if result.code != "OK" or not result.success:
            auth.error(502, "短信认证服务暂不可用，请稍后重试")
        return result

    def send(self, phone, key):
        from alibabacloud_dypnsapi20170525.models import SendSmsVerifyCodeRequest
        self.call(self.client.send_sms_verify_code, SendSmsVerifyCodeRequest(
            country_code="86", phone_number=phone[3:], out_id=key, scheme_name=self.scheme,
            sign_name=self.sign, template_code=self.template, template_param=json.dumps({"code": "##code##", "min": "5"}),
            valid_time=LIFETIME, code_length=6, code_type=1, duplicate_policy=1, return_verify_code=False))

    def verify(self, phone, key, code):
        from alibabacloud_dypnsapi20170525.models import CheckSmsVerifyCodeRequest
        result = self.call(self.client.check_sms_verify_code, CheckSmsVerifyCodeRequest(
            country_code="86", phone_number=phone[3:], out_id=key, scheme_name=self.scheme, verify_code=code))
        return bool(result.model and result.model.verify_result == "PASS" and result.model.out_id == key)


@lru_cache(maxsize=1)
def sms_provider():
    if auth.totp.enabled():
        return None
    names = ("ACCESS_KEY_ID", "ACCESS_KEY_SECRET", "SIGN_NAME", "TEMPLATE_CODE")
    required = [os.getenv("BODY_SMS_" + suffix, "").strip() for suffix in names]
    scheme = os.getenv("BODY_SMS_SCHEME_NAME", "").strip() or None
    if not any(required) and not scheme:
        return None
    if not all(required):
        raise RuntimeError("短信认证配置不完整，请设置 AccessKey、签名和模板")
    return SmsProvider(*required, scheme)


def normalize(phone):
    raw = phone.strip() if isinstance(phone, str) else ""
    if not auth.PHONE.fullmatch(raw):
        auth.error(422, "请输入中国大陆手机号")
    return "+86" + raw[-11:]


def bound_phone(db, owner):
    row = db.execute("SELECT phone FROM standalone_phone_identity WHERE owner_id=%s", (owner,)).fetchone()
    return row["phone"] if row else None


def masked(phone):
    return phone[3:6] + "****" + phone[-4:] if phone else None


def issue(request, data, sms, owner=None):
    phone = normalize(data.get("phone"))
    purpose = data.get("purpose")
    if purpose not in (BINDING if owner else PUBLIC):
        auth.error(422, "请选择有效的短信验证用途")
    auth.verify_captcha(request, data)
    with connection() as db:
        account = auth.find_phone(db, phone, False)
    if purpose == "register" and account:
        auth.error(409, "该手机号已有账号，请使用短信验证码登录")
    reset_owner = account["owner_id"] if purpose == "reset" and account and account["active"] else None
    stamp = auth.now()
    client = auth.address(request)
    key = str(uuid4())
    with lock:
        for old in [k for k, entry in pending.items() if entry["until"] <= stamp]:
            del pending[old]
        for old in [k for k, (_, until, _) in sends.items() if until <= stamp]:
            del sends[old]
        limits = [("all", 60, 3600000), ("daily", 100, 86400000),
                  ("address:" + client, 15, 3600000), ("phone:" + phone, 5, 3600000)]
        counters = [(k, limit, sends.get(k, (0, stamp + period, 0))) for k, limit, period in limits]
        if len(pending) >= 256 or any(count >= limit or next_send > stamp for _, limit, (count, _, next_send) in counters):
            auth.error(429, "短信发送过于频繁，请稍后重试")
        for counter, _, (count, until, _) in counters:
            sends[counter] = count + 1, until, stamp + 60000 if counter.startswith("phone:") else 0
    if purpose != "reset" or reset_owner:
        sms.send(phone, key)
    with lock:
        for old in [k for k, entry in pending.items() if entry["phone"] == phone]:
            del pending[old]
        pending[key] = dict(phone=phone, purpose=purpose, client=client, owner=owner, reset_owner=reset_owner,
                            until=stamp + LIFETIME * 1000, attempts=0, busy=False, verified=False)
    return {"ok": True, "challengeId": key, "expiresIn": LIFETIME}


def complete(request, data, sms, purpose, owner=None, retain=False):
    phone = normalize(data.get("phone"))
    if purpose == "register":
        auth.display_name(data.get("displayName"))
    if purpose in ("register", "reset"):
        auth.validate_password(data.get("password"))
    key = data.get("challengeId")
    code = data.get("code")
    invalid = "短信验证码无效或已过期，请重新获取"
    with lock:
        entry = pending.get(key) if isinstance(key, str) else None
        if (not entry or entry["phone"] != phone or entry["purpose"] != purpose or entry["owner"] != owner
            or entry["client"] != auth.address(request) or entry["until"] <= auth.now()
            or not isinstance(code, str) or not re.fullmatch(r"[0-9]{6}", code)):
            auth.error(422, invalid)
        if entry["busy"]:
            auth.error(429, "正在验证，请稍后再试")
        entry["busy"] = True
        entry["attempts"] += 1
    try:
        if purpose == "reset" and not entry["reset_owner"]:
            auth.error(422, "短信验证码错误")
        match = entry["verified"] or sms.verify(phone, key, code)
        with lock:
            if pending.get(key) is not entry or entry["until"] <= auth.now():
                auth.error(422, invalid)
            if not match:
                auth.error(422, "短信验证码错误")
            if retain:
                entry["verified"] = True
            else:
                del pending[key]
        return phone, entry["reset_owner"]
    finally:
        with lock:
            entry["busy"] = False
            if entry["attempts"] >= 5 and not entry["verified"] and pending.get(key) is entry:
                del pending[key]


@auth.router.get("/api/auth/phone/binding")
def binding(request: Request):
    user = auth.require_user(request)
    with connection() as db:
        current = bound_phone(db, user["owner_id"])
    return {"ok": True, "enabled": sms_provider() is not None, "bound": bool(current), "maskedPhone": masked(current)}


@auth.router.post("/api/auth/phone/{action}")
def phone_action(request: Request, response: Response, action: str, data: dict):
    sms = sms_provider()
    if not sms or action not in ("send", "register", "login", "reset", "bind", "replace"):
        auth.error(404, "手机号认证未启用或接口不存在")
    purpose = data.get("purpose") if action == "send" else action
    if purpose in (*BINDING, "replace"):
        return bind_action(request, data, sms, action, purpose)
    if action == "send":
        return issue(request, data, sms)
    phone, reset_owner = complete(request, data, sms, purpose)
    if purpose == "register":
        hashed = auth.password_hash(data["password"])
        try:
            with connection() as db:
                owner = str(uuid4())
                user = auth.insert_account(db, owner, "member-" + secrets.token_hex(11), auth.display_name(data["displayName"]), hashed, "member")
                db.execute("INSERT INTO standalone_phone_identity (phone,owner_id) VALUES (%s,%s)", (phone, owner))
        except UniqueViolation:
            auth.error(409, "此手机号已注册")
    elif purpose == "reset":
        hashed = auth.password_hash(data["password"])
        with connection() as db:
            user = db.execute("SELECT * FROM standalone_user WHERE owner_id=%s FOR UPDATE", (reset_owner,)).fetchone()
            if not user or not user["active"] or bound_phone(db, reset_owner) != phone:
                auth.error(422, "短信验证码无效或已过期，请重新获取")
            db.execute("UPDATE standalone_user SET password_hash=%s WHERE owner_id=%s", (hashed, reset_owner))
            auth.revoke(db, reset_owner)
        return {"ok": True}
    else:
        with connection() as db:
            user = auth.find_phone(db, phone)
        if not user:
            auth.error(422, "该手机号尚未注册或账号不可用")
    return auth.sign_in(request, response, user, phone=phone)


def bind_action(request, data, sms, action, purpose):
    user = auth.require_user(request)
    owner = user["owner_id"]
    with connection() as db:
        current = bound_phone(db, owner)
    if purpose == "bind" and current:
        auth.error(409, "当前账号已绑定手机号")
    if purpose != "bind" and not current:
        auth.error(409, "当前账号尚未绑定手机号")
    if action == "send":
        phone = normalize(data.get("phone"))
        if purpose == "replace-old" and current != phone:
            auth.error(422, "请输入当前绑定的手机号")
        if purpose == "replace-new" and current == phone:
            auth.error(422, "新手机号须与当前号码不同")
        return issue(request, data, sms, owner)
    if action == "replace":
        old = normalize(data.get("oldPhone"))
        if current != old:
            auth.error(422, "请输入当前绑定的手机号")
        complete(request, {"phone": old, "challengeId": data.get("oldChallengeId"), "code": data.get("oldCode")},
                 sms, "replace-old", owner, retain=True)
        phone, _ = complete(request, data, sms, "replace-new", owner)
    else:
        phone, _ = complete(request, data, sms, "bind", owner)
    try:
        with connection() as db:
            active = db.execute("SELECT active FROM standalone_user WHERE owner_id=%s FOR UPDATE", (owner,)).fetchone()
            live = db.execute("SELECT 1 FROM standalone_session WHERE token_hash=%s AND expires_at>%s",
                              (auth.digest(auth.token(request)), auth.now())).fetchone()
            if not active or not active["active"] or not live:
                auth.error(403, "当前会话无法绑定手机号")
            if bound_phone(db, owner) != current:
                auth.error(409, "当前绑定已变化，请刷新后重试")
            if action == "replace":
                db.execute("UPDATE standalone_phone_identity SET phone=%s WHERE owner_id=%s", (phone, owner))
            else:
                db.execute("INSERT INTO standalone_phone_identity (phone,owner_id) VALUES (%s,%s)", (phone, owner))
    except UniqueViolation:
        auth.error(409, "此手机号已关联其他账号")
    return {"ok": True, "bound": True, "maskedPhone": masked(phone)}
