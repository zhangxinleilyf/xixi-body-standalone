"""Owner-only edits and explicit soft archive of personally-created catalogue entries."""
import hashlib
import json
from typing import Annotated
from unicodedata import normalize

from fastapi import APIRouter, Depends, HTTPException, Path
from pydantic import BaseModel, ConfigDict, Field
from psycopg.errors import UniqueViolation
from psycopg.types.json import Jsonb

from . import catalog, muscle_groups, public_exercises
from .admin_exercises import ExercisePatch, _keys, require_admin
from .auth import require_user
from .db import connection
from .personal_catalog_delete import archive_from_page
from .personal_exercise_images import current as personal_image
from .public_exercise_images import fingerprint
from .store import now

router=APIRouter(prefix="/api/personal/catalog")
ItemId=Annotated[int,Path(gt=0,le=9223372036854775807)]


class FoodPatch(BaseModel):
    model_config=ConfigDict(extra="forbid",strict=True)
    name: catalog.Name | None = None
    alias: catalog.Alias | None = None
    base_unit: catalog.FoodBasis | None = None
    kcal: Annotated[float,Field(ge=0,le=30000,allow_inf_nan=False)] | None = None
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
    else:
        from .public_foods import lock
        lock(conn)
    conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s,0))",(f"catalog/{owner}/{library}",))


def _validate_name(conn,owner,library,old,data):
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
        from .api import scoped_food_rows
        candidates+=list(scoped_food_rows(owner,"public").values())
    if any(changed&_keys(row["name"],row.get("alias","")) for row in candidates):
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
    for k in ("base_unit","kcal","carbs","protein","fat","source"):
        if k in data and data[k] is None:
            raise HTTPException(422,"营养数据或来源不能为空")
    new={**row,**data}
    if new["base_unit"] != row["base_unit"] and not {"kcal","carbs","protein","fat"} <= data.keys():
        raise HTTPException(422,"切换营养单位时请重新填写全部四项营养值")
    catalog.validate_food_nutrition(new)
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


class PublishInput(BaseModel):
    model_config=ConfigDict(extra="forbid",strict=True)
    name: str = Field(min_length=1,max_length=120)
    confirmed: bool
    imageDigest: str = Field(pattern=r"^[a-f0-9]{64}$")
    definitionDigest: str = Field(pattern=r"^[a-f0-9]{64}$")


# Publish only definition fields (no owner, exercise reference history, notes,
# workout IDs, timestamps or private image revision metadata).
_PUBLIC_FIELDS=("name","alias","muscle","equipment","met","primary_muscles","secondary_muscles")


def _publish_definition(row):
    return {key:row[key] for key in _PUBLIC_FIELDS}


def _definition_digest(row):
    return hashlib.sha256(json.dumps(_publish_definition(row),ensure_ascii=False,
        sort_keys=True,separators=(",",":")).encode()).hexdigest()


def _publish_check(conn,row):
    if row["archived"]:
        raise HTTPException(409,"该个人动作已归档，不能发布")
    if len(row["name"])>120 or len(row["alias"] or "")>240 or any(ord(c)<32 for c in row["name"]):
        raise HTTPException(422,"动作名称或别名不符合公共库要求，请先在个人库修正")
    keys=_keys(row["name"],row["alias"])
    for existing in conn.execute("SELECT name,alias FROM public_exercise").fetchall():
        if catalog.key(existing["name"])==catalog.key(row["name"]):
            raise HTTPException(409,"同名公共动作已存在，未覆盖或合并；请另行确认处理方案")
        if keys&_keys(existing["name"],existing["alias"]):
            raise HTTPException(409,"动作名称或别名与公共库冲突，未覆盖或合并")
    # Never silently absorb or overwrite an existing private or historical row.
    # The only non-blocking overlap is an archived alias that is now the exact
    # canonical public name: active resolution excludes archived aliases and
    # the per-owner unique constraint and projection match canonical names.
    canonical = catalog.key(row["name"])
    name_conflict = alias_conflict = False
    for existing in conn.execute("SELECT name,alias,archived FROM exercise WHERE id<>%s",(row["id"],)).fetchall():
        old_name = catalog.key(existing["name"])
        overlap = keys & _keys(existing["name"],existing["alias"])
        if not overlap:
            continue
        if existing["archived"] and old_name not in keys and overlap == {canonical}:
            continue
        name_conflict |= old_name == canonical
        alias_conflict |= old_name != canonical
    if name_conflict:
        raise HTTPException(409,"存在同名个人或历史动作，无法安全同步公共库；原记录未改动，请另行确认")
    if alias_conflict:
        raise HTTPException(409,"存在个人或历史动作的名称或别名歧义，无法安全同步公共库；原记录未改动，请另行确认")


@router.get("/exercise/{item_id}/publish")
def preview_publish_exercise(item_id:ItemId,user=Depends(require_admin)):
    owner=user["owner_id"]
    with connection() as conn:
        row=_lookup(conn,owner,"exercise",item_id)
        _publish_check(conn,row)
        image,mime=personal_image(conn,row)
        digest=fingerprint(image,mime)
        return {"ok":True,"item":_publish_definition(row),"hasImage":image is not None,
            "imageDigest":digest,"definitionDigest":_definition_digest(row),
            "image":f"/api/personal/exercises/{item_id}/image/content?v={digest}" if image is not None else None,
            "requiresConfirmation":True}


@router.post("/exercise/{item_id}/publish")
def publish_exercise(item_id:ItemId,body:PublishInput,user=Depends(require_admin)):
    if body.confirmed is not True:
        raise HTTPException(422,"必须确认当前个人动作及配图将对所有用户公开")
    owner=user["owner_id"]
    try:
        with connection() as conn:
            # Same global lock/lock ordering as administrator library updates.
            # Prevent conflicting private/public creation and permit only this
            # exact definition to be projected to other account catalogues.
            public_exercises.lock(conn,writes=True)
            row=_lookup(conn,owner,"exercise",item_id)
            _publish_check(conn,row)
            if body.name!=row["name"] or body.definitionDigest!=_definition_digest(row):
                raise HTTPException(409,"动作信息已变化，请重新预览确认公开")
            image,mime=personal_image(conn,row)
            if body.imageDigest!=fingerprint(image,mime):
                raise HTTPException(409,"个人配图已变化，请重新预览确认公开")
            values=public_exercises.values({**_publish_definition(row),"reference_imported":0})
            public=conn.execute("""INSERT INTO public_exercise(name,alias,muscle,equipment,met,
                primary_muscles,secondary_muscles,reference_id,reference_imported,created_at)
                VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id""",(*values,now())).fetchone()
            pid=public["id"]
            if image is not None:
                # Existing personal uploads are already image-format validated
                # and metadata stripped. Copy only the explicitly previewed
                # current bytes, not personal revision history.
                if mime not in ("image/jpeg","image/webp","image/gif"):
                    raise HTTPException(422,"个人配图格式不支持公开")
                conn.execute("INSERT INTO public_exercise_image(public_exercise_id,image_bytes,media_type) VALUES (%s,%s,%s)",
                             (pid,image,mime))
            conn.execute("UPDATE exercise SET public_exercise_id=%s WHERE owner_id=%s AND id=%s",
                         (pid,owner,item_id))
            # Target just the newly published definition, not a global seed
            # pass. The publisher retains the original row and all references;
            # other users only receive the normal shared-catalog projection.
            conn.execute("""INSERT INTO exercise(owner_id,name,alias,muscle,equipment,met,
                primary_muscles,secondary_muscles,reference_id,reference_imported,archived,created_at,public_exercise_id)
                SELECT u.owner_id,p.name,p.alias,p.muscle,p.equipment,p.met,p.primary_muscles,p.secondary_muscles,
                    p.reference_id,p.reference_imported,p.archived,%s,p.id
                FROM standalone_user u JOIN public_exercise p ON p.id=%s WHERE u.owner_id<>%s""",
                (now(),pid,owner))
            return {"ok":True,"publicExerciseId":pid,"exerciseId":item_id,"name":row["name"],
                    "imagePublished":image is not None,"historyPreserved":True}
    except UniqueViolation as exc:
        raise HTTPException(409,"动作名称冲突，未覆盖或合并任何数据，请重新预览") from exc


def _food_definition(row):
    from .public_foods import FIELDS
    return {key:row[key] for key in FIELDS}


def _food_digest(row):
    return hashlib.sha256(json.dumps(_food_definition(row),ensure_ascii=False,
        sort_keys=True,separators=(",",":")).encode()).hexdigest()


def _food_publish_check(conn,owner,row):
    from . import api
    if row["archived"]:
        raise HTTPException(409,"该个人食物已归档，不能公开")
    try:
        definition=catalog.FoodInput.model_validate({"requestId":"publish",**_food_definition(row)})
        catalog.validate_food_nutrition(definition.model_dump())
    except (ValueError,TypeError):
        raise HTTPException(422,"食物名称、单位或营养参考值不符合公共库要求")
    keys=_keys(row["name"],row["alias"])
    for existing in api.scoped_food_rows(owner,"public").values():
        if keys & _keys(existing["name"],existing.get("alias","")):
            raise HTTPException(409,"名称或别名与已有公共食物冲突，未覆盖或合并")
    for existing in conn.execute("SELECT name,alias FROM food WHERE id<>%s",(row["id"],)).fetchall():
        if keys & _keys(existing["name"],existing["alias"]):
            raise HTTPException(409,"存在同名或别名冲突的个人或历史食物，无法安全公开；原记录未改动")


def _food_preview(conn,owner,item_id):
    from . import personal_food_images
    row=_lookup(conn,owner,"food",item_id)
    _food_publish_check(conn,owner,row)
    image,mime=personal_food_images.current(conn,personal_food_images.get_food(conn,owner,item_id))
    digest=fingerprint(image,mime)
    return row,image,mime,{"ok":True,"item":_food_definition(row),"hasImage":image is not None,
        "imageDigest":digest,"definitionDigest":_food_digest(row),
        "image":f"/api/personal/foods/{item_id}/image/content?v={digest}" if image is not None else None,
        "requiresConfirmation":True}


@router.get("/food/{item_id}/publish")
def preview_publish_food(item_id:ItemId,user=Depends(require_admin)):
    with connection() as conn:
        return _food_preview(conn,user["owner_id"],item_id)[3]


@router.post("/food/{item_id}/publish")
def publish_food(item_id:ItemId,body:PublishInput,user=Depends(require_admin)):
    from . import api
    if not body.confirmed:
        raise HTTPException(422,"请先确认公开当前食物及配图")
    owner=user["owner_id"]
    try:
        with connection() as conn:
            _locks(conn,owner,"food")
            row,image,mime,preview=_food_preview(conn,owner,item_id)
            if body.name!=row["name"] or body.definitionDigest!=preview["definitionDigest"] or body.imageDigest!=preview["imageDigest"]:
                raise HTTPException(409,"食物资料或配图已变化，请重新预览确认")
            key=api.food_key(row["name"])
            conn.execute("""INSERT INTO public_food(food_key,name,alias,base_unit,serving_grams,carbs,protein,fat,kcal)
                VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)""",(key,*_food_definition(row).values()))
            if image is not None:
                if mime not in ("image/jpeg","image/webp","image/gif"):
                    raise HTTPException(422,"当前配图格式不支持公开")
                conn.execute("INSERT INTO public_food_image(food_key,image_bytes,media_type) VALUES (%s,%s,%s)",(key,image,mime))
            # Keep the original food ID and each historical nutrition snapshot.
            conn.execute("UPDATE food SET source='builtin',updated_at=%s WHERE owner_id=%s AND id=%s",(now(),owner,item_id))
            stamp=now()
            conn.execute("""INSERT INTO food(owner_id,name,alias,base_unit,serving_grams,carbs,protein,fat,kcal,source,created_at,updated_at)
                SELECT u.owner_id,p.name,p.alias,p.base_unit,p.serving_grams,p.carbs,p.protein,p.fat,p.kcal,'builtin',%s,%s
                FROM standalone_user u JOIN public_food p ON p.food_key=%s WHERE u.owner_id<>%s""",(stamp,stamp,key,owner))
            return {"ok":True,"foodId":item_id,"catalogKey":key,"name":row["name"],
                "imagePublished":image is not None,"historyPreserved":True}
    except UniqueViolation as exc:
        raise HTTPException(409,"公开食物名称或配图冲突，未覆盖或合并，重新预览后再试") from exc
