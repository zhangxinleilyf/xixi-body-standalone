"""OAuth authorization for ChatGPT's Loop Body MCP connection."""
import base64
import hashlib
import json
import logging
import os
import re
import secrets
from urllib.parse import parse_qsl, urlencode, urlsplit

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse, RedirectResponse
from starlette.concurrency import run_in_threadpool

from .db import connection
from .oauth_pairing import begin_pairing, exchange_code

router = APIRouter()
LOG = logging.getLogger("uvicorn.error")
AUTH_METHODS = ["client_secret_basic", "client_secret_post", "none"]
SCOPES = ["read", "write"]
VERIFIER = re.compile(r"[A-Za-z0-9._~-]{43,128}")
CHALLENGE = re.compile(r"[A-Za-z0-9_-]{43}")
CALLBACK = re.compile(
    r"https://chatgpt\.com/(?:connector_platform_oauth_redirect|connector/oauth/[A-Za-z0-9_-]{1,128})"
)
HEADERS = {"Cache-Control": "no-store", "Pragma": "no-cache", "Referrer-Policy": "no-referrer"}


def endpoints():
    resource = os.environ.get("BODY_MCP_PUBLIC_URL", "")
    try:
        url = urlsplit(resource)
        port = url.port
    except ValueError:
        raise HTTPException(503, "Invalid MCP endpoint configuration") from None
    local = url.hostname in {"localhost", "127.0.0.1", "::1"}
    valid_scheme = url.scheme == "https" or (local and url.scheme == "http")
    if not resource:
        raise HTTPException(404)
    if (not valid_scheme or not url.hostname or url.username or url.password
            or url.query or url.fragment or url.path != "/mcp/agent"
            or not re.fullmatch(r"[A-Za-z0-9.\[\]:-]+", url.netloc)
            or port == 0 or resource != f"{url.scheme}://{url.netloc}{url.path}"):
        raise HTTPException(503, "Invalid MCP endpoint configuration")
    return f"{url.scheme}://{url.netloc}", resource


def challenge(request=None):
    try:
        issuer, _ = endpoints()
    except HTTPException:
        return {"WWW-Authenticate": "Bearer"}
    return {
        "WWW-Authenticate": f'Bearer resource_metadata="{issuer}/.well-known/oauth-protected-resource/mcp/agent"'
    }


@router.get("/.well-known/oauth-protected-resource")
@router.get("/.well-known/oauth-protected-resource/mcp/agent")
def protected_resource():
    issuer, resource = endpoints()
    return {
        "resource": resource,
        "authorization_servers": [issuer],
        "scopes_supported": SCOPES,
        "bearer_methods_supported": ["header"],
    }


@router.get("/.well-known/oauth-authorization-server")
def authorization_server():
    issuer, _ = endpoints()
    return {
        "issuer": issuer,
        "authorization_endpoint": issuer + "/oauth/authorize",
        "registration_endpoint": issuer + "/oauth/register",
        "token_endpoint": issuer + "/oauth/token",
        "response_types_supported": ["code"],
        "grant_types_supported": ["authorization_code"],
        "token_endpoint_auth_methods_supported": AUTH_METHODS,
        "code_challenge_methods_supported": ["S256"],
        "scopes_supported": SCOPES,
    }


def oauth_error(code, description, status=400):
    return JSONResponse(
        {"error": code, "error_description": description},
        status_code=status,
        headers=HEADERS,
    )


async def bounded_body(request, maximum):
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > maximum:
            raise ValueError("Oversized request")
        body.extend(chunk)
    return body


@router.post("/oauth/register", status_code=201)
async def register(request: Request):
    endpoints()
    try:
        body = json.loads(await bounded_body(request, 8192))
    except (ValueError, UnicodeError):
        return oauth_error("invalid_client_metadata", "Invalid client metadata")
    if not isinstance(body, dict):
        return oauth_error("invalid_client_metadata", "Invalid client metadata")
    redirects = body.get("redirect_uris")
    if (not isinstance(redirects, list) or not 1 <= len(redirects) <= 4
            or not all(isinstance(uri, str) and CALLBACK.fullmatch(uri) for uri in redirects)
            or len(set(redirects)) != len(redirects)):
        LOG.info("DCR rejected: redirect metadata")
        return oauth_error("invalid_redirect_uri", "Use the exact ChatGPT OAuth callback URL")
    auth_method = body.get("token_endpoint_auth_method", "client_secret_basic")
    grants = body.get("grant_types", ["authorization_code"])
    if (auth_method not in AUTH_METHODS
            or not isinstance(grants, list) or "authorization_code" not in grants
            or any(grant not in ("authorization_code", "refresh_token") for grant in grants)
            or body.get("response_types", ["code"]) != ["code"]):
        LOG.info("DCR rejected: authentication or grant metadata")
        return oauth_error("invalid_client_metadata", "Authorization code with PKCE is required")
    client_id = secrets.token_urlsafe(24)
    client_secret = secrets.token_urlsafe(32) if auth_method != "none" else None
    secret_hash = secret_digest(client_secret) if client_secret else None
    # Use the verified redirect origin as the client label, never a supplied display name.
    client_name = "ChatGPT"
    def save_client():
        with connection() as db:
            db.execute("INSERT INTO oauth_client (id, name, redirects, auth_method, secret_hash) VALUES (%s,%s,%s,%s,%s)",
                       (client_id, client_name, redirects, auth_method, secret_hash))

    await run_in_threadpool(save_client)
    result = {
        "client_id": client_id, "client_name": client_name, "redirect_uris": redirects,
        "token_endpoint_auth_method": auth_method, "grant_types": ["authorization_code"],
        "response_types": ["code"],
    }
    if client_secret:
        result.update(client_secret=client_secret, client_secret_expires_at=0)
    return JSONResponse(result, status_code=201, headers=HEADERS)


def secret_digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def authenticate_client(client_id, supplied_method, client_secret):
    with connection() as db:
        client = db.execute("SELECT auth_method,secret_hash FROM oauth_client WHERE id=%s", (client_id,)).fetchone()
    if not client or client["auth_method"] != supplied_method:
        return False
    return supplied_method == "none" or (
        bool(client_secret) and bool(client["secret_hash"])
        and secrets.compare_digest(client["secret_hash"], secret_digest(client_secret))
    )


@router.get("/oauth/authorize")
def authorize(request: Request):
    issuer, resource = endpoints()
    params = request.query_params
    if len(params.multi_items()) != len(params):
        return oauth_error("invalid_request", "Duplicate authorization parameters")
    client_id = params.get("client_id", "")
    redirect_uri = params.get("redirect_uri", "")
    if len(client_id) != 32 or not CALLBACK.fullmatch(redirect_uri):
        return oauth_error("invalid_request", "Invalid client or callback")
    with connection() as db:
        client = db.execute(
            "SELECT 1 FROM oauth_client WHERE id=%s AND %s=ANY(redirects)",
            (client_id, redirect_uri),
        ).fetchone()
    if client is None:
        return oauth_error("invalid_request", "Unregistered client or callback")

    state = params.get("state")
    if state is not None and len(state) > 1024:
        return oauth_error("invalid_request", "Invalid state")

    def redirect_error(code):
        data = {"error": code}
        if "state" in params:
            data["state"] = state
        return RedirectResponse(redirect_uri + "?" + urlencode(data), status_code=303, headers=HEADERS)

    if params.get("response_type") != "code":
        return redirect_error("unsupported_response_type")
    if params.get("resource", resource) != resource:
        return redirect_error("invalid_target")
    code_challenge = params.get("code_challenge", "")
    if params.get("code_challenge_method") != "S256" or not CHALLENGE.fullmatch(code_challenge):
        return redirect_error("invalid_request")
    scopes = list(dict.fromkeys(params.get("scope", "read").split()))
    if not scopes or any(scope not in SCOPES for scope in scopes):
        return redirect_error("invalid_scope")
    return begin_pairing(
        client_id=client_id, redirect_uri=redirect_uri,
        state=state, code_challenge=code_challenge, scopes=scopes, resource=resource, issuer=issuer,
    )


@router.post("/oauth/token")
async def token(request: Request):
    _, resource = endpoints()
    if request.headers.get("content-type", "").split(";", 1)[0] != "application/x-www-form-urlencoded":
        return oauth_error("invalid_request", "Use form-encoded token parameters")
    try:
        fields = parse_qsl((await bounded_body(request, 8192)).decode("utf-8"),
                           keep_blank_values=True, max_num_fields=16, errors="strict")
    except (ValueError, UnicodeError):
        return oauth_error("invalid_request", "Invalid token parameters")
    data = dict(fields)
    if len(data) != len(fields):
        return oauth_error("invalid_request", "Duplicate token parameters")
    client_id = data.get("client_id", "")
    client_secret = data.get("client_secret")
    supplied_method = "client_secret_post" if client_secret is not None else "none"
    authorization = request.headers.get("authorization")
    if authorization:
        scheme, _, credentials = authorization.partition(" ")
        try:
            if scheme.lower() != "basic" or client_secret is not None or len(credentials) > 512:
                raise ValueError
            basic_id, client_secret = base64.b64decode(credentials, validate=True).decode("ascii").split(":", 1)
            if client_id and client_id != basic_id:
                raise ValueError
            client_id = basic_id
            supplied_method = "client_secret_basic"
        except (ValueError, UnicodeError):
            return oauth_error("invalid_client", "Invalid OAuth client credentials", 401)
    if not re.fullmatch(r"[A-Za-z0-9_-]{32}", client_id) or not await run_in_threadpool(
        authenticate_client, client_id, supplied_method, client_secret
    ):
        return oauth_error("invalid_client", "Invalid OAuth client credentials", 401)
    if data.get("grant_type") != "authorization_code":
        return oauth_error("unsupported_grant_type", "Use the authorization code grant")
    if data.get("resource", resource) != resource:
        return oauth_error("invalid_target", "Requested MCP resource does not match")
    verifier = data.get("code_verifier", "")
    code = data.get("code", "")
    redirect_uri = data.get("redirect_uri", "")
    if (not VERIFIER.fullmatch(verifier) or not code or len(code) > 256
            or len(client_id) != 32 or not CALLBACK.fullmatch(redirect_uri)):
        return oauth_error("invalid_grant", "Invalid authorization code or PKCE verifier")
    code_challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest()).decode("ascii").rstrip("=")
    result = await run_in_threadpool(
        exchange_code, code=code, client_id=client_id, redirect_uri=redirect_uri,
        code_challenge=code_challenge, resource=resource,
    )
    if result is None:
        return oauth_error("invalid_grant", "Invalid or expired authorization code")
    return JSONResponse(result, headers=HEADERS)
