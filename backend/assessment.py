"""Assessment summaries and saved review history."""
import json
from .review_period import review_period

from . import repo
from .store import day_diff, local_date, now, one, round1, rows, transactional, week_range


@transactional
def assessment_facts(owner, period="week", anchor=None):
    start,end = review_period(period,anchor)
    meals = repo.range_totals(owner, start, end)
    intake = round1(sum(item["kcal"] for item in meals) / len(meals)) if meals else 0
    energy = repo.energy(owner,end)
    groups = rows(
        """SELECT e.muscle, COUNT(*) AS sets FROM workout_set s
        JOIN workout w ON w.id=s.workout_id JOIN exercise e ON e.id=s.exercise_id
        WHERE w.owner_id=? AND w.local_date BETWEEN ? AND ? AND s.is_warmup=0 GROUP BY e.muscle""",
        owner, start, end,
    )
    points=rows('SELECT local_date AS date,weight_kg AS kg FROM body_metric WHERE owner_id=? AND local_date BETWEEN ? AND ? AND weight_kg IS NOT NULL ORDER BY local_date',owner,start,end)
    delta=None
    if len(points)>=2:
        a,b=points[-2:]
        delta={'diff':round1(b['kg']-a['kg']),'days':max(1,day_diff(a['date'],b['date']))}
    weight={'points':points,'delta':delta,'count':len(points)}
    burn = repo.burn_for_range(owner, start, end)
    balance = repo.average_balance(owner, meals)
    return {
        "range": period, "from": start, "to": end, "days": len(meals),
        "hasRecords": bool(meals or one("SELECT COUNT(*) AS n FROM workout WHERE owner_id=? AND local_date BETWEEN ? AND ?",owner,start,end)["n"]),
        "totals": {key: round1(sum(item[key] for item in meals)) for key in ("sodium_mg", "sugar_g")},
        "intake": intake, "burn": burn["kcal"], "source": energy["source"] if energy else "formula",
        "balance": balance["value"], "balanceDays": balance["days"], "energy": energy,
        "parts": {row["muscle"] or "其他": row["sets"] for row in groups},
        "progress": [],
        "weight": {"latest": weight["points"][-1] if weight["points"] else None,
                   "delta": weight["delta"], "count": weight["count"]},
    }


def facts_text(facts):
    lines = [f"区间 {facts['from']} 至 {facts['to']}，有饮食记录 {facts['days']} 天。"]
    if facts["intake"]:
        balance = f"，热量差 {facts['balance']:g} kcal" if facts["balance"] is not None else ""
        lines.append(f"日均摄入 {facts['intake']:g} kcal{balance}。")
    if energy := facts["energy"]:
        lines.append(f"BMR {energy['bmr']}，TDEE {energy['tdee']}（估算）。")
    if parts := "、".join(f"{name} {count} 组" for name, count in facts["parts"].items() if count > 0):
        lines.append(f"期间部位组数：{parts}。")
    if latest := facts["weight"]["latest"]:
        delta = facts["weight"]["delta"]
        change = f"，上次以来 {delta['diff']:g} kg / {delta['days']} 天" if delta else ""
        lines.append(f"最近体重 {latest['kg']:g} kg（{latest['date']}）{change}。")
    for item in facts["progress"]:
        lines.append(f"{item['name']} e1RM {item['e1rm']:g}（{item['delta']:+g}%）。")
    return "\n".join(lines)


def save_assessment(owner, data):
    return one(
        """INSERT INTO assessment (owner_id, kind, range_from, range_to, facts, content, model, created_at)
            VALUES (?,?,?,?,?,?,?,?) RETURNING id""",
        owner, data["kind"], data["from"], data["to"], json.dumps(data["facts"], ensure_ascii=False),
        data["content"], data.get("model"), now(),
    )["id"]


def assessment_history(owner, limit=12):
    return rows(
        """SELECT id, kind, range_from, range_to, content, model, created_at
            FROM assessment WHERE owner_id=? ORDER BY id DESC LIMIT ?""",
        owner, limit,
    )


def latest_assessment(owner):
    history = assessment_history(owner, 1)
    return history[0] if history else None
