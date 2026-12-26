"""Shared and personal food lookup for explicit MCP catalogue additions."""
import re
from difflib import SequenceMatcher
from math import isfinite

from . import api, catalog, repo
from .db import connection
from .exercise_lookup import _keys, _token, _error
from .store import catalog_key


def _view(row, reason):
    fields=("kcal","protein","carbs","fat")
    nutrition={k:row.get(k) if type(row.get(k)) in (int,float) and isfinite(row[k]) else None for k in fields}
    basis=row.get("base_unit") or "g"
    return {"name":row["name"],"alias":row.get("alias") or "", "scope":row["scope"],"reason":reason,
            "nutritionBasis":basis,"nutritionPer100g":nutrition if basis=="g" else None,
            "nutritionPer100ml":nutrition if basis=="ml" else None,
            "nutritionPerServing":nutrition if basis=="serving" else None,
            "hasNutrition":all(v is not None for v in nutrition.values()),
            "nutritionSource":row.get("nutritionSource") or ("公共参考资料" if row["scope"]=="public" else "本人食物资料"),
            "servingGrams":row.get("serving_grams")}


def _rows(owner):
    shared=[{**row,"scope":"public"} for row in api.scoped_food_rows(owner,"public").values()]
    # Per-account builtin rows are represented by the canonical shared definitions,
    # not duplicated with altered account values. Legacy custom sources remain private.
    personal=api.scoped_food_rows(owner,"personal")
    owned=[{**personal.get(api.food_key(row["name"]),row),"scope":"personal"}
           for row in repo.search_foods(owner,"",-1) if row.get("source")!="builtin"]
    return shared+owned


def _query(conn,owner,query,limit=8):
    wanted=catalog_key(query)
    rows=_rows(owner)
    literal=[r for r in rows if r["name"]==query.strip()]
    normalized=[r for r in rows if catalog_key(r["name"])==wanted]
    aliases=[r for r in rows if wanted in _keys(r)]
    archived=[r for r in conn.execute("SELECT name,alias FROM food WHERE owner_id=%s AND archived=1",(owner,)).fetchall() if wanted in _keys(r)]
    blocked=any(catalog_key(r["name"])==wanted for r in archived)
    exact=literal or normalized or ([] if blocked else aliases)
    reason="精确名称" if literal or normalized else "精确别名"
    ranked=[]
    for row in ([] if len(exact)==1 else rows):
        if row in exact:continue
        keys=_keys(row)
        contains=any(wanted in k or k in wanted for k in keys if k)
        score=max((SequenceMatcher(None,wanted,k,autojunk=False).ratio() for k in keys),default=0)
        if contains or score>=0.45:
            ranked.append((1 if contains else 0,score,row["name"],row["scope"],row))
    ranked.sort(key=lambda x:(-x[0],-x[1],x[2],x[3]))
    view=lambda row:_view(row[-1],"名称或别名包含关键词" if row[0] else "名称或别名字符相似")
    result={"query":query,"status":"exact" if len(exact)==1 else "ambiguous" if exact else "archived" if archived else "no_exact",
            "exact":[_view(r,reason) for r in exact],"candidates":[view(r) for r in ranked[:limit]],
            "archived":[{"name":r["name"],"reason":"本人已归档食物，不能重复新增"} for r in archived[:limit]],
            "instruction":"近似食物不等于同品牌、同做法或同营养；请用户选择，不按近似项估填营养。"}
    if not exact and not archived:
        result["createPlanToken"]=_token(owner,"food:"+wanted,[view(r) for r in ranked[:8]])
        result["instruction"]+="候选均不适合且用户明确要求自建时，才使用令牌和 confirmed=true 新增本人食物。"
    return result,exact


def search(owner,query,limit=8):
    with connection() as conn:
        return _query(conn,owner,query,limit)[0]


def create_personal(owner,data):
    confirmed=data.pop("confirmed",False)
    token=data.pop("createPlanToken",None)
    with connection() as conn:
        from .public_foods import lock
        lock(conn)
        conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s,0))",(f"catalog/{owner}/food",))
        result,exact=_query(conn,owner,data["name"])
        if len(exact)==1:
            # Preserve old duplicate and idempotency semantics. The canonical
            # shared definition is present even without a seeded owner row.
            return catalog.add(owner,"food",data)
        if result["status"]!="no_exact" or not confirmed or token!=result.get("createPlanToken"):
            raise _error(result)
        for alias in re.split(r"[,，、;；|/]+",data.get("alias") or ""):
            if alias.strip():
                match,_=_query(conn,owner,alias.strip())
                if match["status"]!="no_exact":raise _error(match)
        return catalog.add(owner,"food",data)
