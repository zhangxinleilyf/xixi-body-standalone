"""QR approval and one-time authorization-code exchange."""

import hashlib
import io
import secrets
from html import escape
from urllib.parse import urlencode, urlsplit, urlunsplit
from uuid import UUID, uuid4

import qrcode
import qrcode.image.svg
from fastapi import APIRouter, Depends, Request
from fastapi.responses import HTMLResponse, Response
from pydantic import BaseModel, Field

from .agent_connections import LIFETIME_MS, issue_connection
from .auth import error, now, require_user
from .db import connection

router = APIRouter()
PAIRING_MINUTES = 15
PAIRING_MS = PAIRING_MINUTES * 60 * 1000
CODE_MS = 60 * 1000
MAX_PENDING = 256


class PairingProof(BaseModel):
    scan_token: str = Field(pattern=r"^[A-Za-z0-9_-]{43}$")


class PollProof(BaseModel):
    poll_token: str = Field(pattern=r"^[A-Za-z0-9_-]{43}$")


def digest(value):
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def begin_pairing(*, client_id, redirect_uri, state, code_challenge, scopes, resource, issuer):
    # Both credentials are independent. A phone with the QR cannot obtain the OAuth code.
    identifier = uuid4()
    scan_token = secrets.token_urlsafe(32)
    poll_token = secrets.token_urlsafe(32)
    stamp = now()
    with connection() as db:
        db.execute("SELECT pg_advisory_xact_lock(775310002)")
        db.execute("DELETE FROM oauth_pairing WHERE expires_at<=%s", (stamp,))
        if db.execute("SELECT count(*) AS total FROM oauth_pairing").fetchone()["total"] >= MAX_PENDING:
            error(429, "配对请求过多，请稍后重试")
        db.execute(
            "INSERT INTO oauth_pairing (id,client_id,redirect_uri,state,code_challenge,resource,scopes,"
            "scan_hash,poll_hash,expires_at) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)",
            (identifier, client_id, redirect_uri, state, code_challenge, resource, list(scopes),
             digest(scan_token), digest(poll_token), stamp + PAIRING_MS),
        )
    scan_url = f"{issuer}/#" + urlencode({"agent_pairing": identifier, "scan_token": scan_token})
    qr = qrcode.make(scan_url, image_factory=qrcode.image.svg.SvgPathFillImage)
    svg = io.BytesIO()
    qr.save(svg)
    svg_markup = svg.getvalue().decode("utf-8")
    svg_markup = svg_markup[svg_markup.index("<svg"):]
    scan_href = escape(scan_url, quote=True)
    return HTMLResponse(f"""<!doctype html>
<html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>将 Codex 连接到 Loop Body</title>
<style>
body {{ margin:0; padding:24px; min-height:100vh; box-sizing:border-box; display:grid; place-items:center;
background:#f7f5f1; color:#1b2223; font:16px system-ui,sans-serif; }}
main {{ box-sizing:border-box; width:min(100%,480px); background:white; border-radius:24px;
padding:32px; text-align:center; }}
h1 {{ margin:0 0 16px; font-size:26px; }}
p {{ line-height:1.6; }} svg {{ width:min(100%,260px); height:auto; }}
a {{ color:#a33c16; }} #pair-status {{ color:#505957; }}
.pair-success {{ margin:0 auto 16px; width:58px; height:58px; display:grid; place-items:center;
border-radius:50%; background:#e5f3e9; color:#25643b; font-size:30px; }}
[hidden] {{ display:none; }}
</style>
<main data-pairing="{identifier}" data-poll-token="{poll_token}">
<section id="pair-instructions">
<h1>将 Codex 连接到 Loop Body</h1>
<p>在手机打开 Loop Body，点击右上角的扫一扫，确认授权。</p>
{svg_markup}
<a href="{scan_href}">打开授权确认页</a>
</section>
<section id="pair-complete" hidden>
<span class="pair-success" aria-hidden="true">✓</span>
<h1>授权成功</h1>
<a id="pair-return">返回插件页</a>
</section>
<p id="pair-status" role="status">等待手机确认，二维码自生成起 {PAIRING_MINUTES} 分钟内有效。</p>
</main>
<script src="./pairing.js" defer></script>
</html>""")


@router.get("/oauth/pairing.js")
def pairing_script():
    return Response("""const page = document.querySelector("main[data-pairing]");
const status = document.getElementById("pair-status");
const pendingMessage = status.textContent;
async function poll() {
  try {
    const response = await fetch("./pairing/" + page.dataset.pairing, {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({poll_token: page.dataset.pollToken})
    });
    if (response.status === 404) {
      status.textContent = "二维码已失效，请返回插件页重新发起连接。";
      return;
    }
    if (response.ok) {
      const result = await response.json();
      if (result.status === "approved") {
        document.getElementById("pair-instructions").hidden = true;
        document.getElementById("pair-complete").hidden = false;
        document.getElementById("pair-return").href = result.redirect_url;
        status.textContent = "手机已确认授权，正在返回插件页。";
        setTimeout(() => window.location.replace(result.redirect_url), 1600);
        return;
      }
      status.textContent = pendingMessage;
    }
  } catch {
    status.textContent = "连接暂时中断，正在重试。";
  }
  setTimeout(poll, 2000);
}
poll();
""", media_type="text/javascript")


@router.post("/oauth/pairing/{identifier}")
def poll_pairing(identifier: UUID, proof: PollProof):
    stamp = now()
    with connection() as db:
        row = db.execute(
            "SELECT * FROM oauth_pairing WHERE id=%s AND poll_hash=%s AND expires_at>%s FOR UPDATE",
            (identifier, digest(proof.poll_token), stamp),
        ).fetchone()
        if not row:
            error(404, "配对已失效")
        if not row["owner_id"]:
            return {"status": "pending"}
        code = digest("oauth-code:" + proof.poll_token)
        if row["code_hash"] is None:
            db.execute("UPDATE oauth_pairing SET code_hash=%s,expires_at=%s WHERE id=%s",
                       (digest(code), stamp + CODE_MS, identifier))
    params = {"code": code, "iss": row["resource"].removesuffix("/mcp/agent")}
    if row["state"] is not None:
        params["state"] = row["state"]
    target = urlsplit(row["redirect_uri"])
    query = target.query + "&" if target.query else ""
    return {"status": "approved", "redirect_url": urlunsplit(target._replace(query=query + urlencode(params)))}


def pairing_user(request: Request):
    if request.headers.get("authorization"):
        error(401, "请使用 Loop Body 登录会话确认配对")
    return require_user(request)


@router.get("/api/agent-pairing/{identifier}")
def describe_pairing(identifier: UUID, request: Request, user=Depends(pairing_user)):
    # Read the scan credential from a header to keep it out of access logs.
    proof = request.headers.get("x-loop-body-scan-proof", "")
    with connection() as db:
        row = db.execute(
            "SELECT scopes FROM oauth_pairing WHERE id=%s AND scan_hash=%s AND expires_at>%s AND owner_id IS NULL",
            (identifier, digest(proof), now()),
        ).fetchone()
    if not row:
        error(404, "配对码已失效或已使用")
    return {"ok": True, "client_name": "Codex（经 chatgpt.com 授权）", "scope": " ".join(row["scopes"])}


@router.post("/api/agent-pairing/{identifier}/approve")
def approve_pairing(identifier: UUID, proof: PairingProof, user=Depends(pairing_user)):
    stamp = now()
    with connection() as db:
        result = db.execute(
            "UPDATE oauth_pairing SET owner_id=%s WHERE id=%s AND scan_hash=%s AND expires_at>%s "
            "AND owner_id IS NULL AND EXISTS (SELECT 1 FROM standalone_user WHERE owner_id=%s AND active=1)",
            (user["owner_id"], identifier, digest(proof.scan_token), stamp, user["owner_id"]),
        )
        if not result.rowcount:
            error(404, "配对码已失效或已使用")
    return {"ok": True}


def exchange_code(*, code, client_id, redirect_uri, code_challenge, resource):
    with connection() as db:
        row = db.execute(
            "DELETE FROM oauth_pairing WHERE code_hash=%s AND client_id=%s AND redirect_uri=%s "
            "AND code_challenge=%s AND resource=%s AND expires_at>%s AND owner_id IS NOT NULL "
            "RETURNING owner_id,scopes",
            (digest(code), client_id, redirect_uri, code_challenge, resource, now()),
        ).fetchone()
        if not row:
            return None
        if not db.execute("SELECT 1 FROM standalone_user WHERE owner_id=%s AND active=1 FOR SHARE",
                          (row["owner_id"],)).fetchone():
            return None
        _, token = issue_connection(db, row["owner_id"], "codex", row["scopes"], resource=resource)
    return {"access_token": token, "token_type": "Bearer", "expires_in": LIFETIME_MS // 1000,
            "scope": " ".join(row["scopes"])}
