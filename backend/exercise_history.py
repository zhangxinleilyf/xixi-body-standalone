"""Account-scoped history and date-aggregated progress for one exact exercise."""
import math
import re

from fastapi import HTTPException

from .db import connection
from .store import round1
from .workouts import _duration, _minutes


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


def _positive(value):
    return value is not None and math.isfinite(value) and value > 0


# Parameter trends never synthesize new speeds, distance, grade or pace.
# Extensive quantities add; rates need actual duration or distance weights.
CARDIO_SUM_FIELDS = {"distance_km","floors","steps","laps","repetitions",
                     "active_minutes","rest_minutes","elevation_gain_m"}
CARDIO_TIME_FIELDS = {"speed_kmh","incline_percent","power_watts","cadence_rpm",
                      "stroke_rate_spm","steps_per_min","reps_per_min","avg_heart_rate_bpm"}
CARDIO_DISTANCE_FIELDS = {"pace_sec_per_km","pace_sec_per_500m","pace_sec_per_100m"}
CARDIO_DETAIL_FIELDS = (CARDIO_SUM_FIELDS | CARDIO_TIME_FIELDS | CARDIO_DISTANCE_FIELDS |
                        {"resistance_level","pool_length_m","load_kg","rpe"})


def _finite_metric(value):
    return type(value) in (int,float) and math.isfinite(value) and value >= 0


def _structured_metrics(item):
    raw = item.get("cardio_metrics")
    data = {k:v for k,v in raw.items() if k in CARDIO_DETAIL_FIELDS and _finite_metric(v)} if isinstance(raw,dict) else {}
    if isinstance(raw,dict) and raw.get("effort_level") in ("moderate","vigorous"):
        data["effort_level"]=raw["effort_level"]
    for key in ("incline_percent","speed_kmh","rpe"):
        if key not in data and _finite_metric(item.get(key)):
            data[key] = item[key]
    return data


def _parameter_trends(segments):
    """Aggregate actual values only, without using estimated time as rate weights."""
    output = {}
    for key in sorted(CARDIO_SUM_FIELDS | CARDIO_TIME_FIELDS | CARDIO_DISTANCE_FIELDS):
        matches = [seg for seg in segments if key in seg["metrics"]]
        if not matches:
            continue
        if key in CARDIO_SUM_FIELDS:
            output[key] = sum(seg["metrics"][key] for seg in matches)
            continue
        if len(matches) == 1:
            output[key] = matches[0]["metrics"][key]
            continue
        weights = [seg["metrics"].get("distance_km") if key in CARDIO_DISTANCE_FIELDS else
                   seg["durationMinutes"] if not seg["estimated"] else None for seg in matches]
        if all(_positive(w) for w in weights):
            output[key] = sum(seg["metrics"][key]*w for seg,w in zip(matches,weights))/sum(weights)
    return {k:round(v,3) if k=="distance_km" else _value(v) for k,v in output.items()}


def _cardio_metrics(session, items, exercise_id):
    """Allocate only a real recorded session clock, never a made-up default duration.

    Direct segment durations or explicit cardio notes are recorded. Unknown legacy
    segment durations may receive a proportional share of the logged session
    clock after known durations; later additions (extra_minutes=0) are unknown.
    """
    known, unknown = {}, []
    for item in items:
        explicit = item["extra_minutes"]
        note = _minutes(item["note"]) if item["muscle"] == "有氧" else 0
        if _positive(explicit):
            known[item["id"]] = (explicit, False)
        elif explicit is None and _positive(note):
            known[item["id"]] = (note, False)
        elif explicit is None:
            unknown.append(item)
    # A workout-level note can describe a specific exercise only if one
    # working segment exists. Otherwise the note is too ambiguous to use.
    if len(items) == 1 and items[0]["id"] not in known and items[0]["extra_minutes"] is None:
        note = _minutes(session["note"])
        if _positive(note):
            known[items[0]["id"]] = (note, False)
            unknown = []
    clock = _duration(session)
    if unknown and _positive(clock):
        remaining = clock - sum(v[0] for v in known.values())
        if remaining > 0:
            for item in unknown:
                known[item["id"]] = (remaining / len(unknown), True)
    target = [item for item in items if item["exercise_id"] == exercise_id]
    rec, est, net, segments = [], [], [], []
    notes = list(dict.fromkeys(item["note"] for item in target if item["note"]))
    missing_duration = missing_energy = False
    default_met = acsm = met_based = False
    sources=set()
    for item in target:
        duration = known.get(item["id"])
        metrics = _structured_metrics(item)
        segment = {"metrics": metrics,
                   "inclinePercent": metrics.get("incline_percent"),
                   "speedKmh": metrics.get("speed_kmh"),
                   "durationMinutes": duration[0] if duration else None,
                   "estimated": duration[1] if duration else False,
                   "estimateSource": None}
        if metrics:
            segments.append(segment)
        if not duration:
            missing_duration = missing_energy = True
            continue
        minutes, estimated = duration
        (est if estimated else rec).append(minutes)
        snapshot = item.get("cardio_net_kcal")
        if _finite_metric(snapshot):
            # New structured sessions preserve the exact persisted energy
            # method/weight snapshot. Old snapshot column originally only
            # contained the ACSM treadmill-walking calculation.
            source_name = item.get("cardio_estimate_source") or "acsm_walk"
            segment["estimateSource"] = source_name
            sources.add(source_name)
            net.append(snapshot)
            acsm = acsm or "acsm" in source_name.lower()
            met_based = met_based or "met" in source_name.lower()
            continue
        weight = item.get("cardio_weight_kg") or session["historical_weight_kg"]
        if not _positive(weight):
            missing_energy = True
            continue
        met = item["historical_met"] if item["historical_met"] is not None else item["met"]
        if not _positive(met):
            met = 5
            default_met = True
        net.append(max(met - 1, 0) * 3.5 * weight / 200 * minutes)
        source_name="legacy_met"
        segment["estimateSource"]=source_name
        sources.add(source_name)
        met_based = True
    return {"sessions": 1, "recordedMinutes": _known_sum(rec), "estimatedMinutes": _known_sum(est),
            "durationMinutes": _known_sum(rec + est), "netKcal": _known_sum(net),
            "incompleteDurationSessions": int(missing_duration), "incompleteEnergySessions": int(missing_energy),
            "defaultMetSessions": int(default_met), "acsmSessions":int(acsm), "metEstimateSessions":int(met_based),
            "estimateSources":sorted(sources),"parameters":_parameter_trends(segments),
            "notes": notes, "segments":segments}


def _cardio_aggregate(rows):
    return {"sessions": sum(r["sessions"] for r in rows),
            "estimateSources":sorted({source for r in rows for source in r["estimateSources"]}),
            "parameters":_parameter_trends([seg for r in rows for seg in r["segments"]]),
            **{k: _known_sum(r[k] for r in rows) for k in
                ("recordedMinutes","estimatedMinutes","durationMinutes","netKcal")},
            **{k: sum(r[k] for r in rows) for k in
                ("incompleteDurationSessions","incompleteEnergySessions","defaultMetSessions","acsmSessions","metEstimateSessions")}}


def _cardio_output(row):
    output={**row, **{k: _value(row[k]) for k in
        ("recordedMinutes","estimatedMinutes","durationMinutes","netKcal")}}
    if "segments" in output:
        output["segments"]=[{**seg,"durationMinutes":_value(seg["durationMinutes"])} for seg in row["segments"]]
    return output


def _cardio_history(conn, exercise, where, args, view, page):
    where += " AND COALESCE(s.is_warmup,0)=0"
    total = conn.execute("""SELECT COUNT(DISTINCT w.id) n FROM workout_set s
        JOIN workout w ON w.id=s.workout_id WHERE """ + where, args).fetchone()["n"]
    pages=max(1,(total+PAGE_SIZE-1)//PAGE_SIZE)
    page=min(page,pages)
    query="""SELECT w.*, (SELECT bm.weight_kg FROM body_metric bm
        WHERE bm.owner_id=w.owner_id AND bm.local_date<=w.local_date
        AND bm.weight_kg IS NOT NULL ORDER BY bm.local_date DESC LIMIT 1) AS historical_weight_kg
        FROM workout w WHERE w.id IN (SELECT DISTINCT w.id FROM workout_set s
            JOIN workout w ON w.id=s.workout_id WHERE """+where+""")
        ORDER BY w.local_date DESC,w.id DESC"""
    parameters=args
    if view=="history":
        query+=" LIMIT %s OFFSET %s"
        parameters=(*args,PAGE_SIZE,(page-1)*PAGE_SIZE)
    sessions=conn.execute(query,parameters).fetchall()
    grouped={r["id"]:[] for r in sessions}
    if grouped:
        items=conn.execute("""SELECT s.id,s.exercise_id,s.workout_id,s.note,s.extra_minutes,s.rpe,
            s.historical_met,s.incline_percent,s.speed_kmh,s.cardio_weight_kg,s.cardio_net_kcal,
            s.cardio_metrics,s.cardio_estimate_source,e.met,e.muscle FROM workout_set s
            JOIN workout w ON w.id=s.workout_id JOIN exercise e ON e.id=s.exercise_id
            WHERE w.owner_id=%s AND e.owner_id=w.owner_id AND s.workout_id=ANY(%s)
            AND COALESCE(s.is_warmup,0)=0 ORDER BY s.id""",(args[0],list(grouped))).fetchall()
        for item in items:
            grouped[item["workout_id"]].append(item)
    raw=[{"workoutId":w["id"],"date":w["local_date"],"title":w["title"],
          **_cardio_metrics(w,grouped[w["id"]],exercise["id"])} for w in sessions]
    if view=="history":
        return {"rows":[_cardio_output(r) for r in raw],"page":page,"pages":pages,"total":total}
    dates={}
    for row in raw:
        dates.setdefault(row["date"],[]).append(row)
    points=[{"date":date,**_cardio_aggregate(day_rows)} for date,day_rows in sorted(dates.items())]
    return {"points":[_cardio_output(r) for r in points],
            "summary":_cardio_output({"days":len(points),**_cardio_aggregate(raw)})}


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
        if exercise["muscle"]=="有氧":
            data=_cardio_history(conn,exercise,where,args,view,page)
        else:
            data = _history(conn, exercise, where, args, page) if view == "history" else _stats(conn, exercise, where, args)
        return {"exercise": {key: exercise[key] for key in ("name", "muscle", "equipment")},
                "year": year, "years": [int(row["year"]) for row in years], **data}
