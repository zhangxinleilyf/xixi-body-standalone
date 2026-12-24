"""Exact owner-scoped personal catalogue archive; history is never rewritten."""
import hashlib
import json
import secrets

from fastapi import HTTPException

from .db import connection
from .store import now

TTL_MS = 5 * 60 * 1000


def _item(db, owner, library, name, lock=False):
    if library not in ("food", "exercise"):
        raise HTTPException(422, "无效资料库")
    if library == "exercise" and lock:
        db.execute("SELECT pg_advisory_xact_lock_shared(hashtextextended('public-exercise-catalogue',0))")
    if lock:
        db.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s,0))", (f"catalog/{owner}/{library}",))
    row = db.execute(f"SELECT * FROM {library} WHERE owner_id=%s AND name=%s" +
                     (" FOR UPDATE" if lock else ""), (owner, name)).fetchone()
    if not row:
        raise HTTPException(404, "未找到本人创建的精确名称条目；公共条目不能归档")
    if library == "exercise":
        allowed = row["public_exercise_id"] is None and not row["reference_imported"] and row["merged_into_id"] is None
    else:
        allowed = row["source"] == "custom" or row["source"].startswith("custom:")
    if not allowed:
        raise HTTPException(409, "只能归档本人创建的条目，公共及导入资料不可删除")
    return row


def _facts(db, owner, library, row):
    if library == "exercise":
        refs = db.execute("""SELECT count(*) n FROM workout_set s JOIN workout w ON w.id=s.workout_id
                             WHERE w.owner_id=%s AND s.exercise_id=%s""",(owner,row["id"])).fetchone()["n"]
    else:
        refs = db.execute("SELECT count(*) n FROM meal_entry WHERE owner_id=%s AND food_id=%s",
                          (owner,row["id"])).fetchone()["n"]
    # Include source/ownership, metadata and reference count, but not the archive bit
    # (the successful plan marks it separately for idempotent replay).
    fingerprint = hashlib.sha256(json.dumps([{k:v for k,v in row.items() if k != "archived"},refs],
                       sort_keys=True,ensure_ascii=False,default=str).encode()).hexdigest()
    return refs, fingerprint


def _result(library,row,refs,changed):
    return {"ok":True,"library":library,"name":row["name"],"id":row["id"],
            "archived":True,"historicalReferences":refs,"historyPreserved":True,"changed":changed}


def preview(owner, data):
    library, name = data["library"], data["name"]
    with connection() as db:
        row = _item(db, owner, library, name)
        refs, fingerprint = _facts(db, owner, library, row)
        token = secrets.token_hex(32)
        expires = now() + TTL_MS
        db.execute("DELETE FROM personal_catalog_delete_plan WHERE owner_id=%s AND expires_at<%s",(owner,now()))
        db.execute("""INSERT INTO personal_catalog_delete_plan(token,owner_id,library,item_id,item_name,fingerprint,expires_at)
                       VALUES (%s,%s,%s,%s,%s,%s,%s)""",(token,owner,library,row["id"],name,fingerprint,expires))
        return {"ok":True,"library":library,"name":name,"id":row["id"],"alreadyArchived":bool(row["archived"]),
                "historicalReferences":refs,"historyPreserved":True,"publicDataUnchanged":True,
                "requiresConfirmation":True,"planToken":token,"expiresAt":expires}


def apply(owner, library, data, *, desktop_job=None):
    if data.get("confirmed") is not True:
        raise HTTPException(422,"请先取得用户明确确认")
    with connection() as db:
        plan = db.execute("""SELECT * FROM personal_catalog_delete_plan WHERE token=%s AND owner_id=%s
                             AND library=%s AND item_name=%s FOR UPDATE""",
                          (data["planToken"],owner,library,data["name"])).fetchone()
        if not plan or plan["expires_at"] < now():
            raise HTTPException(409,"预览无效或已过期，请重新预览并确认")
        if plan.get("desktop_job_id"):
            expected = confirmation_text(library, data["name"])
            if not desktop_job or desktop_job["id"] == plan["desktop_job_id"] or desktop_job["text"].strip() != expected:
                raise HTTPException(409,"请在新的客户端消息中本人输入："+expected)
        elif desktop_job:
            raise HTTPException(409,"请先在客户端重新预览并确认")
        row = _item(db,owner,library,data["name"],lock=True)
        refs,fingerprint = _facts(db,owner,library,row)
        if row["id"] != plan["item_id"] or fingerprint != plan["fingerprint"]:
            raise HTTPException(409,"条目或历史引用已变化，请重新预览并确认")
        if not row["archived"]:
            db.execute(f"UPDATE {library} SET archived=1 WHERE owner_id=%s AND id=%s",(owner,row["id"]))
        return _result(library,row,refs,not bool(row["archived"]))


def confirmation_text(library,name):
    return "确认归档我的" + ("食物：" if library == "food" else "动作：") + name


def bind_desktop_preview(db,owner,job_id,value):
    db.execute("UPDATE personal_catalog_delete_plan SET desktop_job_id=%s WHERE owner_id=%s AND token=%s",
               (job_id,owner,value["planToken"]))
    return {**value,"confirmationText":confirmation_text(value["library"],value["name"])}


def archive_from_page(owner,library,name):
    """Existing page already requires a separate explicit confirmation."""
    with connection() as db:
        row = _item(db,owner,library,name,lock=True)
        refs,_ = _facts(db,owner,library,row)
        if not row["archived"]:
            db.execute(f"UPDATE {library} SET archived=1 WHERE owner_id=%s AND id=%s",(owner,row["id"]))
        return _result(library,row,refs,not bool(row["archived"]))
