"""Nutrition budget formulas; inputs retain precision until display."""
from datetime import date

MACROS = ("carbs", "protein", "fat")
FIELDS = ("kcal", *MACROS)
ACTIVITY = {"sedentary": 1.2, "light": 1.35, "active": 1.5}
DEFAULT_GOAL_OFFSETS = {"cut": 10, "maintain": 0, "bulk": 10}


def resting_estimate(profile, weight, day):
    birthday = profile.get("birth_date")
    years = profile.get("birth_year")
    sex = profile.get("sex")
    height = profile.get("height_cm")
    if not (weight and height and (birthday or years) and sex in {"male", "female"}):
        return None
    when = date.fromisoformat(day)
    if birthday:
        born = date.fromisoformat(birthday)
        age = when.year - born.year - ((when.month, when.day) < (born.month, born.day))
    else:
        age = when.year - years
    if age < (18 if birthday else 19):
        return None
    bmr = 10 * weight + 6.25 * height - 5 * age + (-161 if sex == "female" else 5)
    if bmr <= 0:
        return None
    activity = profile.get("activity")
    baseline = bmr * ACTIVITY.get(activity, ACTIVITY["sedentary"])
    return {"bmr": bmr, "tdee": baseline, "formula": baseline, "source": "formula",
            "activityFactor": ACTIVITY.get(activity, ACTIVITY["sedentary"]),
            "activityAssumed": activity not in ACTIVITY, "ageEstimated": not birthday}


def auto_targets(weight, baseline, goal, offsets=None):
    offsets = {**DEFAULT_GOAL_OFFSETS, **(offsets or {})}
    goal = goal if goal in offsets else "maintain"
    adjustment = -offsets[goal] if goal == "cut" else offsets[goal]
    kcal = baseline * (1 + adjustment / 100)
    protein = weight * (2 if goal == "cut" else 1.8)
    fat = kcal * .25 / 9
    carbs = (kcal - protein * 4 - fat * 9) / 4
    return {"kcal": kcal, "carbs": carbs, "protein": protein, "fat": fat} if kcal > 0 and carbs >= 0 else None


def macro_kcal(macros):
    return macros["carbs"] * 4 + macros["protein"] * 4 + macros["fat"] * 9


def ratio_targets(weight, ratios):
    if not weight:
        return None
    macros = {key: weight * ratios[key] for key in MACROS}
    return {"kcal": macro_kcal(macros), **macros}


def workout_refill(target, actual, fraction):
    if not target.get("workoutRefill") or target.get("protected") or target["kcal"] is None or fraction <= 0:
        return 0, "disabled"
    if not actual or actual.get("kcal") is None:
        return 0, "no-workout"
    if actual.get("estimatedDuration"):
        return 0, "uncertain-duration"
    return actual["kcal"] * fraction, "calculated"
