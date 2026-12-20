"""Owner-scoped physique comparisons and review drafts."""
import json
import os
import re
from threading import Lock
from urllib.request import HTTPRedirectHandler, Request, build_opener

from .store import add_days, local_date, one, round0, rows
from .assessment import assessment_facts


def _lift_comparisons(owner, start, end, current_start=None):
    grouped = {}
    for item in rows("""SELECT e.id AS exercise,e.name,w.local_date AS date,
        s.weight_kg+COALESCE(s.bodyweight_kg,0) AS weight,s.bodyweight_kg AS bodyweight,s.reps
        FROM workout_set s JOIN workout w ON w.id=s.workout_id JOIN exercise e ON e.id=s.exercise_id
        WHERE w.owner_id=? AND w.local_date BETWEEN ? AND ? AND s.is_warmup=0 AND s.reps>0
        AND COALESCE(e.muscle,'')!='有氧' AND s.weight_kg+COALESCE(s.bodyweight_kg,0)>0
        ORDER BY w.local_date DESC, weight DESC, s.reps DESC, s.id DESC""", owner, start, end):
        grouped.setdefault(item["exercise"], []).append(item)

    def describe(item):
        return {"date": item["date"], "weight": round(item["weight"], 2),
                "reps": item["reps"], "bodyweight": item["bodyweight"] is not None}

    lifts = []
    for sets in grouped.values():
        current = sets[0]
        if current["date"] < (current_start or start):
            continue
        previous = next((item for item in sets if item["date"] < current["date"] and item["reps"] == current["reps"]
                         and (item["bodyweight"] is None) == (current["bodyweight"] is None)), None)
        lifts.append({"name": current["name"], "current": describe(current),
                      "previous": describe(previous) if previous else None})
    lifts.sort(key=lambda lift: lift["current"]["date"], reverse=True)
    lifts.sort(key=lambda lift: lift["previous"] is None)
    return lifts[:6]


def physique_trend(owner, end=None):
    from .repo import body_series

    end = end or local_date()
    points = body_series(owner, 30)
    current_start, previous_start = add_days(end, -6), add_days(end, -13)
    recent = [point["kg"] for point in points if point["kg"] is not None and current_start <= point["date"] <= end]
    previous = [point["kg"] for point in points if point["kg"] is not None and previous_start <= point["date"] < current_start]
    waist = [point for point in points if point["waist"] is not None and point["date"] <= end][-2:]
    average = round(sum(recent) / len(recent), 2) if len(recent) >= 3 else None
    weight_delta = round(average - round(sum(previous) / len(previous), 2), 2) if average is not None and len(previous) >= 3 else None
    return {
        "weight": {"average": average, "count": len(recent), "previousCount": len(previous), "delta": weight_delta},
        "waist": {"current": waist[-1] if waist else None, "previous": waist[0] if len(waist) > 1 else None,
                  "delta": round(waist[-1]["waist"] - waist[0]["waist"], 2) if len(waist) > 1 else None},
        "lifts": _lift_comparisons(owner, add_days(end, -29), end),
    }


_NEXT_STEPS = {
    "logging": "最值得做的是先把饮食记全：当天记完再比较日均摄入，不根据少记的一餐调整热量目标。",
    "measurement": "最值得做的是固定条件记录晨重和腰围：晨起同一时段称重，腰围用同一个位置和松紧度。",
    "training": "最值得做的是挑一个关键力量动作，用相同次数、相近动作标准记录工作组，看看表现是否保持。",
    "consistency": "最值得做的是先维持能恢复的训练强度，用腰围、晨重均值和同次数的力量记录一起复核，不被单日体重牵着走。",
}
_pending = set()
_lock = Lock()


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def _model_choice(owner, keys, signals):
    model = os.getenv("BODY_REVIEW_MODEL", "").strip()
    with _lock:
        if not model or owner in _pending:
            return None
        _pending.add(owner)
    try:
        request = Request("http://model-runner.docker.internal/engines/v1/chat/completions", data=json.dumps({
            "model": model, "max_tokens": 32, "temperature": 0,
            "messages": [
                {"role": "system", "content": "你是复盘教练。根据数据只返回一个允许的英文键。logging=改善饮食记录；measurement=补足体重腰围；training=建立可比的力量记录；consistency=维持节奏。"},
                {"role": "user", "content": "允许的键：" + ",".join(keys) + "。数据：" + json.dumps(signals)},
            ],
        }).encode(), headers={"Content-Type": "application/json"})
        with build_opener(_NoRedirect()).open(request, timeout=30) as response:
            output = json.load(response)["choices"][0]["message"]["content"]
        match = re.fullmatch(r'["`]?([a-z]+)["`。.]?', output.strip().lower()) if isinstance(output, str) else None
        return match[1] if match and match[1] in keys else None
    except (OSError, ValueError, TypeError, IndexError, KeyError):
        return None
    finally:
        with _lock:
            _pending.discard(owner)


def _delta(value, unit):
    if value == 0:
        return "持平"
    direction = "上升" if value > 0 else "下降"
    return f"{direction} {abs(value):g} {unit}"


def review_draft(owner, period):
    facts = assessment_facts(owner, period)
    start, end = facts["from"], facts["to"]
    complete = one("""SELECT COUNT(*) AS days,AVG(kcal) AS kcal,AVG(protein) AS protein FROM (
        SELECT SUM(kcal) AS kcal,SUM(protein) AS protein FROM meal_entry
        WHERE owner_id=? AND local_date>=? AND local_date<? AND deleted_at IS NULL GROUP BY local_date
        HAVING COUNT(DISTINCT CASE WHEN meal IN ('breakfast','lunch','dinner') THEN meal END)>=2
    ) AS daily""", owner, start, end)
    sessions = one("SELECT COUNT(*) AS n FROM workout WHERE owner_id=? AND local_date BETWEEN ? AND ?", owner, start, end)["n"]
    cardio = one("""SELECT COUNT(DISTINCT w.id) AS n FROM workout w JOIN workout_set s ON s.workout_id=w.id
        JOIN exercise e ON e.id=s.exercise_id WHERE w.owner_id=? AND w.local_date BETWEEN ? AND ?
        AND e.muscle='有氧' AND s.is_warmup=0""", owner, start, end)["n"]
    physique = physique_trend(owner, end)
    weight, waist = physique["weight"], physique["waist"]
    lifts = [lift for lift in _lift_comparisons(owner, add_days(start, -28), end, start) if lift["previous"]]
    excluded = facts["days"] - complete["days"]
    lines = [f"{start} 至 {end} · " + ("周复盘" if period == "week" else "月复盘")]
    if complete["days"]:
        lines.append(f'饮食：按 {complete["days"]} 个可比较日（已结束、至少两顿正餐），日均 '
                     f'{round0(complete["kcal"])} kcal，蛋白质 {round0(complete["protein"])} g。')
    else:
        lines.append("饮食：没有满足条件的已结束记录日，暂不判断日均摄入。")
    skipped = f"{excluded} 个未结束或记录偏少的日期未纳入摄入平均。" if excluded > 0 else ""
    balance = (f'热量差仅按 {facts["balanceDays"]} 天估算，平均 {facts["balance"]:g} kcal/天，不等于实际脂肪变化。'
               if facts["balanceDays"] else "没有可估算全天热量差的日期。")
    lines.extend([skipped + balance, f"训练：记录了 {sessions} 次训练，其中 {cardio} 次含已标记的有氧。"])
    weight_text = ("两个 7 日窗口的体重样本不足，暂不判断趋势。" if weight["delta"] is None
                   else f'近 7 日体重均值 {weight["average"]:g} kg，较前 7 日{_delta(weight["delta"], "kg")}。')
    waist_text = ("腰围暂无两次可比记录。" if waist["delta"] is None
                  else f'最近两次腰围{_delta(waist["delta"], "cm")}，请确认测量位置一致。')
    lines.append("体型：" + weight_text + waist_text)
    if lifts:
        comparison = "；".join(f'{lift["name"]}（{lift["current"]["reps"]} 次）：'
                               f'{lift["previous"]["weight"]:g} → {lift["current"]["weight"]:g} kg' for lift in lifts[:3])
        lines.append(f"同次数动作对照：{comparison}。")
    else:
        lines.append("力量：本期没有同动作、同次数且可对照的记录，暂不判断力量涨跌。")
    keys = []
    if complete["days"] < 3 or excluded > complete["days"]:
        keys.append("logging")
    if weight["delta"] is None or waist["delta"] is None:
        keys.append("measurement")
    if not lifts:
        keys.append("training")
    keys.append("consistency")
    choice = _model_choice(owner, keys, {
        "comparableFoodDays": complete["days"], "excludedDays": excluded, "workouts": sessions, "aerobicSessions": cardio,
        "hasWeightComparison": weight["delta"] is not None, "hasWaistComparison": waist["delta"] is not None,
        "hasComparableLifts": bool(lifts),
    })
    lines.append("下一步：" + _NEXT_STEPS[choice or keys[0]])
    return {"content": "\n\n".join(lines), "generator": "local-ai" if choice else "local-summary"}
