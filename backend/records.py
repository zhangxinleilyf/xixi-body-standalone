"""Record writes and meal templates."""
import hashlib
import json
import re
from datetime import date

from fastapi import HTTPException

from . import repo
from .db import connection
from .cardio import valid_metrics_shape

MEALS = ("breakfast", "lunch", "dinner", "snack")
UNITS = ("g", "ml", "serving")


def text(value, limit=120):
    return isinstance(value, str) and bool(value.strip()) and len(value) <= limit


def number(value, lo, hi):
    return type(value) in (int, float) and lo <= value <= hi


def optional(value, lo, hi):
    return value is None or number(value, lo, hi)


def valid_date(value):
    if not isinstance(value, str) or not re.fullmatch(r"[1-9][0-9]{3}-[0-9]{2}-[0-9]{2}", value):
        return False
    try:
        date.fromisoformat(value)
        return True
    except ValueError:
        return False


def bounded_text(value, limit):
    return value is None or isinstance(value, str) and len(value) <= limit


def valid_meal(item):
    return (
        (item.get("name") is None or text(item["name"]))
        and optional(item.get("amount"), .01, 15000)
        and item.get("unit") in (None, *UNITS)
        and bounded_text(item.get("note"), 1000)
        and item.get("meal") in (None, *MEALS)
        and all(optional(item.get(key), 0, 30000) for key in
                ("kcal", "protein", "carbs", "fat", "sodium_mg", "sugar_g", "grams"))
    )


def valid_set(item, partial=False):
    if not isinstance(item, dict):
        return False
    weight, reps = item.get("weight"), item.get("reps")
    return (
        (partial and weight is None or number(weight, 0, 2000))
        and (partial and reps is None or type(reps) is int and 0 <= reps <= 5000)
        and optional(item.get("rpe"), 0, 10)
        and bounded_text(item.get("note"), 1000)
        and type(item.get("warmup")) in (bool, type(None))
        and optional(item.get("durationMinutes"),1,600)
        and optional(item.get("inclinePercent"),0,30)
        and optional(item.get("speedKmh"),0.1,30)
        and valid_metrics_shape(item.get("cardioMetrics"))
    )


def listed(value, limit):
    return isinstance(value, list) and 1 <= len(value) <= limit


def valid_record(kind, data):
    if kind == "meals":
        items = data.get("items")
        return data.get("meal") in MEALS and listed(items, 30) and all(
            isinstance(item, dict) and text(item.get("name"))
            and number(item.get("amount"), .01, 15000) and item.get("unit") in UNITS
            and type(item.get("foodId")) in (int, type(None)) and valid_meal(item) for item in items
        )
    if kind == "workouts":
        exercises = data.get("exercises")
        return text(data.get("title")) and listed(exercises, 30) and all(
            optional(data.get(key), 0, 8640000000000000) for key in ("startedAt", "endedAt")
        ) and optional(data.get("durationMinutes"), 1, 600) and optional(data.get("feeling"), 0, 10) and all(
            isinstance(item, dict) and text(item.get("name"))
            and bounded_text(item.get("muscle"), 40) and bounded_text(item.get("equipment"), 40)
            and optional(item.get("durationMinutes"), 1, 600)
            and optional(item.get("inclinePercent"), 0, 30)
            and optional(item.get("speedKmh"), 0.1, 30)
            and valid_metrics_shape(item.get("cardioMetrics"))
            and listed(item.get("sets"), 100) and all(
                valid_set(entry) and not any(entry.get(key) is not None for key in
                    ("cardioMetrics","durationMinutes","inclinePercent","speedKmh"))
                for entry in item["sets"])
            for item in exercises
        )
    if kind == "body":
        metrics = (("weight", 20, 500), ("body_fat", 0, 90), ("waist", 20, 350),
                   ("chest", 20, 350), ("arm", 5, 150), ("hip", 20, 350), ("thigh", 10, 200))
        return any(data.get(key) is not None for key, _, _ in metrics) and all(
            optional(data.get(key), lo, hi) for key, lo, hi in metrics
        )
    return type(data.get("ml")) is int and number(data["ml"], 0, 30000) and data.get("mode", "add") in ("add", "set")


def record(owner, kind, key, data, *, strict_exercises=False):
    if kind not in ("meals", "workouts", "body", "water"):
        raise HTTPException(404, "未找到接口")
    if not text(key, 128) or not re.fullmatch(r"[-:\w.]+", key, re.ASCII):
        raise HTTPException(400, "需要有效的 Idempotency-Key")
    if not valid_date(data.get("date")) or not bounded_text(data.get("note"), 1000) or not valid_record(kind, data):
        raise HTTPException(422, "请检查日期、记录内容和单位")
    scoped = key if owner == "master" else f"{owner}/{key}"
    serialized = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    digest = hashlib.sha256(f"/api/v1/{kind}\n{serialized}".encode()).hexdigest()
    with connection() as conn:
        claimed = conn.execute(
            "INSERT INTO standalone_request (key, digest) VALUES (%s,%s) ON CONFLICT DO NOTHING RETURNING key",
            (scoped, digest),
        ).fetchone()
        if not claimed:
            old = conn.execute("SELECT digest,result FROM standalone_request WHERE key=%s", (scoped,)).fetchone()
            if old["digest"] != digest or not old["result"]:
                raise HTTPException(409, "记录内容冲突或上次结果未知，请先核对记录")
            return 200, json.loads(old["result"])
        if kind == "meals":
            value = repo.add_meal(owner, {**data, "source": "standalone", "sessionId": "standalone:" + key})
        elif kind == "workouts":
            if strict_exercises:
                from .exercise_lookup import canonicalize_workout
                value = repo.log_workout(owner, canonicalize_workout(conn,owner,data))
            else:
                value = repo.log_workout(owner, data)
        elif kind == "body":
            value = repo.log_body(owner, data["date"], data)
        else:
            value = repo.add_water(owner, data)
        result = {"ok": True, "kind": kind, "date": data["date"], "result": value}
        conn.execute("UPDATE standalone_request SET result=%s WHERE key=%s",
                     (json.dumps(result, ensure_ascii=False), scoped))
        return 201, result


def templates(owner):
    with connection() as conn:
        rows = conn.execute(
            "SELECT id,name,meal,items FROM meal_template WHERE owner_id=%s ORDER BY id DESC", (owner,)
        ).fetchall()
        return [{**row, "items": json.loads(row["items"])} for row in rows]


def create_template(owner, data):
    name, date_value, meal = data.get("name"), data.get("date"), data.get("meal")
    if not text(name, 60) or not valid_date(date_value) or meal not in MEALS:
        raise HTTPException(422, "请检查模板名称、日期和餐次")
    with connection() as conn:
        items = conn.execute(
            """SELECT food_name AS name, food_id AS "foodId", amount, unit, grams,
                carbs, protein, fat, kcal, sodium_mg, sugar_g, note FROM meal_entry
                WHERE owner_id=%s AND local_date=%s AND meal=%s AND deleted_at IS NULL ORDER BY id LIMIT 31""",
            (owner, date_value, meal),
        ).fetchall()
        if not items:
            raise HTTPException(404, "这餐还没有食物可以保存")
        if len(items) > 30:
            raise HTTPException(422, "每个模板最多保存 30 项食物")
        row = conn.execute(
            """INSERT INTO meal_template (owner_id,name,meal,items) VALUES (%s,%s,%s,%s)
                ON CONFLICT DO NOTHING RETURNING id""",
            (owner, name.strip(), meal, json.dumps(items, ensure_ascii=False)),
        ).fetchone()
        if not row:
            raise HTTPException(409, "这个餐次已有同名模板，请换个名称")
        return {"id": row["id"], "name": name.strip(), "meal": meal, "items": items}


def delete_template(owner, template_id):
    with connection() as conn:
        if not conn.execute("DELETE FROM meal_template WHERE owner_id=%s AND id=%s", (owner, template_id)).rowcount:
            raise HTTPException(404, "找不到该模板")
