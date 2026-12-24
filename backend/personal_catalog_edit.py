"""Owner-only edits and explicit soft archive of personally-created catalogue entries."""
from typing import Annotated
from unicodedata import normalize

from fastapi import APIRouter, Depends, HTTPException, Path
from pydantic import BaseModel, ConfigDict, Field
from psycopg.errors import UniqueViolation
from psycopg.types.json import Jsonb

from . import catalog, muscle_groups
from .admin_exercises import ExercisePatch, _keys
from .auth import require_user
from .db import connection
from .personal_catalog_delete import archive_from_page
from .store import now

router=APIRouter(prefix="/api/personal/catalog")
ItemId=Annotated[int,Path(gt=0,le=9223372036854775807)]


class FoodPatch(BaseModel):
    model_config=ConfigDict(extra="forbid",strict=True)
    name: catalog.Name | None = None
    alias: catalog.Alias | None = None
    kcal: Annotated[float,Field(ge=0,le=1000,allow_inf_nan=False)] | None = None
    carbs: catalog.Macro | None = None
    protein: catalog.Macro | None = None
    fat: catalog.Macro | None = None
    serving_grams: Annotated[float,Field(gt=0,le=15000,allow_inf_nan=False)] | None = None
    source: catalog.ShortText | None = None


class ArchiveInput(BaseModel):
    model_config=ConfigDict(extra="forbid",strict=True)
    name: str = Field(min_length=1,max_length=256)


def writable(user=Depends(require_user)):
    if user.get("read_only"):
        raise HTTPException(403,"只读模式无法修改资料库")
    return user


def _lookup(conn,owner,library,item_id):
    row=conn.execute(f"SELECT * FROM {library} WHERE owner_id=%s AND id=%s FOR UPDATE",
                     (owner,item_id)).fetchone()
    if not row:
        raise HTTPException(404,"未找到本人创建的资料库条目")
    if library=="exercise":
        personal=row["public_exercise_id"] is None and not row["reference_imported"] and row["merged_into_id"] is None
    else:
        personal=row["source"]=="custom" or row["source"].startswith("custom:")
    if not personal:
        raise HTTPException(409,"公共条目或系统导入条目不能通过个人资料库修改")
    return row


def _locks(conn,owner,library):
    if library=="exercise":
        # Prevent concurrent log_workout/add_set/replacement or admin
        # definition mutation while snapshotting old exercise values.
        conn.execute("SELECT pg_advisory_xact_lock(hashtextextended('public-exercise-catalogue',0))")
    conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s,0))",(f"catalog/{owner}/{library}",))


def _validate_name(conn,owner,library,old,data):
    from .api import public_food_names
    if "name" in data:
        # An unchanged legacy spelling is not normalized into a rename.
        raw=data["name"]
        if raw is None:
            raise HTTPException(422,"名称不能为空")
        if raw!=old["name"]:
            data["name"]=normalize("NFKC",raw).strip()
        if not data["name"] or len(data["name"])>120 or any(ord(c)<32 for c in data["name"]):
            raise HTTPException(422,"请填写有效名称")
    if "alias" in data and data["alias"] is None:
        raise HTTPException(422,"别名不能为空")
    new={**old,**data}
    changed=_keys(new["name"],new["alias"])-_keys(old["name"],old["alias"])
    if new["name"]!=old["name"]:
        changed.add(catalog.key(new["name"]))
    if not changed:
        return
    candidates=conn.execute(f"SELECT name,alias FROM {library} WHERE owner_id=%s AND id<>%s",
                            (owner,old["id"])).fetchall()
    if library=="exercise":
        candidates+=conn.execute("SELECT name,alias FROM public_exercise").fetchall()
    else:
        candidates+=[{"name":name,"alias":""} for name in public_food_names().values()]
    if any(changed&_keys(row["name"],row["alias"]) for row in candidates):
        raise HTTPException(409,"名称或别名已被公共或个人条目使用")


def _move_private_legacy_image(conn,owner,library,old_name,new_name):
    from .api import food_key
    old_key=food_key(old_name) if library=="food" else old_name
    new_key=food_key(new_name) if library=="food" else new_name
    if old_key==new_key:
        return
    old=conn.execute("SELECT id FROM library_image WHERE owner_id=%s AND kind=%s AND item_key=%s FOR UPDATE",
                     (owner,library,old_key)).fetchone()
    if not old:
        return
    if conn.execute("SELECT 1 FROM library_image WHERE owner_id=%s AND kind=%s AND item_key=%s",
                    (owner,library,new_key)).fetchone():
        raise HTTPException(409,"新名称已有个人配图，请先核对")
    conn.execute("UPDATE library_image SET item_key=%s WHERE owner_id=%s AND id=%s",(new_key,owner,old["id"]))


def _edit_exercise(conn,owner,row,data):
    for k in ("muscle","equipment"):
        if k in data and data[k] is None:
            raise HTTPException(422,"训练部位和器械不能为空")
    if {"primary_muscles","secondary_muscles"}&data.keys():
        new={**row,**data}
        try:
            p,s=muscle_groups.normalize_selection(new["primary_muscles"],new["secondary_muscles"])
            if p is not None and not p and new["muscle"] not in ("有氧","拉伸","颈部"):
                raise ValueError("请至少明确一个主要肌群")
        except ValueError as exc:
            raise HTTPException(422,str(exc)) from exc
        data.update(primary_muscles=p,secondary_muscles=s)
    used=conn.execute("""SELECT EXISTS(SELECT 1 FROM workout_set s JOIN workout w ON w.id=s.workout_id
        WHERE w.owner_id=%s AND s.exercise_id=%s) AS used""",(owner,row["id"])).fetchone()["used"]
    if used and "muscle" in data and ((row["muscle"]=="有氧")!=(data["muscle"]=="有氧")):
        raise HTTPException(409,"已有训练记录，不能切换有氧与非有氧分类，以免改变历史训练时长")
    if used and ((data.get("met",row["met"])!=row["met"]) or (data.get("equipment",row["equipment"])!=row["equipment"])):
        # NULL effective MET historically falls back to 5. Preserve preexisting
        # replacement snapshots and only freeze sets that don't yet have them.
        conn.execute("""UPDATE workout_set s SET historical_met=COALESCE(NULLIF(%s,0),5),
            historical_equipment=%s FROM workout w WHERE s.workout_id=w.id AND w.owner_id=%s
            AND s.exercise_id=%s AND s.historical_met IS NULL""",(row["met"],row["equipment"],owner,row["id"]))
    values=[Jsonb(v) if k.endswith("_muscles") and v is not None else v for k,v in data.items()]
    return conn.execute("UPDATE exercise SET "+",".join(k+"=%s" for k in data)
                        +" WHERE owner_id=%s AND id=%s RETURNING *",(*values,owner,row["id"])).fetchone()


def _edit_food(conn,owner,row,data):
    for k in ("kcal","carbs","protein","fat","source"):
        if k in data and data[k] is None:
            raise HTTPException(422,"营养数据或来源不能为空")
    new={**row,**data}
    if sum(new[k] for k in ("carbs","protein","fat"))>101:
        raise HTTPException(422,"每100克宏量营养素合计不得超过约100克")
    if "source" in data:
        data["source"]="custom:"+data["source"] if data["source"] else "custom"
    data["updated_at"]=now()
    return conn.execute("UPDATE food SET "+",".join(k+"=%s" for k in data)
                        +" WHERE owner_id=%s AND id=%s RETURNING *",(*data.values(),owner,row["id"])).fetchone()


def _edit(owner,library,item_id,data):
    if not data:
        raise HTTPException(422,"至少填写一项修改内容")
    from . import api
    try:
        with connection() as conn:
            _locks(conn,owner,library)
            row=_lookup(conn,owner,library,item_id)
            if row["archived"]:
                raise HTTPException(409,"该条目已归档")
            _validate_name(conn,owner,library,row,data)
            if row["name"]!=data.get("name",row["name"]):
                _move_private_legacy_image(conn,owner,library,row["name"],data["name"])
            new=(_edit_exercise if library=="exercise" else _edit_food)(conn,owner,row,data)
            if library=="exercise":
                item=next(x for x in api.exercise_rows(owner,scope="personal") if x["id"]==item_id)
            else:
                item=next(x for x in api.scoped_food_rows(owner,"personal").values() if x["id"]==item_id)
                item={**item,"catalogKey":api.food_key(item["name"]),"hasNutrition":True}
            return {"ok":True,"item":item,"historyPreserved":True}
    except UniqueViolation as exc:
        raise HTTPException(409,"名称或配图已存在，请刷新后重试") from exc


@router.patch("/exercise/{item_id}")
def edit_exercise(item_id:ItemId,body:ExercisePatch,user=Depends(writable)):
    return _edit(user["owner_id"],"exercise",item_id,body.model_dump(exclude_unset=True))


@router.patch("/food/{item_id}")
def edit_food(item_id:ItemId,body:FoodPatch,user=Depends(writable)):
    return _edit(user["owner_id"],"food",item_id,body.model_dump(exclude_unset=True))


@router.post("/{library}/{item_id}/archive")
def archive(library:str,item_id:ItemId,body:ArchiveInput,user=Depends(writable)):
    if library not in ("exercise","food"):
        raise HTTPException(422,"无效资料库")
    owner=user["owner_id"]
    with connection() as conn:
        _locks(conn,owner,library)
        existing=_lookup(conn,owner,library,item_id)
        if existing["name"]!=body.name:
            raise HTTPException(409,"名称已经变化，请刷新后确认归档")
        return archive_from_page(owner,library,body.name)
