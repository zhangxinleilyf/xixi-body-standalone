"""Owner-scoped exact catalogue selection and explainable fuzzy suggestions for MCP."""
import hashlib
import json
import re
from difflib import SequenceMatcher

from fastapi import HTTPException
from . import catalog, public_exercises
from .db import connection
from .store import catalog_key


def _keys(row):
    return {catalog_key(row["name"]), *(catalog_key(a) for a in re.split(r"[,，、;；|/]+", row.get("alias") or "") if a.strip())}


def _rows(conn, owner):
    # Account projections are the exact definitions which record writes use.
    rows=conn.execute("""SELECT e.id,e.name,e.alias,e.muscle,e.equipment,e.public_exercise_id,e.archived,e.merged_into_id
        FROM exercise e WHERE e.owner_id=%s ORDER BY e.name,e.id""",(owner,)).fetchall()
    # Also include canonical public definitions lacking an account projection.
    rows+=conn.execute("""SELECT NULL::bigint AS id,p.name,p.alias,p.muscle,p.equipment,p.id AS public_exercise_id,p.archived,NULL::bigint AS merged_into_id
        FROM public_exercise p WHERE NOT EXISTS(SELECT 1 FROM exercise e WHERE e.owner_id=%s AND e.public_exercise_id=p.id)
        ORDER BY p.name,p.id""",(owner,)).fetchall()
    return rows


def _view(row, reason):
    return {"name":row["name"],"alias":row["alias"],"muscle":row["muscle"],"equipment":row["equipment"],
            "scope":"public" if row["public_exercise_id"] else "personal", "reason":reason,
            "available":not row["archived"] and not row["merged_into_id"] and row["id"] is not None}


def _query(conn, owner, query, limit=8):
    wanted=catalog_key(query)
    rows=_rows(conn,owner)
    # Literal name first, then normalized name; only then exact aliases.
    active=[r for r in rows if not r["archived"] and not r["merged_into_id"]]
    literal=[r for r in active if r["name"]==query.strip()]
    normalized=[r for r in active if catalog_key(r["name"])==wanted]
    aliases=[r for r in active if wanted in _keys(r)]
    blocked=[r for r in rows if (r["archived"] or r["merged_into_id"]) and wanted in _keys(r)]
    blocked_name=any(catalog_key(r["name"])==wanted for r in blocked)
    exact=literal or normalized or ([] if blocked_name else aliases)
    ranked=[]
    for row in ([] if len(exact)==1 else active):
        if row in exact:continue
        keys=_keys(row)
        contained=any(wanted in k or k in wanted for k in keys if k)
        score=max((SequenceMatcher(None,wanted,k,autojunk=False).ratio() for k in keys),default=0)
        if contained or score>=0.45:
            ranked.append((1 if contained else 0,score,row["name"],row))
    ranked.sort(key=lambda x:(-x[0],-x[1],x[2]))
    near=[_view(r,"名称或别名包含关键词" if contains else "名称或别名字符相似") for contains,_,_,r in ranked[:limit]]
    reason="精确名称" if literal or normalized else "精确别名"
    output={"query":query,"status":"exact" if len(exact)==1 else "ambiguous" if exact else "archived" if blocked else "no_exact",
            "exact":[_view(r,reason) for r in exact],"candidates":near,
            "archived":[_view(r,"已归档或合并，不可作为新动作") for r in blocked[:limit]]}
    if not exact and not blocked:
        output["createPlanToken"]=_token(owner,wanted,[_view(r,"名称或别名包含关键词" if contains else "名称或别名字符相似") for contains,_,_,r in ranked[:8]])
        output["instruction"]="近似候选不是同一动作；请让用户选择。仅在用户明确确认无合适动作、同意新建后，用 createPlanToken 创建个人动作。"
    else:
        output["instruction"]="请使用精确候选的完整名称；若有多个候选或含义不同必须由用户选择。"
    return output,exact


def _token(owner,key,candidates):
    return hashlib.sha256(json.dumps([owner,key,candidates],ensure_ascii=False,sort_keys=True).encode()).hexdigest()


def search(owner, query, limit=8):
    with connection() as conn:
        return _query(conn,owner,query,limit)[0]


def _error(result):
    # Error text is valid MCP and contains structured candidates for clients which
    # do not expose structuredContent for tool errors.
    return HTTPException(409,json.dumps(result,ensure_ascii=False))


def canonicalize_workout(conn, owner, data):
    conn.execute("SELECT pg_advisory_xact_lock_shared(hashtextextended('public-exercise-catalogue',0))")
    # Follow the existing workout lock order: public shared, owner/day, then rows.
    conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s,0))",(owner+"/"+data["date"],))
    out=[]
    for exercise in data["exercises"]:
        result,exact=_query(conn,owner,exercise["name"])
        if result["status"]!="exact" or not exact[0]["id"]:
            raise _error(result)
        row=exact[0]
        # Existing definition is canonical; never change metadata based on a
        # model's guesses. A physical row lock avoids concurrent archive/rename.
        target=conn.execute("SELECT id,name FROM exercise WHERE owner_id=%s AND id=%s AND archived=0 AND merged_into_id IS NULL FOR UPDATE",(owner,row["id"])).fetchone()
        if not target:raise HTTPException(409,"动作定义已变化，请重新查询")
        out.append({**{k:v for k,v in exercise.items() if k not in ("muscle","equipment","name")},"name":target["name"]})
    return {**data,"exercises":out}


def create_personal(owner,data):
    # Existing exact rows are safely returned as duplicate (including older
    # clients), but creation requires a search token and affirmative consent.
    confirmed=data.pop("confirmed",False)
    token=data.pop("createPlanToken",None)
    with connection() as conn:
        public_exercises.lock(conn)
        conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s,0))",(f"catalog/{owner}/exercise",))
        conn.execute("LOCK TABLE exercise IN SHARE ROW EXCLUSIVE MODE")
        result,exact=_query(conn,owner,data["name"])
        if len(exact)==1 and exact[0]["id"]:
            return catalog.add(owner,"exercise",data) # duplicate path only
        if result["status"]!="no_exact" or not confirmed or token!=result.get("createPlanToken"):
            raise _error(result)
        # New alias cannot silently duplicate another existing action.
        for alias in re.split(r"[,，、;；|/]+",data.get("alias") or ""):
            if not alias.strip():continue
            match,_=_query(conn,owner,alias.strip())
            if match["status"]!="no_exact":raise _error(match)
        return catalog.add(owner,"exercise",data)
