import re

from fastapi import HTTPException
from .cardio import parameters, estimate, cardio_group
from psycopg.types.json import Jsonb

from .store import (add_days, exact_catalog_candidates, execute, latest_weight, local_date, now,
                    one, round0, round1, rows, transactional, week_range)


def _e1rm(weight, reps):
    return round1(weight * (1 + min(reps, 10) / 30)) if reps else 0


def _weight(set_row):
    return (set_row["weight_kg"] or 0) + (set_row["bodyweight_kg"] or 0)


def _latest_workout_weight(owner, date=None):
    row = latest_weight(owner, date)
    return row["weight_kg"] if row else None


def resolve_exercise(owner, name, muscle="", equipment="", met=None):
    name = str(name or "").strip()
    if not name:
        return None
    exact = one("SELECT * FROM exercise WHERE owner_id=? AND name=?", owner, name)
    if exact and exact.get("merged_into_id"):
        merged = one("SELECT * FROM exercise WHERE owner_id=? AND id=? AND archived=0", owner, exact["merged_into_id"])
        if merged:
            return merged
    if exact and exact.get("archived"):
        raise HTTPException(409, "该动作已归档，请选择其他动作")
    if exact and exact.get("public_exercise_id"):
        return exact
    if not exact:
        candidates = exact_catalog_candidates(
            rows("SELECT * FROM exercise WHERE owner_id=? AND archived=0", owner), name)
        if len(candidates) > 1:
            raise HTTPException(409, "动作名称存在多个匹配，请使用完整名称")
        if candidates:
            return candidates[0]
    return one("""INSERT INTO exercise (owner_id,name,muscle,equipment,met,created_at) VALUES (?,?,?,?,?,?)
        ON CONFLICT (owner_id,name) DO UPDATE SET
          muscle=COALESCE(NULLIF(exercise.muscle,''),EXCLUDED.muscle),
          equipment=COALESCE(NULLIF(exercise.equipment,''),EXCLUDED.equipment) RETURNING *""",
               owner, name, muscle or "", equipment or "", met if met is not None else 5.0, now())


@transactional
def set_exercise_category(owner, data):
    muscles = ("胸", "背", "腿", "肩", "臂", "核心", "有氧", "全身")
    muscle, equipment, alias, met = (data.get(key) for key in ("muscle", "equipment", "alias", "met"))
    if "muscle" in data and muscle not in muscles:
        return {"ok": False, "error": "部位只能是 " + " / ".join(muscles)}
    if met is not None and not 3 <= float(met) <= 12:
        return {"ok": False, "error": "MET 一般在 3–12 之间"}
    exercise = resolve_exercise(owner, data.get("name"), muscle, equipment, met)
    if not exercise:
        return {"ok": False, "error": "动作名空着"}
    if exercise.get("public_exercise_id"):
        raise HTTPException(409, "公共动作不能通过个人接口修改")
    next_alias = "、".join(filter(None, (exercise["alias"], alias)))
    updated = one("""UPDATE exercise SET muscle=COALESCE(?,muscle), equipment=COALESCE(?,equipment),
        met=COALESCE(?,met), alias=? WHERE id=? RETURNING name,muscle,equipment,met""",
                  muscle, equipment, met, next_alias, exercise["id"])
    return {"ok": True, "exercise": updated}


def _insert_sets(owner, workout, exercise, sets, date, extra_minutes=None, metrics=None):
    index = one("SELECT COALESCE(MAX(set_index),0) AS n FROM workout_set WHERE workout_id=? AND exercise_id=?",
                workout, exercise["id"])["n"]
    bodyweight = _latest_workout_weight(owner, date) if exercise["equipment"] == "自重" else None
    cardio_weight = cardio_kcal = source = None
    grade = (metrics or {}).get("incline_percent")
    speed = (metrics or {}).get("speed_kmh")
    if speed is not None and speed > 12: speed = None # full precision lives in cardio_metrics
    if metrics is not None:
        measured = one("""SELECT weight_kg FROM body_metric WHERE owner_id=? AND local_date<=?
            AND weight_kg IS NOT NULL ORDER BY local_date DESC LIMIT 1""", owner, date)
        if measured and 20 <= measured["weight_kg"] <= 500:
            cardio_weight = measured["weight_kg"]
        cardio_kcal,source = estimate(exercise,metrics,extra_minutes,cardio_weight)
    for offset, item in enumerate(sets, start=1):
        execute("""INSERT INTO workout_set
            (workout_id,exercise_id,set_index,weight_kg,bodyweight_kg,reps,rpe,is_warmup,note,extra_minutes,incline_percent,speed_kmh,cardio_weight_kg,cardio_net_kcal,cardio_metrics,cardio_estimate_source)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""", workout, exercise["id"], index + offset,
                round1(item.get("weight") or 0), bodyweight, int(item.get("reps") or 0),
                item.get("rpe"), int(bool(item.get("warmup"))), item.get("note") or "", extra_minutes, grade, speed, cardio_weight, cardio_kcal, Jsonb(metrics) if metrics is not None else None, source)


@transactional
def log_workout(owner, data):
    execute("SELECT pg_advisory_xact_lock_shared(hashtextextended(?,0))", "public-exercise-catalogue")
    day, title = data.get("date") or local_date(), data.get("title", "")
    execute("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))", owner + "/" + day)
    workout = one("""SELECT id FROM workout WHERE owner_id=? AND local_date=? AND title=?
        ORDER BY id DESC LIMIT 1 FOR UPDATE""", owner, day, title)
    if not workout:
        workout = one("""INSERT INTO workout (owner_id,local_date,title,started_at,ended_at,feeling,note,source,created_at,updated_at,duration_minutes)
            VALUES (?,?,?,?,?,?,?,?,?,?,?) RETURNING id""", owner, day, title, data.get("startedAt"),
                      data.get("endedAt"), data.get("feeling"), data.get("note", ""), "xixi", now(), now(), data.get("durationMinutes"))
    elif data.get("durationMinutes") is not None:
        execute("UPDATE workout SET duration_minutes=?,updated_at=? WHERE id=?", data["durationMinutes"], now(), workout["id"])
    output = []
    for item in data.get("exercises", []):
        exercise = resolve_exercise(owner, item.get("name"), item.get("muscle"), item.get("equipment"))
        if exercise:
            sets = item.get("sets") or []
            # Mobile entries describe only this batch. Older clients supply a session total.
            extra = None
            if "durationMinutes" in item:
                count = sum(not entry.get("warmup") for entry in sets)
                extra = (item.get("durationMinutes") or 0) / max(count, 1)
            metrics = parameters(item, exercise)
            _insert_sets(owner, workout["id"], exercise, sets, day, extra, metrics)
            output.append({"exercise": exercise["name"], "added": len(sets), "muscle": exercise["muscle"]})
    return {"workoutId": workout["id"], "exercises": output, "day": workout_day(owner, day)}


def _minutes(note):
    match = re.search(r"(\d{1,3}(?:\.\d+)?)\s*(?:分钟|min(?:utes?)?\b)", note or "", re.I)
    value = float(match[1]) if match else 0
    return value if 0 < value <= 300 else 0


def _duration(workout):
    if workout.get("duration_minutes"):
        return workout["duration_minutes"]
    start, end = workout["started_at"], workout["ended_at"]
    return (end - start) / 60000 if start and end and end > start else 0


DEFAULT_SET_MINUTES = 3


def _set_times(workout, items):
    """Allocate the session clock only to legacy sets, never to later additions."""
    shared = [item for item in items if item["extra_minutes"] is None]
    logged = _minutes(workout["note"])
    known = {item["id"]: _minutes(item["note"]) or (logged if len(shared) == 1 else 0)
             for item in shared if item["muscle"] == "有氧"}
    fixed = sum(known.values())
    missing = len(shared) - sum(bool(value) for value in known.values())
    duration = _duration(workout) or logged
    share = (duration - fixed) / missing if missing and duration > fixed else 0
    conflict = bool(duration and fixed > duration)
    for item in items:
        elapsed = item["extra_minutes"]
        if elapsed is None:
            elapsed = known.get(item["id"]) or share
            yield elapsed or DEFAULT_SET_MINUTES, bool(elapsed) and not conflict
        else:
            yield elapsed or DEFAULT_SET_MINUTES, bool(elapsed)


def _burn(workout_items, weight):
    minutes = net = refill_strength = refill_cardio = sets = 0
    estimated = False
    by_exercise = {}
    missing_kcal = set()
    factor = 3.5 * weight / 200 if weight else None
    for workout, items in workout_items:
        for item, (elapsed, timed) in zip(items, _set_times(workout, items)):
            met = item.get("historical_met")
            intensity = max((met if met is not None else (item["met"] or 5)) - 1, 0)
            snapshot = item.get("cardio_net_kcal")
            value = snapshot if snapshot is not None else intensity * elapsed * factor if factor else 0
            # Cardio uses the same net calories as expenditure, once per segment.
            # Keep the fixed-duration credit for strength working sets unchanged.
            if snapshot is not None or item["muscle"] == "有氧":
                refill_cardio += value
            else:
                refill_strength += intensity * DEFAULT_SET_MINUTES
            key = (workout["id"], item["name"])
            by_exercise[key] = by_exercise.get(key, 0) + value
            if snapshot is None and factor is None:
                missing_kcal.add(key)
            minutes += elapsed
            net += value
            sets += 1
            estimated = estimated or not timed
    if not sets:
        return None, {}

    total = {"kcal": round0(net) if not missing_kcal else None,
             "refillBaseKcal": round0(refill_cardio + refill_strength * (factor or 0)) if not missing_kcal else None,
             "minutes": round0(minutes),
             "sets": sets, "estimatedDuration": estimated}
    return total, {key: round0(value) if key not in missing_kcal else None for key, value in by_exercise.items()}


def _workout_batches(owner, start, end):
    sessions = rows("""SELECT * FROM workout WHERE owner_id=? AND local_date BETWEEN ? AND ?
        ORDER BY id""", owner, start, end)
    if not sessions:
        return []
    groups = {session["id"]: [] for session in sessions}
    for item in rows("""SELECT s.workout_id,s.id,s.set_index,s.weight_kg,s.bodyweight_kg,s.reps,s.rpe,
            s.is_warmup,s.note,s.extra_minutes,s.historical_met,s.historical_equipment,
            s.incline_percent,s.speed_kmh,s.cardio_weight_kg,s.cardio_net_kcal,s.cardio_metrics,s.cardio_estimate_source,
            s.exercise_id,e.name,e.muscle,e.equipment,e.met,e.public_exercise_id
            FROM workout_set s JOIN exercise e ON e.id=s.exercise_id
            WHERE s.workout_id=ANY(?) AND s.is_warmup=0 ORDER BY s.id""", list(groups)):
        groups[item.pop("workout_id")].append(item)
    return [(session, groups[session["id"]]) for session in sessions]


def training_burn(owner, date):
    batches = _workout_batches(owner, date, date)
    if not batches:
        return None
    total, _ = _burn(batches, _latest_workout_weight(owner, date))
    return total


def workout_day(owner, date):
    batches = _workout_batches(owner, date, date)
    result = {"date": date, "workouts": [], "volume": 0, "sets": 0}
    weight = _latest_workout_weight(owner, date) if batches else None
    result["burn"], by_exercise = _burn(batches, weight)
    for workout, items in batches:
        grouped = {}
        # Batches arrive in insertion (set ID) order. Group by the first recorded
        # working set, not by the exercise name, so the training log follows the
        # order in which actions were added even when the same action is appended.
        for item in items:
            # Preserve original cardio notes; unknown metrics remain unknown.
            item["duration_minutes"] = item.pop("extra_minutes")
            exercise = grouped.setdefault(item["name"], {
                **{key: item[key] for key in ("exercise_id", "name", "muscle", "equipment", "met", "public_exercise_id")},
                "sets": [], "volume": 0, "e1rm": 0,
            })
            effective = round1(_weight(item))
            item["effective_kg"] = effective
            exercise["sets"].append(item)
            exercise["volume"] += effective * item["reps"]
            exercise["e1rm"] = max(exercise["e1rm"], _e1rm(effective, item["reps"]))
            result["volume"] += effective * item["reps"]
            result["sets"] += 1
        for exercise in grouped.values():
            # A merged historical exercise may have renumbered or duplicate set
            # indices; retain chronological ID as a deterministic tie-breaker.
            exercise["sets"].sort(key=lambda row: (row["set_index"], row["id"]))
            exercise["volume"] = round0(exercise["volume"])
            prior = rows("""SELECT s.weight_kg,s.bodyweight_kg,s.reps FROM workout_set s
                JOIN workout w ON w.id=s.workout_id JOIN exercise e ON e.id=s.exercise_id
                WHERE e.name=? AND w.owner_id=? AND w.local_date<? AND s.is_warmup=0""",
                         exercise["name"], owner, date)
            best = max((_e1rm(_weight(item), item["reps"]) for item in prior), default=0)
            exercise["isPr"] = bool(prior) and exercise["e1rm"] > max(0, best)
            exercise["prevBest"] = round1(best)
            exercise["burn"] = by_exercise[workout["id"], exercise["name"]]
        result["workouts"].append({**workout, "exercises": list(grouped.values())})
    result["volume"] = round1(result["volume"]) / 1000
    return result


def list_exercises(owner, query=""):
    search = str(query).strip()
    like = f"%{search}%"
    return rows("""SELECT name,alias,muscle,equipment,met,primary_muscles,secondary_muscles,reference_id,public_exercise_id FROM exercise WHERE owner_id=?
        AND COALESCE(archived,0)=0 AND (?='' OR name LIKE ? OR alias LIKE ?) ORDER BY reference_imported,muscle,name""",
                owner, search, like, like)


def part_volume(owner, end_date=None, weeks=8):
    end_date = end_date or local_date()
    monday = week_range(end_date)["monday"]
    output = []
    for index in range(weeks - 1, -1, -1):
        start = add_days(monday, -7 * index)
        end = min(end_date, add_days(start, 6))
        parts = {(item["muscle"] or "其他"): item["sets"] for item in rows("""
            SELECT e.muscle,COUNT(*) AS sets FROM workout_set s JOIN workout w ON w.id=s.workout_id
            JOIN exercise e ON e.id=s.exercise_id WHERE w.owner_id=? AND w.local_date BETWEEN ? AND ?
            AND s.is_warmup=0 GROUP BY e.muscle""", owner, start, end)}
        output.append({"from": start, "to": end, "parts": parts, "total": sum(parts.values())})
    return output


def week_kpi(owner, end_date=None):
    from .repo import average_balance, burn_for_range, range_totals

    end_date = end_date or local_date()
    week = week_range(end_date)
    start, week_end = week["from"], week["to"]
    end = min(end_date, week_end)
    previous_start, previous_end = add_days(start, -7), add_days(end, -7)

    def totals(first, last):
        return one("""SELECT COUNT(s.id) AS sets, COALESCE(SUM((s.weight_kg + COALESCE(s.bodyweight_kg,0))*s.reps),0) AS vol
            FROM workout w LEFT JOIN workout_set s ON s.workout_id=w.id AND s.is_warmup=0
            WHERE w.owner_id=? AND w.local_date BETWEEN ? AND ?""", owner, first, last)

    def sessions(first, last):
        return one("SELECT COUNT(*) AS n FROM workout WHERE owner_id=? AND local_date BETWEEN ? AND ?",
                   owner, first, last)["n"]

    current, previous = totals(start, end), totals(previous_start, previous_end)
    balance = average_balance(owner, range_totals(owner, start, end))
    previous_balance = average_balance(owner, range_totals(owner, previous_start, previous_end))
    durations = [sum(minutes for minutes, _ in _set_times(workout, items))
                 for workout, items in _workout_batches(owner, start, end) if items]
    rpe = one("""SELECT AVG(s.rpe) AS avg_rpe FROM workout_set s JOIN workout w ON w.id=s.workout_id
        WHERE w.owner_id=? AND w.local_date BETWEEN ? AND ?""", owner, start, end)["avg_rpe"]
    return {
        "from": start, "to": end, "weekTo": week_end, "source": "formula",
        "burn": burn_for_range(owner, start, end)["kcal"],
        "avgMinutes": round0(sum(durations) / len(durations)) if durations else None,
        "avgRpe": round1(rpe) if rpe is not None else None,
        "volume": round1(current["vol"] / 1000), "prevVolume": round1(previous["vol"] / 1000),
        "sets": current["sets"], "prevSets": previous["sets"],
        "sessions": sessions(start, end), "prevSessions": sessions(previous_start, previous_end),
        "balance": balance["value"], "balanceDays": balance["days"], "prevBalance": previous_balance["value"],
    }


def exercise_progress(owner, weeks=8):
    end = local_date()
    cutoff = add_days(end, -28)
    grouped = {}
    for item in rows("""SELECT e.name,e.muscle,s.weight_kg,s.bodyweight_kg,s.reps,w.local_date
        FROM workout_set s JOIN workout w ON w.id=s.workout_id JOIN exercise e ON e.id=s.exercise_id
        WHERE w.owner_id=? AND w.local_date BETWEEN ? AND ? AND s.is_warmup=0 ORDER BY w.local_date,s.id""",
                     owner, add_days(end, 1 - 7 * weeks), end):
        grouped.setdefault(item["name"], []).append(item)
    output = []
    for name, sets in grouped.items():
        best = max(_e1rm(_weight(item), item["reps"]) for item in sets)
        baseline = [item for item in sets if item["local_date"] <= cutoff] or sets[:(len(sets) + 1) // 2]
        base = max(_e1rm(_weight(item), item["reps"]) for item in baseline)
        delta = round1((best - base) / base * 100) if base > 0 else 0
        last = sets[-1]
        output.append({"name": name, "muscle": sets[0]["muscle"], "e1rm": round1(best), "delta": delta,
                       "last": {"weight": round1(_weight(last)), "reps": last["reps"], "date": last["local_date"]},
                       "status": "up" if delta > 1.5 else "down" if delta < -1.5 else "flat"})
    return sorted(output, key=lambda item: item["e1rm"], reverse=True)[:8]


@transactional
def fix_workout_set(owner, data):
    set_id = data.get("id")
    item = one("""SELECT w.local_date,s.*,e.name,e.muscle,e.met FROM workout_set s
        JOIN workout w ON w.id=s.workout_id JOIN exercise e ON e.id=s.exercise_id
        WHERE s.id=? AND w.owner_id=? FOR UPDATE OF s""", set_id, owner)
    if not item:
        return {"ok": False, "error": "没有这组记录"}
    if data.get("action") == "delete":
        execute("DELETE FROM workout_set WHERE id=?", set_id)
    else:
        if any(key in data for key in ("inclinePercent","speedKmh","durationMinutes","cardioMetrics")):
            group=cardio_group(item["name"],item["muscle"])
            if not group:
                if item["muscle"]!="有氧" or any(key in data for key in ("inclinePercent","speedKmh","cardioMetrics")):
                    raise HTTPException(422,"仅支持指定有氧动作的分段参数")
                # Other historical aerobic actions can still edit actual duration without fabricating a metric group.
                if item["cardio_metrics"] is not None or item["cardio_net_kcal"] is not None:
                    raise HTTPException(409,"历史有氧参数已冻结，不能按其他动作重新计算")
                execute("UPDATE workout_set SET extra_minutes=? WHERE id=?",data.get("durationMinutes"),set_id)
                return {"ok":True,"day":workout_day(owner,item["local_date"])}
            values=dict(item["cardio_metrics"] or {})
            for key,column in (("incline_percent","incline_percent"),("speed_kmh","speed_kmh")):
                if item[column] is not None: values.setdefault(key,item[column])
            if "cardioMetrics" in data:
                for key,val in (data.get("cardioMetrics") or {}).items():
                    if val is None: values.pop(key,None)
                    else: values[key]=val
            for key,field in (("incline_percent","inclinePercent"),("speed_kmh","speedKmh")):
                if field in data:
                    if data[field] is None: values.pop(key,None)
                    else: values[key]=data[field]
            duration=data.get("durationMinutes",item["extra_minutes"])
            if any(key in data and data[key] is not None and data[key] != item[column]
                   for key,column in (("weight","weight_kg"),("reps","reps"))):
                raise HTTPException(422,"编辑有氧参数不能修改原始负重或次数")
            metrics=parameters({"cardioMetrics":values,"durationMinutes":duration if duration else None,
                   "sets":[{"weight":0,"reps":1,"warmup":bool(item["is_warmup"])}]},item)
            snapshot_weight=item["cardio_weight_kg"]
            if snapshot_weight is None:
                measured=one("""SELECT weight_kg FROM body_metric WHERE owner_id=? AND local_date<=?
                    AND weight_kg BETWEEN 20 AND 500 ORDER BY local_date DESC LIMIT 1""",owner,item["local_date"])
                snapshot_weight=measured["weight_kg"] if measured else None
            snapshot,source=estimate(item,metrics,duration,snapshot_weight)
            # Old records may have a legacy load value; never interpret it as unloaded ACSM walking.
            if item["weight_kg"] or item["bodyweight_kg"]:
                snapshot,source=estimate({**item,"name":""},metrics,duration,snapshot_weight)
            execute("""UPDATE workout_set SET incline_percent=?,speed_kmh=?,extra_minutes=?,cardio_weight_kg=?,cardio_net_kcal=?,
                  cardio_metrics=?,cardio_estimate_source=? WHERE id=?""",metrics.get("incline_percent"),metrics.get("speed_kmh") if (metrics.get("speed_kmh") or 0)<=12 else None,
                  duration,snapshot_weight,snapshot,Jsonb(metrics),source,set_id)
        elif item["cardio_metrics"] is not None or item["incline_percent"] is not None or item["speed_kmh"] is not None:
            if data.get("weight",item["weight_kg"]) not in (None,0) or data.get("reps",item["reps"]) not in (None,1):
                raise HTTPException(422,"有氧段不能改为负重训练组")
        execute("""UPDATE workout_set SET weight_kg=COALESCE(?,weight_kg), reps=COALESCE(?,reps),
            rpe=CASE WHEN ? THEN ? ELSE rpe END WHERE id=?""",
                data.get("weight"), data.get("reps"), "rpe" in data, data.get("rpe"), set_id)
    return {"ok": True, "day": workout_day(owner, item["local_date"])}


@transactional
def add_set(owner, data):
    execute("SELECT pg_advisory_xact_lock_shared(hashtextextended(?,0))", "public-exercise-catalogue")
    workout = one("SELECT id,local_date FROM workout WHERE id=? AND owner_id=? FOR UPDATE",
                  data.get("workoutId"), owner)
    if not workout:
        return {"ok": False, "error": "没有这次训练"}
    exercise = resolve_exercise(owner, data.get("name"))
    if not exercise:
        return {"ok": False, "error": "动作名空着"}
    metrics=parameters({**data,"sets":[data]},exercise)
    duration=data.get("durationMinutes") or 0
    _insert_sets(owner, workout["id"], exercise, [data], workout["local_date"], extra_minutes=duration, metrics=metrics)
    return {"ok": True, "day": workout_day(owner, workout["local_date"])}


@transactional
def delete_workout_exercise(owner, workout_id, exercise_id):
    """Delete this exact exercise's logged sets, not the catalog item or session."""
    execute("SELECT pg_advisory_xact_lock_shared(hashtextextended(?,0))", "public-exercise-catalogue")
    workout = one("SELECT id,local_date FROM workout WHERE id=? AND owner_id=? FOR UPDATE", workout_id, owner)
    if not workout:
        return {"ok": False, "error": "没有这次训练"}
    exercise = one("SELECT id FROM exercise WHERE id=? AND owner_id=?", exercise_id, owner)
    if not exercise:
        return {"ok": False, "error": "本次训练没有这个动作"}
    deleted = rows("""DELETE FROM workout_set WHERE workout_id=? AND exercise_id=? RETURNING id""", workout_id, exercise_id)
    if not deleted:
        return {"ok": False, "error": "本次训练没有这个动作"}
    execute("DELETE FROM pr_event WHERE owner_id=? AND set_id=ANY(?)", owner, [item["id"] for item in deleted])
    return {"ok": True, "deletedSets": len(deleted), "day": workout_day(owner, workout["local_date"])}


@transactional
def delete_workout(owner, workout_id):
    workout = one("DELETE FROM workout WHERE id=? AND owner_id=? RETURNING local_date", workout_id, owner)
    if not workout:
        return {"ok": False, "error": "没有这次训练"}
    return {"ok": True, "day": workout_day(owner, workout["local_date"])}


@transactional
def delete_exercise(owner, name):
    # Deleting must not create a missing exercise or affect a different alias/variant.
    exercise = one("SELECT * FROM exercise WHERE owner_id=? AND name=?", owner, name)
    if not exercise:
        return {"ok": False, "error": "没有这个动作"}
    if exercise.get("public_exercise_id"):
        raise HTTPException(409, "公共动作不能通过个人接口删除")
    used = one("SELECT COUNT(*) AS n FROM workout_set WHERE exercise_id=?", exercise["id"])["n"]
    if used:
        execute("UPDATE exercise SET archived=1 WHERE id=?", exercise["id"])
    else:
        execute("DELETE FROM exercise WHERE id=?", exercise["id"])
    return {"ok": True, "archived": bool(used), "name": exercise["name"], "sets": used}
