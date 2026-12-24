"""Administrator maintenance of shared exercise definitions."""
import hashlib
import json
import re
from typing import Annotated, Literal
from unicodedata import normalize

from fastapi import APIRouter, Depends, HTTPException, Path, Query
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from psycopg.errors import UniqueViolation
from psycopg.types.json import Jsonb

from . import api, catalog, muscle_groups, public_exercises
from .auth import require_user
from .db import connection
from .store import now

router = APIRouter(prefix="/api/admin/exercises", tags=["admin-exercises"])
ExerciseId = Annotated[int, Path(gt=0, le=9223372036854775807)]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
Alias = Annotated[str, StringConstraints(strip_whitespace=True, max_length=240)]
Muscle = Literal["胸", "背", "腿", "肩", "臂", "核心", "有氧", "全身", "其他", "拉伸", "颈部"]
Equipment = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)]
MET = Annotated[float, Field(ge=1, le=25, allow_inf_nan=False)]
MuscleId = Literal[tuple(muscle_groups.MUSCLE_LABELS)]
Muscles = Annotated[list[MuscleId], Field(max_length=len(muscle_groups.MUSCLE_LABELS))]


class ExerciseCreate(catalog.ExerciseInput):
    muscle: Muscle


class ExercisePatch(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    name: Name | None = None
    alias: Alias | None = None
    muscle: Muscle | None = None
    equipment: Equipment | None = None
    met: MET | None = None
    primary_muscles: Muscles | None = None
    secondary_muscles: Muscles | None = None


class FillMuscles(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    primary_muscles: Muscles
    secondary_muscles: Muscles


def _muscles_missing(row):
    return (row["primary_muscles"] is None and row["secondary_muscles"] is None
            and muscle_groups.add_annotations(row)["muscle_status"] == "unmapped")


def require_admin(user=Depends(require_user)):
    if user["role"] != "admin" or user.get("read_only"):
        raise HTTPException(403, "仅管理员可维护公共动作库")
    return user


def _keys(name, alias):
    return {catalog.key(name), *[catalog.key(part) for part in re.split(r"[,，;；|/、]+", alias or "") if part.strip()]}


def _check_collisions(conn, name, alias, old=None):
    changed = _keys(name, alias)
    if old:
        changed -= _keys(old["name"], old["alias"])
        if name != old["name"]:
            changed.add(catalog.key(name))
    if not changed:
        return
    ex_id = old["id"] if old else None
    public = conn.execute("SELECT id,name,alias FROM public_exercise").fetchall()
    personal = conn.execute("SELECT public_exercise_id AS id,name,alias FROM exercise").fetchall()
    # Do not disclose which account has the collision.
    for candidate in public + personal:
        if ex_id is not None and candidate["id"] == ex_id:
            continue
        if changed & _keys(candidate["name"], candidate["alias"]):
            raise HTTPException(409, "动作名称或别名已存在，请使用不同名称")


def _lookup(conn, ex_id):
    row = conn.execute("SELECT * FROM public_exercise WHERE id=%s", (ex_id,)).fetchone()
    if not row:
        raise HTTPException(404, "找不到公共动作")
    return row


def _present(row, counts, images):
    item = muscle_groups.add_annotations({k: row[k] for k in
        ("id", "name", "alias", "muscle", "equipment", "met", "primary_muscles",
         "secondary_muscles", "reference_id", "archived")})
    item.update(counts.get(row["id"], {"historySets": 0, "locked": False}))
    item["archived"] = bool(item["archived"])
    item["canFillMuscles"] = bool(item["locked"] and not item["archived"] and _muscles_missing(row))
    item["image"] = images.get(row["id"]) or api.exercise_image(row["image_name"] or row["name"])
    return item


def _images(conn):
    return {r["public_exercise_id"]: f"/ui/public-exercise-image/{r['public_exercise_id']}?v={int(r['updated_at'].timestamp()*1000)}"
            for r in conn.execute("SELECT public_exercise_id,updated_at FROM public_exercise_image").fetchall()}


def _validate(data, explicit=False, normalize_name=True):
    if normalize_name:
        data["name"] = normalize("NFKC", data["name"]).strip()
    if not 1 <= len(data["name"]) <= 120 or any(ord(c) < 32 for c in data["name"]):
        raise HTTPException(422, "请填写有效动作名称")
    if explicit:
        try:
            p, s = muscle_groups.normalize_selection(data["primary_muscles"], data["secondary_muscles"])
            if p is not None and not p and data["muscle"] not in ("有氧", "拉伸", "颈部"):
                raise ValueError("请至少选一个主要肌群")
            data.update(primary_muscles=p, secondary_muscles=s)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc


def _assert_unused(conn, ex_id):
    if public_exercises.status(conn, ex_id)["locked"]:
        raise HTTPException(409, "该动作已有用户训练或历史记录，不能修改或删除；仍可更换配图")


@router.get("")
def list_admin_exercises(q: Annotated[str, Query(max_length=120)] = "", trained: bool = False, user=Depends(require_admin)):
    with connection() as conn:
        rows = conn.execute("""SELECT p.* FROM public_exercise p WHERE p.archived=0
            AND (NOT %s OR EXISTS (SELECT 1 FROM exercise e
                JOIN workout_set s ON s.exercise_id=e.id
                JOIN workout w ON w.id=s.workout_id
                WHERE e.public_exercise_id=p.id AND e.owner_id=%s AND w.owner_id=e.owner_id))
            ORDER BY p.reference_imported,p.muscle,p.name""", (trained,user["owner_id"])).fetchall()
        counts, images = public_exercises.history_counts(conn), _images(conn)
        term = catalog.key(q)
        return {"ok": True, "exercises": [_present(r, counts, images) for r in rows if not term or
            any(term in catalog.key(r.get(k) or "") for k in ("name", "alias", "muscle", "equipment"))]}


@router.post("")
def create_exercise(body: ExerciseCreate, user=Depends(require_admin)):
    data = body.model_dump(mode="json")
    request_id = data.pop("requestId")
    _validate(data, explicit=True)
    key = f"public-exercise/{user['owner_id']}/{request_id}"
    digest = hashlib.sha256(json.dumps(data, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    with connection() as conn:
        public_exercises.lock(conn, writes=True)
        previous = conn.execute("SELECT digest,result FROM standalone_request WHERE key=%s", (key,)).fetchone()
        if previous:
            if previous["digest"] != digest:
                raise HTTPException(409, "请求编号已用于其他数据")
            row = _lookup(conn, json.loads(previous["result"])["id"])
            return {"ok": True, "added": True, "replayed": True,
                    "item": _present(row, public_exercises.history_counts(conn, row["id"]), _images(conn))}
        _check_collisions(conn, data["name"], data["alias"])
        row = conn.execute("""INSERT INTO public_exercise(name,alias,muscle,equipment,met,
            primary_muscles,secondary_muscles,reference_id,reference_imported,created_at)
            VALUES (%s,%s,%s,%s,%s,%s,%s,%s,0,%s) RETURNING *""",
            (*public_exercises.values(data)[:-1], now())).fetchone()
        for owner in conn.execute("SELECT owner_id FROM standalone_user").fetchall():
            public_exercises.project(conn, owner["owner_id"])
        conn.execute("INSERT INTO standalone_request(key,digest,result) VALUES (%s,%s,%s)",
                     (key, digest, json.dumps({"id": row["id"]})))
        return {"ok": True, "added": True, "replayed": False, "item": _present(row, {}, _images(conn))}


@router.patch("/{exercise_id}")
def update_exercise(exercise_id: ExerciseId, body: ExercisePatch, user=Depends(require_admin)):
    patch = body.model_dump(mode="json", exclude_unset=True)
    if not patch or any(patch.get(k, "") is None for k in ("name", "alias", "muscle", "equipment")):
        raise HTTPException(422, "请填写有效修改内容")
    try:
        with connection() as conn:
            public_exercises.lock(conn, writes=True)
            row = _lookup(conn, exercise_id)
            if row["archived"]:
                raise HTTPException(409, "该动作已归档")
            _assert_unused(conn, exercise_id)
            data = {**row, **patch}
            _validate(data, explicit=bool({"primary_muscles", "secondary_muscles"} & patch.keys()), normalize_name="name" in patch)
            _check_collisions(conn, data["name"], data["alias"], row)
            # Renaming a packaged definition keeps its original public image.
            # Preserve implicit mapped muscle annotations if not explicitly edited.
            if data["name"] != row["name"] and row["primary_muscles"] is None and not {"primary_muscles", "secondary_muscles"} & patch.keys():
                mapped = muscle_groups.add_annotations(row)
                if mapped["muscle_status"] == "mapped":
                    data.update(primary_muscles=mapped["primary_muscles"], secondary_muscles=mapped["secondary_muscles"])
            old_name = row["name"]
            row = conn.execute("""UPDATE public_exercise SET name=%s,alias=%s,muscle=%s,equipment=%s,
                met=%s,primary_muscles=%s,secondary_muscles=%s,reference_id=%s,reference_imported=%s
                WHERE id=%s RETURNING *""", (*public_exercises.values(data), exercise_id)).fetchone()
            # Only fields changed by this administrator are written to account
            # projections; untouched personal annotations/aliases remain intact.
            changed = [k for k in public_exercises.FIELDS if k in patch]
            if changed:
                params = [Jsonb(row[k]) if k.endswith("_muscles") and row[k] is not None else row[k]
                          for k in changed]
                conn.execute("UPDATE exercise SET " + ",".join(k+"=%s" for k in changed)
                             + " WHERE public_exercise_id=%s", (*params, exercise_id))
            if row["name"] != old_name and row["primary_muscles"] is not None and not {"primary_muscles","secondary_muscles"} & patch.keys():
                conn.execute("""UPDATE exercise SET primary_muscles=%s,secondary_muscles=%s
                    WHERE public_exercise_id=%s AND primary_muscles IS NULL AND secondary_muscles IS NULL""",
                    (Jsonb(row["primary_muscles"]), Jsonb(row["secondary_muscles"]), exercise_id))
            return {"ok": True, "item": _present(row, {}, _images(conn))}
    except UniqueViolation as exc:
        raise HTTPException(409, "动作名称已存在") from exc


@router.patch("/{exercise_id}/fill-muscles")
def fill_muscles(exercise_id: ExerciseId, body: FillMuscles, user=Depends(require_admin)):
    """Only complete absent fine-grained muscle metadata; historical sets and burn unchanged."""
    try:
        primary, secondary = muscle_groups.normalize_selection(body.primary_muscles, body.secondary_muscles)
        if not primary:
            raise ValueError("请至少选择一个主要训练肌群")
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    with connection() as conn:
        public_exercises.lock(conn, writes=True)
        row = _lookup(conn, exercise_id)
        if row["archived"] or not public_exercises.status(conn, exercise_id)["locked"] or not _muscles_missing(row):
            raise HTTPException(409, "仅可补充已使用但原本完全未标注肌群的公共动作")
        projections = conn.execute("""SELECT * FROM exercise WHERE public_exercise_id=%s
            AND primary_muscles IS NULL AND secondary_muscles IS NULL FOR UPDATE""", (exercise_id,)).fetchall()
        eligible = [p["id"] for p in projections if _muscles_missing(p)]
        row = conn.execute("""UPDATE public_exercise SET primary_muscles=%s,secondary_muscles=%s WHERE id=%s RETURNING *""",
                           (Jsonb(primary), Jsonb(secondary), exercise_id)).fetchone()
        if eligible:
            conn.execute("""UPDATE exercise SET primary_muscles=%s,secondary_muscles=%s WHERE id=ANY(%s)
                AND primary_muscles IS NULL AND secondary_muscles IS NULL""", (Jsonb(primary), Jsonb(secondary), eligible))
        return {"ok": True, "item": _present(row, public_exercises.history_counts(conn, exercise_id), _images(conn))}


@router.delete("/{exercise_id}")
def archive_exercise(exercise_id: ExerciseId, user=Depends(require_admin)):
    with connection() as conn:
        public_exercises.lock(conn, writes=True)
        row = _lookup(conn, exercise_id)
        _assert_unused(conn, exercise_id)
        conn.execute("UPDATE public_exercise SET archived=1 WHERE id=%s", (exercise_id,))
        conn.execute("UPDATE exercise SET archived=1 WHERE public_exercise_id=%s", (exercise_id,))
        return {"ok": True, "archived": True, "id": exercise_id, "name": row["name"], "historySets": 0}
