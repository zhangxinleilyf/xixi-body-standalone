import re

from .store import add_days, execute, local_date, now, one, round0, round1, rows, transactional, week_range


def _e1rm(weight, reps):
    return round1(weight * (1 + min(reps, 10) / 30)) if reps else 0


def _weight(set_row):
    return (set_row["weight_kg"] or 0) + (set_row["bodyweight_kg"] or 0)


def _latest_workout_weight(owner, date=None):
    row = one("""SELECT weight_kg FROM body_metric WHERE owner_id=? AND weight_kg IS NOT NULL
        AND local_date<=? ORDER BY local_date DESC LIMIT 1""", owner, date or local_date())
    return row["weight_kg"] if row else None


def resolve_exercise(owner, name, muscle="", equipment="", met=None):
    name = str(name or "").strip()
    if not name:
        return None
    exact = one("SELECT * FROM exercise WHERE owner_id=? AND name=?", owner, name)
    if not exact:
        alias = one("SELECT * FROM exercise WHERE owner_id=? AND alias LIKE ? ORDER BY LENGTH(name) LIMIT 1",
                    owner, f"%{name}%")
        if alias:
            return alias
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
    next_alias = "、".join(filter(None, (exercise["alias"], alias)))
    updated = one("""UPDATE exercise SET muscle=COALESCE(?,muscle), equipment=COALESCE(?,equipment),
        met=COALESCE(?,met), alias=? WHERE id=? RETURNING name,muscle,equipment,met""",
                  muscle, equipment, met, next_alias, exercise["id"])
    return {"ok": True, "exercise": updated}


def _insert_sets(owner, workout, exercise, sets):
    index = one("SELECT COALESCE(MAX(set_index),0) AS n FROM workout_set WHERE workout_id=? AND exercise_id=?",
                workout, exercise["id"])["n"]
    bodyweight = _latest_workout_weight(owner) if exercise["equipment"] == "自重" else None
    for offset, item in enumerate(sets, start=1):
        execute("""INSERT INTO workout_set
            (workout_id,exercise_id,set_index,weight_kg,bodyweight_kg,reps,rpe,is_warmup,note)
            VALUES (?,?,?,?,?,?,?,?,?)""", workout, exercise["id"], index + offset,
                round1(item.get("weight") or 0), bodyweight, int(item.get("reps") or 0),
                item.get("rpe"), int(bool(item.get("warmup"))), item.get("note") or "")


@transactional
def log_workout(owner, data):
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
            _insert_sets(owner, workout["id"], exercise, sets)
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


def training_burn(owner, date):
    workouts = rows("SELECT * FROM workout WHERE owner_id=? AND local_date=?", owner, date)
    weight = _latest_workout_weight(owner, date) if workouts else None
    sets = minutes = net = 0
    estimate = False
    for workout in workouts:
        items = rows("""SELECT e.muscle,e.met,s.note FROM workout_set s JOIN exercise e ON e.id=s.exercise_id
            WHERE s.workout_id=? AND s.is_warmup=0 ORDER BY s.id""", workout["id"])
        sets += len(items)
        logged = _minutes(workout["note"])
        known = [(_minutes(item["note"]) or (logged if len(items) == 1 else 0)) if item["muscle"] == "有氧"
                 else 0 for item in items]
        fixed = sum(known)
        missing = known.count(0)
        duration = _duration(workout) or logged
        if (missing and duration <= fixed) or (duration and fixed > duration):
            estimate = True
        for item, recorded in zip(items, known):
            elapsed = recorded or ((duration - fixed) / missing if duration > fixed else 3)
            minutes += elapsed
            net += max((item["met"] or 5) - 1, 0) * elapsed
    if not sets:
        return None
    return {"kcal": round0(net * 3.5 * weight / 200) if weight else None,
            "minutes": round0(minutes), "sets": sets, "estimatedDuration": estimate}


def workout_day(owner, date):
    workouts = rows("SELECT * FROM workout WHERE owner_id=? AND local_date=? ORDER BY id", owner, date)
    result = {"date": date, "workouts": [], "volume": 0, "sets": 0}
    weight = _latest_workout_weight(owner) if workouts else None
    for workout in workouts:
        grouped = {}
        for item in rows("""SELECT s.id,s.set_index,s.weight_kg,s.bodyweight_kg,s.reps,s.rpe,s.is_warmup,
            e.name,e.muscle,e.equipment,e.met FROM workout_set s JOIN exercise e ON e.id=s.exercise_id
            WHERE s.workout_id=? AND s.is_warmup=0 ORDER BY e.name,s.set_index""", workout["id"]):
            exercise = grouped.setdefault(item["name"], {
                **{key: item[key] for key in ("name", "muscle", "equipment", "met")},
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
            exercise["volume"] = round0(exercise["volume"])
            prior = rows("""SELECT s.weight_kg,s.bodyweight_kg,s.reps FROM workout_set s
                JOIN workout w ON w.id=s.workout_id JOIN exercise e ON e.id=s.exercise_id
                WHERE e.name=? AND w.owner_id=? AND w.local_date<? AND s.is_warmup=0""",
                         exercise["name"], owner, date)
            best = max((_e1rm(_weight(item), item["reps"]) for item in prior), default=0)
            exercise["isPr"] = bool(prior) and exercise["e1rm"] > max(0, best)
            exercise["prevBest"] = round1(best)
            exercise["burn"] = round0((exercise["met"] or 5) * 3.5 * weight / 200 *
                                      len(exercise["sets"]) * 3) if weight else None
        result["workouts"].append({**workout, "exercises": list(grouped.values())})
    result["volume"] = round1(result["volume"]) / 1000
    result["burn"] = training_burn(owner, date)
    return result


def list_exercises(owner, query=""):
    search = str(query).strip()
    like = f"%{search}%"
    return rows("""SELECT name,alias,muscle,equipment,met FROM exercise WHERE owner_id=?
        AND COALESCE(archived,0)=0 AND (?='' OR name LIKE ? OR alias LIKE ?) ORDER BY muscle,name""",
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
    durations = [value for item in rows("""SELECT started_at,ended_at,duration_minutes FROM workout
        WHERE owner_id=? AND local_date BETWEEN ? AND ?""", owner, start, end) if (value := _duration(item))]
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
    item = one("""SELECT w.local_date FROM workout_set s JOIN workout w ON w.id=s.workout_id
        WHERE s.id=? AND w.owner_id=? FOR UPDATE OF s""", set_id, owner)
    if not item:
        return {"ok": False, "error": "没有这组记录"}
    if data.get("action") == "delete":
        execute("DELETE FROM workout_set WHERE id=?", set_id)
    else:
        execute("""UPDATE workout_set SET weight_kg=COALESCE(?,weight_kg), reps=COALESCE(?,reps),
            rpe=CASE WHEN ? THEN ? ELSE rpe END WHERE id=?""",
                data.get("weight"), data.get("reps"), "rpe" in data, data.get("rpe"), set_id)
    return {"ok": True, "day": workout_day(owner, item["local_date"])}


@transactional
def add_set(owner, data):
    workout = one("SELECT id,local_date FROM workout WHERE id=? AND owner_id=? FOR UPDATE",
                  data.get("workoutId"), owner)
    if not workout:
        return {"ok": False, "error": "没有这次训练"}
    exercise = resolve_exercise(owner, data.get("name"))
    if not exercise:
        return {"ok": False, "error": "动作名空着"}
    _insert_sets(owner, workout["id"], exercise, [data])
    return {"ok": True, "day": workout_day(owner, workout["local_date"])}


@transactional
def delete_workout(owner, workout_id):
    workout = one("DELETE FROM workout WHERE id=? AND owner_id=? RETURNING local_date", workout_id, owner)
    if not workout:
        return {"ok": False, "error": "没有这次训练"}
    return {"ok": True, "day": workout_day(owner, workout["local_date"])}


@transactional
def delete_exercise(owner, name):
    exercise = resolve_exercise(owner, name)
    if not exercise:
        return {"ok": False, "error": "没有这个动作"}
    used = one("SELECT COUNT(*) AS n FROM workout_set WHERE exercise_id=?", exercise["id"])["n"]
    if used:
        execute("UPDATE exercise SET archived=1 WHERE id=?", exercise["id"])
    else:
        execute("DELETE FROM exercise WHERE id=?", exercise["id"])
    return {"ok": True, "archived": bool(used), "name": exercise["name"], "sets": used}
