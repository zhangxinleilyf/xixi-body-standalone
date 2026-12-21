"""Canonical MCP resource and OAuth issuer URLs, including a reverse-proxy subpath."""
import os
import re
from urllib.parse import urlsplit

from fastapi import HTTPException

MCP_PATH = "/mcp/agent"


def endpoints():
    resource = os.getenv("BODY_MCP_PUBLIC_URL", "")
    if not resource:
        raise HTTPException(404, "MCP 未启用")
    try:
        url = urlsplit(resource)
        port = url.port
    except ValueError:
        raise HTTPException(503, "Invalid MCP endpoint configuration") from None
    origin = f"{url.scheme}://{url.netloc}"
    local = url.hostname in {"localhost", "127.0.0.1", "::1"}
    prefix = url.path[:-len(MCP_PATH)] if url.path.endswith(MCP_PATH) else None
    if (not (url.scheme == "https" or (local and url.scheme == "http"))
            or not url.hostname or url.username or url.password or url.query or url.fragment
            or not re.fullmatch(r"[A-Za-z0-9.\[\]:-]+", url.netloc) or port == 0
            or prefix is None or not re.fullmatch(r"(?:/[A-Za-z0-9_-]+)*", prefix)
            or resource != origin + url.path
            or (os.getenv("BODY_PUBLIC_MODE") == "true" and origin != os.getenv("BODY_PUBLIC_ORIGIN"))):
        raise HTTPException(503, "Invalid MCP endpoint configuration")
    return origin + prefix, resource


def metadata_url(resource):
    url = urlsplit(resource)
    return f"{url.scheme}://{url.netloc}/.well-known/oauth-protected-resource{url.path}"


def configured_resource():
    if os.getenv("BODY_MCP_PUBLIC_URL"):
        return endpoints()[1]
    if os.getenv("BODY_PUBLIC_MODE") == "true":
        raise HTTPException(404, "MCP 未启用")
    return None
