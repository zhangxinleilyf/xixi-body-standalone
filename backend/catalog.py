"""Insert-only, account-scoped food and exercise library service."""
import hashlib
import json
import re
from typing import Annotated, Literal
from unicodedata import normalize

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError

from .db import connection
from .store import now
from psycopg.types.json import Jsonb
from .muscle_groups import MUSCLE_LABELS, normalize_selection

Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
Alias = Annotated[str, StringConstraints(strip_whitespace=True, max_length=240)]
ShortText = Annotated[str, StringConstraints(strip_whitespace=True, max_length=120)]
RequestId = Annotated[str, Field(pattern=r"^[-:A-Za-z0-9_.]{1,120}$")]
Macro = Annotated[float, Field(ge=0, le=15000, allow_inf_nan=False)]
FoodBasis = Literal["g", "ml", "serving"]
MuscleId = Literal[tuple(MUSCLE_LABELS)]


class CatalogInput(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    requestId: RequestId
    name: Name
    alias: Alias = ""


class FoodInput(CatalogInput):
    # g/ml values are per 100 units; serving values are per one portion.
    base_unit: FoodBasis = "g"
    kcal: Annotated[float, Field(ge=0, le=30000, allow_inf_nan=False)]
    carbs: Macro
    protein: Macro
    fat: Macro
    serving_grams: Annotated[float, Field(gt=0, le=15000, allow_inf_nan=False)] | None = None
    source: ShortText = ""


class ExerciseInput(CatalogInput):
    muscle: Literal["胸", "背", "腿", "肩", "臂", "核心", "有氧", "全身", "其他"]
    equipment: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)]
    met: Annotated[float, Field(ge=1, le=25, allow_inf_nan=False)] | None = None
    primary_muscles: Annotated[list[MuscleId], Field(max_length=len(MUSCLE_LABELS),
        description="主肌群 ID（力量动作至少一项，有氧可明确空）")]
    secondary_muscles: Annotated[list[MuscleId], Field(max_length=len(MUSCLE_LABELS),
        description="辅助肌群 ID，不可与主肌群重叠")] = Field(default_factory=list)


def validate_food_nutrition(data):
    basis = data.get("base_unit", "g")
    if basis not in ("g", "ml", "serving"):
        raise HTTPException(422, "请选择有效营养单位")
    total = sum(data[k] for k in ("carbs", "protein", "fat"))
    if basis != "serving":
        if total > 101 or any(data[k] > 100 for k in ("carbs", "protein", "fat")) or data["kcal"] > 1000:
            raise HTTPException(422, "每100克或毫升的营养数据超出合理范围")
    else:
        weight = data.get("serving_grams")
        if total > 15000 or (weight is not None and total > weight * 1.01):
            raise HTTPException(422, "每份三大营养素不可超过已填写的每份克重")


def key(name):
    return normalize("NFKC", name).strip().casefold()


def _row_result(library, row, added):
    fields = ("name", "alias", "id", "base_unit", "serving_grams", "kcal", "carbs", "protein", "fat", "source") \
        if library == "food" else ("name", "alias", "id", "muscle", "equipment", "met", "primary_muscles", "secondary_muscles")
    return {"ok": True, "library": library, "added": added,
            "item": {field: row[field] for field in fields if field in row},
            **({"reason": "同名条目已存在，未覆盖"} if not added else {})}


def add(owner, library, raw):
    """Page and MCP share validation, idempotency, and insert-only semantics."""
    model = {"food": FoodInput, "exercise": ExerciseInput}.get(library)
    if model is None:
        raise HTTPException(404, "没有这个资料库")
    try:
        data = model.model_validate(raw).model_dump(mode="json")
    except ValidationError as exc:
        raise HTTPException(422, "请检查名称、营养或动作资料") from exc
    data["name"] = normalize("NFKC", data["name"]).strip()
    if not data["name"] or len(data["name"]) > 120:
        raise HTTPException(422, "请填写有效名称")
    if library == "food":
        validate_food_nutrition(data)
    if library == "exercise":
        try:
            primary, secondary = normalize_selection(data["primary_muscles"], data["secondary_muscles"])
            if not primary and data["muscle"] != "有氧":
                raise ValueError("需要主肌群")
            data.update(primary_muscles=primary, secondary_muscles=secondary)
        except ValueError as exc:
            raise HTTPException(422, "请至少选择一个主肌群（有氧可留空），辅助肌群不得与主肌群重叠") from exc
    request_id = data.pop("requestId")
    # Separate key namespace from log writes; same ID with different data is a conflict.
    scoped = f"catalog/{owner}/{request_id}"
    # Preserve idempotent replay of requests from before base_unit became a field.
    digest_data = {k:v for k,v in data.items() if not (library == "food" and k == "base_unit" and v == "g")}
    digest = hashlib.sha256(json.dumps([library, digest_data], sort_keys=True, ensure_ascii=False,
                                       separators=(",", ":")).encode()).hexdigest()
    with connection() as conn:
        if library == "food":
            from .public_foods import lock
            lock(conn)
        claimed = conn.execute(
            "INSERT INTO standalone_request(key,digest) VALUES (%s,%s) ON CONFLICT DO NOTHING RETURNING key",
            (scoped, digest),
        ).fetchone()
        if not claimed:
            old = conn.execute("SELECT digest,result FROM standalone_request WHERE key=%s", (scoped,)).fetchone()
            if old["digest"] != digest or not old["result"]:
                raise HTTPException(409, "请求编号已用于其他内容，请核对资料库")
            return {**json.loads(old["result"]), "replayed": True}

        # Serialize additions per account/library, including normalized-name checks.
        conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))", (f"catalog/{owner}/{library}",))
        existing = _existing(owner, library, data["name"])
        if existing is not None:
            result = _row_result(library, existing, False)
        elif library == "food":
            row = conn.execute(
                """INSERT INTO food(owner_id,name,alias,base_unit,serving_grams,carbs,protein,fat,kcal,source,created_at,updated_at)
                   VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
                   ON CONFLICT(owner_id,name) DO NOTHING
                   RETURNING id,name,alias,base_unit,serving_grams,carbs,protein,fat,kcal,source""",
                (owner, data["name"], data["alias"], data["base_unit"], data["serving_grams"], data["carbs"], data["protein"],
                 data["fat"], data["kcal"], "custom:" + data["source"] if data["source"] else "custom", now(), now()),
            ).fetchone()
            result = _row_result(library, row or _existing(owner, library, data["name"]), row is not None)
        else:
            row = conn.execute(
                """INSERT INTO exercise(owner_id,name,alias,muscle,equipment,met,primary_muscles,secondary_muscles,created_at)
                   VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s) ON CONFLICT(owner_id,name) DO NOTHING
                   RETURNING id,name,alias,muscle,equipment,met,primary_muscles,secondary_muscles""",
                (owner, data["name"], data["alias"], data["muscle"], data["equipment"], data["met"],
                 Jsonb(data["primary_muscles"]), Jsonb(data["secondary_muscles"]), now()),
            ).fetchone()
            result = _row_result(library, row or _existing(owner, library, data["name"]), row is not None)
        conn.execute("UPDATE standalone_request SET result=%s WHERE key=%s",
                     (json.dumps(result, ensure_ascii=False), scoped))
        return {**result, "replayed": False}


def _existing(owner, library, name):
    # Include packaged references/images, even if they have no per-account food row.
    # Exercise records may already exist from a training log; do not silently overwrite them.
    from . import api
    if library == "food":
        with connection() as conn:
            archived = conn.execute("SELECT name,alias FROM food WHERE owner_id=%s AND archived=1", (owner,)).fetchall()
        wanted = key(name)
        for row in archived:
            if wanted == key(row["name"]) or wanted in {key(part) for part in re.split(r"[,，、;；|/]+",row["alias"] or "")}:
                raise HTTPException(409, "同名食物已归档，请使用不同名称")
        candidates = api.food_rows(owner).values()
    else:
        with connection() as conn:
            candidates = conn.execute(
                "SELECT id,name,alias,muscle,equipment,met,primary_muscles,secondary_muscles,archived FROM exercise WHERE owner_id=%s", (owner,)
            ).fetchall()
    wanted = key(name)
    for row in candidates:
        if key(row["name"]) == wanted:
            if row.get("archived"):
                raise HTTPException(409, "同名动作已归档，请使用不同名称")
            return row
    # Treat an exact existing alias as a duplicate, never substring matches.
    for row in candidates:
        aliases = (key(part) for part in re.split(r"[,，、;；|/]+", row.get("alias") or ""))
        if wanted in aliases:
            if row.get("archived"):
                raise HTTPException(409, "同名动作已归档，请使用不同名称")
            return row
    return None
