"""Body metrics and energy rules shared by the HTTP and assistant APIs."""
import csv
import json
from pathlib import Path

from .store import add_days, day_diff, execute, latest_weight, local_date, now, one, round0, round1, rows, transactional, week_range
from .workouts import training_burn
from .energy_targets import DEFAULT_GOAL_OFFSETS, FIELDS, auto_targets, ratio_targets, resting_estimate

DATA = Path(__file__).resolve().parents[1] / "data"


@transactional
def seed_exercises(owner="master"):
    with (DATA / "exercise.csv").open(encoding="utf-8", newline="") as source:
        entries = list(csv.DictReader(source))
    for row in entries:
        name, alias, muscle, equipment = (row[key] or "" for key in ("name", "alias", "muscle", "equipment"))
        execute("""INSERT INTO exercise(owner_id,name,alias,muscle,equipment,met,created_at)
            VALUES (?,?,?,?,?,?,?) ON CONFLICT DO NOTHING""",
            owner, name, alias, muscle, equipment, float(row["met"] or 5), now())
        execute("""UPDATE exercise SET muscle=COALESCE(NULLIF(muscle,''),?),equipment=COALESCE(NULLIF(equipment,''),?),alias=CASE WHEN alias='' THEN ? ELSE alias END
            WHERE owner_id=? AND name=? AND archived=0 AND (COALESCE(muscle,'')='' OR COALESCE(equipment,'')='')""", muscle, equipment, alias, owner, name)
    from . import exercise_reference, exercise_merge
    exercise_merge.merge_master_rows(owner)
    exercise_reference.seed(owner)
    return len(entries)


@transactional
def seed_foods(owner="master"):
    count = one("SELECT COUNT(*) AS n FROM food WHERE owner_id=?", owner)["n"]
    if count:
        return count
    with (DATA / "food.csv").open(encoding="utf-8", newline="") as source:
        entries = list(csv.reader(source))[1:]
    for name, alias, unit, serving, carbs, protein, fat, kcal, *_ in entries:
        execute("""INSERT INTO food(owner_id,name,alias,base_unit,serving_grams,carbs,protein,fat,kcal,source,created_at,updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,'builtin',?,?) ON CONFLICT DO NOTHING""", owner, name, alias, unit or "g",
            float(serving or 0) or None, *(float(value or 0) for value in (carbs, protein, fat, kcal)), now(), now())
    return len(entries)


def get_profile(owner="master"):
    return one("SELECT * FROM profile WHERE owner_id=?", owner)


@transactional
def set_profile(owner, patch, weight=None):
    one("SELECT owner_id FROM standalone_user WHERE owner_id=? FOR UPDATE", owner)
    keys = ("sex", "birth_year", "height_cm", "activity", "goal", "target_weight", "birth_date")
    current = {**(get_profile(owner) or {}), **patch}
    if current.get("birth_date"):
        current["birth_year"] = int(current["birth_date"][:4])
    execute("""INSERT INTO profile(owner_id,sex,birth_year,height_cm,activity,goal,target_weight,birth_date,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(owner_id) DO UPDATE SET sex=excluded.sex,birth_year=excluded.birth_year,
        height_cm=excluded.height_cm,activity=excluded.activity,goal=excluded.goal,target_weight=excluded.target_weight,
        birth_date=excluded.birth_date,updated_at=excluded.updated_at""", owner, *(current.get(key) for key in keys), now())
    if weight is not None:
        log_body(owner, local_date(), {"weight": weight})
    return get_profile(owner)


def body_at(owner, date):
    return {"body": one("""SELECT weight_kg AS weight,body_fat,waist_cm AS waist,note,
            chest_cm AS chest,arm_cm AS arm,hip_cm AS hip,thigh_cm AS thigh FROM body_metric
            WHERE owner_id=? AND local_date=?""", owner, date),
        "weighIns": rows("""SELECT weight_kg AS weight,local_date AS date FROM body_metric
            WHERE owner_id=? AND local_date<=? AND weight_kg IS NOT NULL ORDER BY local_date DESC LIMIT 2""", owner, date)}


def log_body(owner, date, patch=None):
    patch = patch or {}
    values = [round1(patch[key]) if patch.get(key) is not None else None
              for key in ("weight", "body_fat", "waist", "chest", "arm", "hip", "thigh")]
    note = patch.get("note")
    saved = one("""INSERT INTO body_metric(owner_id,local_date,weight_kg,body_fat,waist_cm,
        chest_cm,arm_cm,hip_cm,thigh_cm,note,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,COALESCE(?,''),?) ON CONFLICT(owner_id,local_date) DO UPDATE SET
        weight_kg=COALESCE(excluded.weight_kg,body_metric.weight_kg),
        body_fat=COALESCE(excluded.body_fat,body_metric.body_fat),
        waist_cm=COALESCE(excluded.waist_cm,body_metric.waist_cm),
        chest_cm=COALESCE(excluded.chest_cm,body_metric.chest_cm),
        arm_cm=COALESCE(excluded.arm_cm,body_metric.arm_cm),
        hip_cm=COALESCE(excluded.hip_cm,body_metric.hip_cm),
        thigh_cm=COALESCE(excluded.thigh_cm,body_metric.thigh_cm),
        note=COALESCE(?,body_metric.note) RETURNING weight_kg AS weight,body_fat AS fat,waist_cm AS waist,
        chest_cm AS chest,arm_cm AS arm,hip_cm AS hip,thigh_cm AS thigh,note""",
        owner, date, *values, note, now(), note)
    return {"date": date, **saved}


def log_weight(owner, date, weight):
    log_body(owner, date, {"weight": weight})


def delete_body(owner, date):
    deleted = one("DELETE FROM body_metric WHERE owner_id=? AND local_date=? RETURNING id", owner, date)
    return {"ok": True} if deleted else {"ok": False, "error": "这天没有身体记录"}


def body_series(owner, days=30):
    end = local_date()
    return rows("""SELECT local_date AS date,weight_kg AS kg,body_fat AS fat,waist_cm AS waist,
        chest_cm AS chest,arm_cm AS arm,hip_cm AS hip,thigh_cm AS thigh FROM body_metric
        WHERE owner_id=? AND local_date BETWEEN ? AND ? ORDER BY local_date""", owner, add_days(end, 1 - max(1, days)), end)


def weight_series(owner="master", days=30):
    points = [{"date": row["date"], "kg": row["kg"]} for row in body_series(owner, days) if row["kg"] is not None]
    delta = None
    if len(points) >= 2:
        a, b = points[-2:]
        days_between = max(1, day_diff(a["date"], b["date"]))
        delta = {"from": a["kg"], "to": b["kg"], "diff": round1(b["kg"] - a["kg"]),
                 "days": days_between, "perWeek": round1((b["kg"] - a["kg"]) / days_between * 7)}
    return {"points": points, "delta": delta, "count": len(points)}


def energy(owner="master", date=None):
    date = date or local_date()
    weigh_in = latest_weight(owner, date)
    if not weigh_in:
        return None
    weight = weigh_in["weight_kg"]
    result = resting_estimate(get_profile(owner) or {}, weight, date)
    if result is not None:
        result.update(weight=weight, weightDate=weigh_in["local_date"])
    return result


def get_target(owner="master", date=None, estimate=None):
    date = date or local_date()
    manual = one("SELECT kcal,carbs,protein,fat,macro_ratios FROM diet_target WHERE owner_id=?", owner)
    preferences = one("SELECT workout_refill,refill_fraction,goal_offsets,water_goal_ml FROM diet_preferences WHERE owner_id=?", owner) or {}
    offsets = {**DEFAULT_GOAL_OFFSETS, **(preferences.get("goal_offsets") or {})}
    weigh_in = latest_weight(owner, date)
    weight = weigh_in and weigh_in["weight_kg"]
    ratios = manual and manual["macro_ratios"]
    mode = ("ratio" if ratios is not None else "fixed") if manual else "auto"
    goal = (get_profile(owner) or {}).get("goal") or "maintain"
    if mode == "ratio":
        target = ratio_targets(weight, ratios)
    elif mode == "fixed":
        target = manual
    else:
        estimate = estimate or energy(owner, date)
        target = auto_targets(weight, estimate["tdee"], goal, offsets) if estimate else None
    return {**{key: (target or {}).get(key) for key in FIELDS}, "protected": manual is not None,
            "mode": mode, "weight": weight, "ratios": ratios, "goal": goal, "goalOffsets": offsets,
            "waterGoalMl": preferences.get("water_goal_ml", 2000),
            "workoutRefill": preferences.get("workout_refill", 1) != 0,
            "refillFraction": preferences.get("refill_fraction", .5)}


def set_target(owner, target, ratios=None):
    weight = (latest_weight(owner) or {}).get("weight_kg")
    execute("""INSERT INTO diet_target(owner_id,kcal,carbs,protein,fat,base_weight,set_at,updated_at,macro_ratios)
        VALUES (?,?,?,?,?,?,?,?,?::jsonb) ON CONFLICT(owner_id) DO UPDATE SET kcal=excluded.kcal,
        carbs=excluded.carbs,protein=excluded.protein,fat=excluded.fat,base_weight=excluded.base_weight,
        set_at=excluded.set_at,updated_at=excluded.updated_at,macro_ratios=excluded.macro_ratios""",
        owner, *(target[key] for key in FIELDS), weight, now(), now(), json.dumps(ratios) if ratios is not None else None)


@transactional
def update_target(owner, options):
    if options.get("protect") is False:
        execute("DELETE FROM diet_target WHERE owner_id=?", owner)
    elif options.get("ratios") is not None:
        set_target(owner, ratio_targets(latest_weight(owner)["weight_kg"], options["ratios"]), options["ratios"])
    elif options.get("manual"):
        set_target(owner, options["manual"])
    if options.get("workoutRefill") is not None or options.get("refillFraction") is not None:
        enabled = None if options["workoutRefill"] is None else int(options["workoutRefill"])
        execute("""INSERT INTO diet_preferences(owner_id,workout_refill,refill_fraction)
            VALUES (?,COALESCE(?,1),COALESCE(?,0.5)) ON CONFLICT(owner_id) DO UPDATE SET
            workout_refill=COALESCE(?,diet_preferences.workout_refill),
            refill_fraction=COALESCE(?,diet_preferences.refill_fraction)""",
            owner, enabled, options["refillFraction"], enabled, options["refillFraction"])
    if options.get("waterGoalMl") is not None:
        execute("""INSERT INTO diet_preferences(owner_id,workout_refill,water_goal_ml)
            VALUES (?,1,?) ON CONFLICT(owner_id) DO UPDATE SET water_goal_ml=excluded.water_goal_ml""",
            owner, options["waterGoalMl"])
    if options.get("goalOffsets") is not None:
        execute("""INSERT INTO diet_preferences(owner_id,workout_refill,goal_offsets)
            VALUES (?,1,?::jsonb) ON CONFLICT(owner_id) DO UPDATE SET goal_offsets=excluded.goal_offsets""",
            owner, json.dumps(options["goalOffsets"]))


def burn_for_range(owner, start, end):
    total = days = 0
    while start <= end:
        burn = training_burn(owner, start)
        if burn and burn["kcal"]:
            total += burn["kcal"]
            days += 1
        start = add_days(start, 1)
    return {"kcal": total, "days": days}


_UNSET = object()


def expenditure(owner, date, intake, main_meals, base=_UNSET, burn=_UNSET):
    base = (energy(owner, date) if base is _UNSET else base) or {}
    burn = (training_burn(owner, date) if burn is _UNSET else burn) or {}
    status = ("day-open" if date >= local_date() else "insufficient-meals" if main_meals < 2
              else "estimated" if base else "missing-baseline")
    exercise = burn.get("kcal") or 0
    if status == "estimated" and burn and (burn.get("estimatedDuration") or burn.get("kcal") is None):
        status = "uncertain-training"
    tdee = round1(base["tdee"] + exercise) if base and (not burn or burn.get("kcal") is not None) else None
    return {"status": status, "intake": round1(intake), "bmr": base.get("bmr"), "tdee": tdee,
            "base": base.get("tdee"), "burn": exercise, "weightDate": base.get("weightDate"),
            "diff": round1(intake - tdee) if status == "estimated" else None}


def average_balance(owner, totals):
    samples = [expenditure(owner, row["local_date"], row["kcal"], row["mainMeals"])["diff"]
               for row in totals if row["mainMeals"] >= 2 and row["local_date"] < local_date()]
    known = [value for value in samples if value is not None]
    return {"value": round1(sum(known) / len(known)) if known else None, "days": len(known)}

# Keep the repository's public interface together for both API adapters.
from .nutrition import (
    add_meal, add_water, daily_series, day_summary, fix_meal, get_water, history,
    macros_for, meal_split, range_totals, search_foods, to_grams, week_macros, week_summary,
)
from .workouts import (
    add_set, delete_exercise, delete_workout, exercise_progress, fix_workout_set, list_exercises,
    log_workout, part_volume, resolve_exercise, set_exercise_category, week_kpi, workout_day,
)
