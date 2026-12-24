"""Account-scoped, previewed replacement of an exact historical exercise name."""
import hashlib
import json

from fastapi import HTTPException

from .db import connection
from .store import now

MAX_SETS = 10000


def _criteria(data):
    source, target = data["sourceName"], data["targetName"]
    if source == target:
        raise HTTPException(422, "原动作与目标动作不能相同")
    start, end = data.get("startDate"), data.get("endDate")
    if data["scope"] == "all":
        if start or end:
            raise HTTPException(422, "全历史模式不能同时提供日期")
    elif not start or not end or start > end:
        raise HTTPException(422, "指定日期范围时须提供有效起止日期")
    return {"sourceName": source, "targetName": target, "scope": data["scope"],
            "startDate": start, "endDate": end,
            "createTargetIfMissing": data.get("createTargetIfMissing", False)}


def _exercises(conn, owner, criteria):
    result = conn.execute("""SELECT * FROM exercise WHERE owner_id=%s AND name=ANY(%s)
                           ORDER BY id""",
                          (owner, [criteria["sourceName"], criteria["targetName"]])).fetchall()
    names = {row["name"]: row for row in result}
    source = names.get(criteria["sourceName"])
    if not source:
        raise HTTPException(404, "找不到原动作，请使用当前账号动作库中的完整名称（不按别名或模糊匹配）")
    return source, names.get(criteria["targetName"])


def _candidates(conn, owner, source, target, criteria, lock=False):
    where = """w.owner_id=%s AND (s.exercise_id=%s OR s.merged_from_exercise_id=%s)
               AND s.exercise_id<>%s"""
    params = [owner, source["id"], source["id"], target["id"] if target else -1]
    if criteria["scope"] == "date_range":
        where += " AND w.local_date BETWEEN %s AND %s"
        params += [criteria["startDate"], criteria["endDate"]]
    # Include raw values and provenance in the plan hash to detect edits between preview/apply.
    records = conn.execute("""SELECT s.id,s.workout_id,s.exercise_id,s.set_index,
           s.weight_kg,s.bodyweight_kg,s.reps,s.rpe,s.is_warmup,s.note,s.extra_minutes,
           s.merged_from_exercise_id,s.premerge_set_index,w.local_date
        FROM workout_set s JOIN workout w ON w.id=s.workout_id WHERE """ + where +
        " ORDER BY s.id LIMIT %s" + (" FOR UPDATE OF s" if lock else ""),
        (*params, MAX_SETS + 1)).fetchall()
    if len(records) > MAX_SETS:
        raise HTTPException(422, "本次匹配训练组过多，请缩小日期范围分批处理")
    return records


def _metadata(row):
    if not row:
        return None
    return {key: row[key] for key in ("id", "name", "muscle", "equipment", "met", "archived",
                                      "merged_into_id", "primary_muscles", "secondary_muscles",
                                      "reference_id", "reference_imported")}


def _compatible(a, b):
    return all(a[key] == b[key] for key in ("muscle", "equipment", "met"))


def _plan(conn, owner, criteria, lock=False):
    source, target = _exercises(conn, owner, criteria)
    records = _candidates(conn, owner, source, target, criteria, lock)
    current_ids = {row["exercise_id"] for row in records}
    current = conn.execute("""SELECT * FROM exercise WHERE owner_id=%s AND id=ANY(%s)
                              ORDER BY id""", (owner, sorted(current_ids))).fetchall() if current_ids else []
    reason = None
    if records:
        if target and (target["archived"] or target["merged_into_id"]):
            reason = "目标动作已归档或归并，请先核对动作库，不会自动恢复或改名"
        elif not target and not criteria["createTargetIfMissing"]:
            reason = "目标动作不存在；若明确需要新建同参数动作，请设置 createTargetIfMissing=true 后重新预览"
        elif target and not _compatible(source, target):
            reason = "原动作和目标动作的部位、器械或 MET 不一致，请人工核对，避免改变历史估算"
        elif len(current) != len(current_ids) or any(not _compatible(source, row) for row in current):
            reason = "原记录曾被归并且动作参数不一致，请人工核对"
    # A deterministic snapshot token is a stale-plan guard, not a credential.
    state = {"owner": owner, "criteria": criteria, "source": _metadata(source),
             "target": _metadata(target), "current": [_metadata(row) for row in current],
             "records": records}
    token = hashlib.sha256(json.dumps(state, sort_keys=True, ensure_ascii=False,
                                      separators=(",", ":"), default=str).encode("utf-8")).hexdigest()
    dates = sorted({row["local_date"] for row in records})
    summary = {**criteria, "matchedSets": len(records),
               "affectedWorkouts": len({row["workout_id"] for row in records}),
               "firstDate": dates[0] if dates else None, "lastDate": dates[-1] if dates else None,
               "sourceExercise": _metadata(source), "targetExercise": _metadata(target),
               "targetWillBeCreated": bool(records and not target and criteria["createTargetIfMissing"]),
               "canApply": bool(records and not reason), "blockedReason": reason, "planToken": token}
    return summary, source, target, records


def preview(owner, data):
    criteria = _criteria(data)
    with connection() as conn:
        return _plan(conn, owner, criteria)[0]


def _lock_plan(conn, owner, criteria):
    # Follow existing log_workout/add_set lock order: workout before exercise.
    conn.execute("SELECT pg_advisory_xact_lock_shared(hashtextextended('public-exercise-catalogue',0))")
    conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s,0))", ("catalog/" + owner + "/exercise",))
    _, source, target, records = _plan(conn, owner, criteria)
    workout_ids = sorted({row["workout_id"] for row in records})
    if workout_ids:
        conn.execute("SELECT id FROM workout WHERE owner_id=%s AND id=ANY(%s) ORDER BY id FOR UPDATE",
                     (owner, workout_ids)).fetchall()
    exercise_ids = sorted({source["id"], *[row["exercise_id"] for row in records],
                           *([target["id"]] if target else [])})
    conn.execute("SELECT id FROM exercise WHERE owner_id=%s AND id=ANY(%s) ORDER BY id FOR UPDATE",
                 (owner, exercise_ids)).fetchall()
    return _plan(conn, owner, criteria, lock=True)


def _create_target(conn, owner, source, name):
    return conn.execute("""INSERT INTO exercise
                (owner_id,name,alias,muscle,equipment,met,archived,created_at,
                 primary_muscles,secondary_muscles,reference_id,reference_imported)
           SELECT owner_id,%s,'',muscle,equipment,met,0,%s,primary_muscles,
                 secondary_muscles,reference_id,reference_imported
           FROM exercise WHERE owner_id=%s AND id=%s RETURNING *""",
                        (name, now(), owner, source["id"])).fetchone()


def replace(owner, data):
    criteria = _criteria(data)
    with connection() as conn:
        summary, source, target, records = _lock_plan(conn, owner, criteria)
        if not records:
            return {"ok": True, **summary, "changed": False, "movedSets": 0, "targetCreated": False,
                    "updatedPrEvents": 0, "message": "当前范围没有待替换训练组，未修改"}
        if data["planToken"] != summary["planToken"]:
            raise HTTPException(409, "预览已过期或记录已变化，请重新预览后再修改")
        if not summary["canApply"]:
            raise HTTPException(409, summary["blockedReason"])
        created = target is None
        if created:
            target = _create_target(conn, owner, source, criteria["targetName"])
        ids = [row["id"] for row in records]
        target_id = target["id"]
        # Preserve set indices when conflict-free; otherwise append in original order.
        moved = conn.execute("""WITH moving AS (
            SELECT s.id,s.workout_id,s.exercise_id,s.set_index
            FROM workout_set s JOIN workout w ON w.id=s.workout_id
            WHERE w.owner_id=%s AND s.id=ANY(%s)
        ), grouped AS (
            SELECT m.workout_id, COUNT(*)=COUNT(DISTINCT m.set_index) AS unique_indices,
                (SELECT MAX(t.set_index) FROM workout_set t
                 WHERE t.workout_id=m.workout_id AND t.exercise_id=%s) AS target_max
            FROM moving m GROUP BY m.workout_id
        ), renumbered AS (
            SELECT m.*,CASE WHEN g.target_max IS NULL AND g.unique_indices THEN m.set_index
                 ELSE COALESCE(g.target_max,0)+ROW_NUMBER() OVER
                    (PARTITION BY m.workout_id ORDER BY m.set_index,m.id) END AS next_index
            FROM moving m JOIN grouped g USING(workout_id)
        )
        UPDATE workout_set s SET exercise_id=%s,set_index=renumbered.next_index,
           merged_from_exercise_id=COALESCE(s.merged_from_exercise_id,renumbered.exercise_id),
           premerge_set_index=COALESCE(s.premerge_set_index,renumbered.set_index)
        FROM renumbered WHERE s.id=renumbered.id RETURNING s.id""",
                             (owner, ids, target_id, target_id)).fetchall()
        if sorted(row["id"] for row in moved) != ids:
            raise HTTPException(409, "训练组变动异常，已回滚，请重新预览")
        prs = conn.execute("""UPDATE pr_event SET exercise_id=%s,
            merged_from_exercise_id=COALESCE(merged_from_exercise_id,exercise_id)
            WHERE owner_id=%s AND set_id=ANY(%s)""", (target_id, owner, ids)).rowcount
        # Verify the previous IDs still exist and all record data except name/index/provenance remains intact.
        after = conn.execute("""SELECT s.id,s.workout_id,s.exercise_id,s.set_index,
           s.weight_kg,s.bodyweight_kg,s.reps,s.rpe,s.is_warmup,s.note,s.extra_minutes,
           s.merged_from_exercise_id,s.premerge_set_index,w.local_date
           FROM workout_set s JOIN workout w ON w.id=s.workout_id
           WHERE w.owner_id=%s AND s.id=ANY(%s) ORDER BY s.id""", (owner, ids)).fetchall()
        ignored = {"exercise_id", "set_index", "merged_from_exercise_id", "premerge_set_index"}
        def stable(rows):
            return [{k: v for k, v in row.items() if k not in ignored} for row in rows]
        if stable(records) != stable(after) or any(row["exercise_id"] != target_id for row in after):
            raise HTTPException(409, "原始训练参数核验失败，已回滚")
        return {"ok": True, "changed": True, **criteria, "movedSets": len(ids),
                "affectedWorkouts": summary["affectedWorkouts"], "firstDate": summary["firstDate"],
                "lastDate": summary["lastDate"], "targetExercise": _metadata(target),
                "targetCreated": created, "updatedPrEvents": prs}
