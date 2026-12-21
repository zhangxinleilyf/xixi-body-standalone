"""Account-owned credentials for Loop Body MCP connections."""
import hashlib
import os
import re
import secrets
from typing import Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field

from .auth import error, now, require_user
from .db import connection
from .mcp_config import configured_resource

router = APIRouter(prefix="/api/auth/ai-connections")
LIFETIME_MS = 90 * 24 * 60 * 60 * 1000
TOKEN_FORMAT = re.compile(r"lb_agent_[A-Za-z0-9_-]{43}")
FIELDS = "id, agent, scopes, created_at, expires_at, revoked_at"


class NewConnection(BaseModel):
    agent: Literal["codex"]
    scopes: list[Literal["read", "write"]] = Field(min_length=1, max_length=2)


def _digest(token):
    return hashlib.sha256(token.encode("ascii")).hexdigest()


def _public(row):
    return {
        "id": str(row["id"]), "agent": row["agent"], "scopes": row["scopes"],
        "createdAt": row["created_at"], "expiresAt": row["expires_at"],
        "revokedAt": row["revoked_at"],
    }


def issue_connection(db, owner_id, agent, scopes, resource=None):
    created = now()
    token = "lb_agent_" + secrets.token_urlsafe(32)
    row = db.execute(
        f"INSERT INTO agent_connection (id, owner_id, agent, scopes, token_hash, created_at, expires_at, resource) "
        f"VALUES (%s,%s,%s,%s,%s,%s,%s,%s) RETURNING {FIELDS}",
        (uuid4(), owner_id, agent, scopes, _digest(token), created, created + LIFETIME_MS, resource),
    ).fetchone()
    return row, token


@router.get("")
def list_connections(request: Request, user=Depends(require_user)):
    with connection() as db:
        rows = db.execute(
            f"SELECT {FIELDS} FROM agent_connection WHERE owner_id=%s ORDER BY created_at DESC, id",
            (user["owner_id"],),
        ).fetchall()
    origin = request.app.state.public_origin
    url = os.getenv("BODY_MCP_PUBLIC_URL")
    resource = configured_resource() if url else None
    return {"ok": True, "connections": [_public(row) for row in rows],
            "serverUrl": resource, "enabled": bool(resource or not origin), "scanAvailable": bool(origin and resource)}


@router.post("", status_code=201)
def create_connection(data: NewConnection, user=Depends(require_user)):
    if len(set(data.scopes)) != len(data.scopes):
        error(422, "权限范围不能重复")
    resource = configured_resource()
    with connection() as db:
        row, token = issue_connection(db, user["owner_id"], data.agent, data.scopes, resource=resource)
    return {"ok": True, "connection": _public(row), "token": token}


@router.delete("/{identifier}")
def revoke_connection(identifier: UUID, user=Depends(require_user)):
    with connection() as db:
        result = db.execute(
            "UPDATE agent_connection SET revoked_at=COALESCE(revoked_at,%s) WHERE id=%s AND owner_id=%s",
            (now(), identifier, user["owner_id"]),
        )
        if not result.rowcount:
            error(404, "找不到该助手连接")
    return {"ok": True}


@router.delete("/{identifier}/record")
def delete_revoked_connection(identifier: UUID, user=Depends(require_user)):
    with connection() as db:
        result = db.execute(
            "DELETE FROM agent_connection WHERE id=%s AND owner_id=%s AND revoked_at IS NOT NULL",
            (identifier, user["owner_id"]),
        )
        if not result.rowcount:
            error(404, "找不到可删除的已撤销连接")
    return {"ok": True}


def authenticate_agent(token, resource=None):
    if not isinstance(token, str) or not TOKEN_FORMAT.fullmatch(token):
        return None
    with connection() as db:
        return db.execute(
            "SELECT c.owner_id, c.scopes FROM agent_connection c JOIN standalone_user u USING (owner_id) "
            "WHERE c.token_hash=%s AND c.revoked_at IS NULL AND c.expires_at>%s AND u.active=1 "
            "AND c.resource IS NOT DISTINCT FROM %s",
            (_digest(token), now(), resource),
        ).fetchone()
