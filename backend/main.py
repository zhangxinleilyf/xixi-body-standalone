from contextlib import asynccontextmanager
import json
import logging
import os
import time
from pathlib import Path
from urllib.parse import urlsplit

from anyio.to_thread import current_default_thread_limiter
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from starlette.exceptions import HTTPException

from .review_content import MAX_REVIEW_REQUEST_BYTES
from . import review_jobs, personal_catalog_edit, member_ai, member_jobs, feedback
from . import admin_exercises, agent_connections, api, auth, db, deploy, desktop, exercise_image_jobs, mcp, oauth, oauth_pairing, phone, public_exercise_images


WEB = Path(__file__).resolve().parents[1] / "web"
ASSETS = {
    "index.html": "text/html",
    "app.js": "text/javascript",
    "app.css": "text/css",
    "mark.svg": "image/svg+xml",
    "mark.png": "image/png",
    "manifest.webmanifest": "application/manifest+json",
    "apple-touch-icon.png": "image/png",
    "app-icon-192.png": "image/png",
    "app-icon-512.png": "image/png",
    **{f"{name}.webp": "image/webp" for name in ("trail", "climb", "strength", "coast", "cycle", "stretch")},
}
LOG = logging.getLogger(__name__)
SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
    "Content-Security-Policy": (
        "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; "
        "font-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; "
        "form-action 'self'; object-src 'none'"
    ),
}


def configured_origin():
    if os.getenv("BODY_PUBLIC_MODE") != "true":
        return None
    value = os.getenv("BODY_PUBLIC_ORIGIN", "")
    origin = urlsplit(value)
    if origin.scheme != "https" or not origin.hostname or origin.username or value != f"https://{origin.netloc}":
        raise RuntimeError("BODY_PUBLIC_ORIGIN 必须是完整 HTTPS 源，不含路径及结尾斜杠")
    return origin


@asynccontextmanager
async def lifespan(app):
    app.state.public_origin = configured_origin()
    if thread_limit := os.getenv("BODY_THREAD_LIMIT"):
        current_default_thread_limiter().total_tokens = int(thread_limit)
    db.init_db()
    deploy.init_deploy_db()
    auth.bootstrap()
    from .teres_backfill import backfill_public
    backfill_public()
    member_ai.init_db()
    member_jobs.init_db()
    feedback.init_db()
    from . import deploy_notes
    with db.connection() as conn:
        deployed=conn.execute("SELECT id,tag,action FROM deploy_task WHERE status='success' ORDER BY id DESC LIMIT 1").fetchone()
        if deployed:
            feedback.record_deployment(conn,deployed["tag"],deployed["id"],deployed["action"],deploy_notes.verified_ancestor_tags(deployed["tag"]))
    stop,threads=member_jobs.start_workers()
    try:
        yield
    finally:
        stop.set()
        for thread in threads:
            thread.join(timeout=0.3)


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


def error_response(status, message):
    return JSONResponse({"ok": False, "error": message}, status_code=status)


@app.exception_handler(HTTPException)
async def http_error(request, error):
    defaults = {"Not Found": "未找到接口", "Method Not Allowed": "不支持这个操作"}
    response = error_response(error.status_code, defaults.get(error.detail, error.detail))
    if error.headers:
        response.headers.update(error.headers)
    return response


@app.exception_handler(RequestValidationError)
async def validation_error(request, error):
    return error_response(422, "请检查请求参数")


def reject_request(request):
    path, method, headers = request.scope["path"], request.method, request.headers
    if not path.startswith("/") or any(ord(char) < 32 or ord(char) == 127 for char in path):
        return error_response(400, "无效请求路径")
    if path == "/healthz":
        return None
    origin = request.app.state.public_origin
    incoming_origin = headers.get("origin")
    safe_method = method in {"GET", "HEAD"}
    agent_mcp = path in {"/mcp/agent", "/mcp/desktop"}
    oauth_client = method == "POST" and path in {"/oauth/register", "/oauth/token"}
    desktop_client = method == "POST" and (
        path in {"/api/desktop/pair/start", "/api/desktop/pair/claim", "/api/desktop/poll", "/api/desktop/offline"}
        or (path.startswith(("/api/desktop/results/", "/api/desktop/progress/")) and path.count("/") == 4)
        or (path.startswith(("/api/desktop/exercise-images/results/","/api/desktop/food-images/results/","/api/desktop/reviews/results/")) and path.count("/") == 5)
    )
    if origin:
        expected = f"https://{origin.netloc}"
        if (
            headers.get("host") != origin.netloc
            or (request.url.scheme != "https" and headers.get("x-forwarded-proto") != "https")
            or (incoming_origin != expected and (incoming_origin is not None or not (safe_method or agent_mcp or oauth_client or desktop_client)))
        ):
            return error_response(403, "公网模式只接受配置域名的 HTTPS 同源请求")
        oauth_token = method == "POST" and path == "/oauth/token"
        if path.rstrip("/") == "/mcp" or ("authorization" in headers and not (agent_mcp or oauth_token or desktop_client)):
            return error_response(404, "未找到接口")
    if path.startswith("/api/") or path == "/mcp" or agent_mcp:
        try:
            supplied = urlsplit(incoming_origin) if incoming_origin else None
        except ValueError:
            return error_response(403, "只允许同源请求")
        if headers.get("sec-fetch-site") not in {None, "same-origin", "none"} or (
            supplied and (supplied.scheme not in {"http", "https"} or supplied.netloc != headers.get("host"))
        ):
            return error_response(403, "只允许同源请求")
    return None


def response_headers(response, request):
    auth.refresh_renewed_cookie(request, response)
    response.headers.update(SECURITY_HEADERS)
    if request.app.state.public_origin and request.url.path != "/healthz":
        response.headers["Strict-Transport-Security"] = "max-age=31536000"
    if "cache-control" not in response.headers:
        response.headers["Cache-Control"] = "no-store"
    return response


@app.middleware("http")
async def request_contract(request: Request, call_next):
    response = reject_request(request)
    path = request.scope["path"]
    if response is None and path.startswith("/api/desktop/") and not desktop.enabled() and not desktop.member_request(request):
        response = error_response(404, "AI 记录未启用")
    if response is None and path.startswith("/api/") and request.method not in {"GET", "HEAD"}:
        limit = 4096 if path.startswith("/api/auth/") or path.startswith("/api/users") else 65536
        if request.method == "POST" and (path == api.PANEL + "/assessment" or path.startswith("/api/desktop/reviews/results/") or (path.startswith("/api/desktop/reviews/jobs/") and path.endswith("/save"))):
            limit = MAX_REVIEW_REQUEST_BYTES
        if request.method == "POST" and path == "/api/feedback/uploads":
            limit = 300000
        if request.method == "POST" and path == "/api/desktop/messages":
            limit = 8_010_000
        if request.method == "POST" and (
            path.startswith("/api/desktop/results/")
            or (path.startswith("/api/desktop/messages/") and path.endswith("/confirm"))
        ):
            limit = 1_410_000
        if request.method == "POST" and path.startswith(("/api/desktop/exercise-images/results/","/api/desktop/food-images/results/")) and path.count("/") == 5:
            limit = 8_010_000
        if request.method == "POST" and path.startswith(("/api/admin/exercises/", "/api/personal/exercises/", "/api/personal/foods/")) and path.endswith("/image") and path.count("/") == 5:
            limit = 8_010_000
        media_type = request.headers.get("content-type", "").partition(";")[0].strip().lower()
        content_length = request.headers.get("content-length", "")
        if media_type != "application/json":
            response = error_response(415, "请发送 JSON")
        elif content_length.isdecimal() and int(content_length) > limit:
            response = error_response(413, "请求内容太大")
        else:
            # Starlette caches this body for the downstream route.
            raw = await request.body()
            if len(raw) > limit:
                response = error_response(413, "请求内容太大")
            else:
                try:
                    if not isinstance(json.loads(raw), dict):
                        raise ValueError
                except (UnicodeDecodeError, ValueError):
                    response = error_response(400, "需要有效的 JSON 对象")
    if response is None:
        try:
            response = await call_next(request)
        except Exception:
            LOG.exception("Request failed: %s %s", request.method, path)
            response = error_response(500, "暂时无法处理，如已尝试写入，请先核对记录")
    return response_headers(response, request)


@app.get("/healthz")
def health():
    with db.connection() as conn:
        conn.execute("SELECT 1")
    return {"ok": True}


@app.get("/api/time")
async def server_time():
    # 只返回用于主题校准的公共时钟，不读取数据库或用户数据。
    return {"ok": True, "epochMs": time.time_ns() // 1_000_000, "timeZone": "Asia/Shanghai"}


def _asset(name):
    path = WEB / name
    if not path.is_file():
        raise HTTPException(404, "未找到接口")
    return FileResponse(
        path,
        media_type=ASSETS[name],
        headers={"Cache-Control": "private, max-age=86400" if name.endswith(".webp") else "no-cache"},
    )


@app.get("/")
def index():
    return _asset("index.html")


app.include_router(auth.router)
app.include_router(agent_connections.router)
app.include_router(oauth.router)
app.include_router(oauth_pairing.router)
app.include_router(api.router)
app.include_router(admin_exercises.router)
app.include_router(public_exercise_images.router)
app.include_router(mcp.router)
app.include_router(desktop.router)
app.include_router(exercise_image_jobs.router)
app.include_router(review_jobs.router)
app.include_router(personal_catalog_edit.router)
app.include_router(deploy.router)
app.include_router(member_ai.router)
app.include_router(feedback.router)


@app.get("/{asset}")
def static_asset(asset: str):
    if asset not in ASSETS:
        raise HTTPException(404, "未找到接口")
    return _asset(asset)
