"""Account-scoped history and date-aggregated progress for one exact exercise."""
import math
import re

from fastapi import HTTPException

from .db import connection
from .store import round1


PAGE_SIZE = 15


def _parameters(query):
    name = (query.get("name") or "").strip()
    view = query.get("view", "history")
    year = query.get("year", "all")
    page = query.get("page", "1")
    if (not name or len(name) > 120 or view not in ("history", "stats")
            or (year != "all" and not re.fullmatch(r"[1-9][0-9]{3}", year))
            or not re.fullmatch(r"[1-9][0-9]{0,5}", page)):
        raise HTTPException(422, "请检查动作名称、年份、页码或列表类型")
    return name, view, year, int(page)


def _value(value):
    return round1(value) if value is not None else None


def _max(values):
    return max((value for value in values if value is not None), default=None)


def _known_sum(values):
    known = [value for value in values if value is not None]
    return sum(known) if known else None


def _effective_weight(exercise, row):
    # 自重组必须有当时记录的体重，不能用今天的体重或把缺失当成零。
    if exercise["muscle"] == "有氧":
        return None
    body = row["bodyweight_kg"]
    if exercise["equipment"] == "自重" and body is None:
        return None
    weight = (row["weight_kg"] or 0) + (body or 0)
    return weight if math.isfinite(weight) and weight >= 0 else None


def _estimated_1rm(exercise, row, effective):
    if (exercise["muscle"] == "有氧" or exercise["equipment"] == "自重"
            or row["bodyweight_kg"] is not None or effective is None or effective <= 0
            or not 1 <= row["reps"] <= 10):
        return None
    return effective if row["reps"] == 1 else effective * (1 + row["reps"] / 30)


def _group_metrics(exercise, items):
    working = [row for row in items if not row["is_warmup"]]
    weights = [_effective_weight(exercise, row) for row in working]
    return {
        "workingSets": len(working),
        "volumeKg": _known_sum(weight * row["reps"] if weight is not None else None
                               for row, weight in zip(working, weights)),
        "maxWeightKg": _max(weight for row, weight in zip(working, weights)
                             if weight is not None and row["reps"] > 0 and weight > 0),
        "e1rmKg": _max(_estimated_1rm(exercise, row, weight)
                       for row, weight in zip(working, weights)),
        "missingBodyweightSets": sum(exercise["equipment"] == "自重" and row["bodyweight_kg"] is None
                                     for row in working)
    }


def _output_metrics(metrics):
    return {**metrics, **{key: _value(metrics[key]) for key in ("volumeKg", "maxWeightKg", "e1rmKg")}}


def _stats(conn, exercise, where, args):
    # 按日期在数据库聚合，避免把多年的所有组数传到客户端。
    # 自重缺失、无法估算 1RM 的组保留为 NULL。只统计正式组。
    cardio = exercise["muscle"] == "有氧"
    bodyweight = exercise["equipment"] == "自重"
    daily = conn.execute("""WITH sets AS (
        SELECT w.local_date, s.reps, s.bodyweight_kg,
            CASE WHEN %s OR (%s AND s.bodyweight_kg IS NULL)
                 THEN NULL
                 ELSE s.weight_kg + COALESCE(s.bodyweight_kg, 0) END AS effective
        FROM workout_set s JOIN workout w ON w.id = s.workout_id
        WHERE """ + where + """ AND COALESCE(s.is_warmup,0)=0
    ), valid_sets AS (
        SELECT *, CASE WHEN effective >= 0 AND effective < 'Infinity'::float8
                       THEN effective ELSE NULL END AS valid_weight
        FROM sets
    )
    SELECT local_date AS date, COUNT(*) AS working_sets,
           SUM(valid_weight * reps) AS volume_kg,
           MAX(CASE WHEN reps > 0 AND valid_weight > 0 THEN valid_weight END) AS max_weight_kg,
           MAX(CASE WHEN NOT %s AND NOT %s AND bodyweight_kg IS NULL
                         AND valid_weight > 0 AND reps BETWEEN 1 AND 10
                    THEN valid_weight * (CASE WHEN reps=1 THEN 1.0 ELSE 1.0 + reps / 30.0 END) END) AS e1rm_kg,
           COUNT(*) FILTER (WHERE %s AND bodyweight_kg IS NULL) AS missing_bodyweight_sets
    FROM valid_sets GROUP BY local_date ORDER BY local_date""",
        (cardio, bodyweight, *args, cardio, bodyweight, bodyweight)).fetchall()
    raw = [{"date": row["date"], "workingSets": row["working_sets"],
            "volumeKg": row["volume_kg"], "maxWeightKg": row["max_weight_kg"],
            "e1rmKg": row["e1rm_kg"], "missingBodyweightSets": row["missing_bodyweight_sets"]}
           for row in daily]
    summary = {
        "days": len(raw),
        "workingSets": sum(row["workingSets"] for row in raw),
        "volumeKg": _known_sum(row["volumeKg"] for row in raw),
        "maxWeightKg": _max(row["maxWeightKg"] for row in raw),
        "e1rmKg": _max(row["e1rmKg"] for row in raw),
        "missingBodyweightSets": sum(row["missingBodyweightSets"] for row in raw)
    }
    return {"points": [_output_metrics(row) for row in raw], "summary": _output_metrics(summary)}


def _history(conn, exercise, where, args, page):
    total = conn.execute("""SELECT COUNT(DISTINCT w.id) AS n
        FROM workout_set s JOIN workout w ON w.id=s.workout_id
        WHERE """ + where, args).fetchone()["n"]
    pages = max(1, (total + PAGE_SIZE - 1) // PAGE_SIZE)
    page = min(page, pages)
    # 先分页选训练，再一次性查询这些训练中的确切动作的训练组。
    sessions = conn.execute("""SELECT w.id,w.local_date,w.title
        FROM workout_set s JOIN workout w ON w.id=s.workout_id
        WHERE """ + where + """
        GROUP BY w.id,w.local_date,w.title
        ORDER BY w.local_date DESC,w.id DESC LIMIT %s OFFSET %s""",
        (*args, PAGE_SIZE, (page - 1) * PAGE_SIZE)).fetchall()
    grouped = {row["id"]: [] for row in sessions}
    if sessions:
        items = conn.execute("""SELECT s.workout_id,s.id,s.set_index,s.weight_kg,s.bodyweight_kg,
                   s.reps,s.rpe,s.is_warmup,s.note,s.extra_minutes
            FROM workout_set s JOIN workout w ON w.id=s.workout_id
            WHERE w.owner_id=%s AND s.exercise_id=%s AND s.workout_id=ANY(%s)
            ORDER BY s.set_index,s.id""", (args[0], exercise["id"], list(grouped))).fetchall()
        for row in items:
            grouped[row["workout_id"]].append(row)
    output = []
    for session in sessions:
        items = grouped[session["id"]]
        output.append({
            "workoutId": session["id"],
            "date": session["local_date"],
            "title": session["title"],
            **_output_metrics(_group_metrics(exercise, items)),
            "sets": [{"index": row["set_index"], "weightKg": _value(row["weight_kg"]),
                      "bodyweightKg": _value(row["bodyweight_kg"]),
                      "effectiveKg": _value(_effective_weight(exercise, row)),
                      "reps": row["reps"], "rpe": row["rpe"], "note": row["note"],
                      "durationMinutes": _value(row["extra_minutes"]) if row["extra_minutes"] and row["extra_minutes"] > 0 else None,
                      "warmup": bool(row["is_warmup"])} for row in items]
        })
    return {"rows": output, "page": page, "pages": pages, "total": total}


def exercise_history(owner, query):
    name, view, year, page = _parameters(query)
    with connection() as conn:
        exercise = conn.execute("SELECT id,name,muscle,equipment,merged_into_id FROM exercise WHERE owner_id=%s AND name=%s",
                                (owner, name)).fetchone()
        if exercise and exercise.get("merged_into_id"):
            exercise=conn.execute("SELECT id,name,muscle,equipment FROM exercise WHERE owner_id=%s AND id=%s AND archived=0",
                                  (owner,exercise["merged_into_id"])).fetchone()
        if not exercise:
            raise HTTPException(404, "没有这个动作")
        where = "w.owner_id=%s AND s.exercise_id=%s"
        args = (owner, exercise["id"])
        years = conn.execute("""SELECT DISTINCT LEFT(w.local_date,4) AS year
            FROM workout_set s JOIN workout w ON w.id=s.workout_id WHERE """ + where + """
            ORDER BY year DESC""", args).fetchall()
        if year != "all":
            where += " AND w.local_date BETWEEN %s AND %s"
            args += (year + "-01-01", year + "-12-31")
        data = _history(conn, exercise, where, args, page) if view == "history" else _stats(conn, exercise, where, args)
        return {"exercise": {key: exercise[key] for key in ("name", "muscle", "equipment")},
                "year": year, "years": [int(row["year"]) for row in years], **data}
