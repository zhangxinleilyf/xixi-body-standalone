"""Meal logging, nutrition summaries and water records."""
from .store import add_days, exact_catalog_candidates, local_date, now, one, round0, round1, rows, transactional, week_range

MEALS = ("breakfast", "lunch", "dinner", "snack")
MACROS = ("carbs", "protein", "fat")
TOTALS = ("kcal", *MACROS, "sodium_mg", "sugar_g")


def search_foods(owner, q="", limit=20):
    like = f"%{str(q or '').strip()}%"
    return rows("""SELECT id,name,alias,base_unit,serving_grams,carbs,protein,fat,kcal,source FROM food
        WHERE owner_id=? AND archived=0 AND (name ILIKE ? OR alias ILIKE ?) ORDER BY name LIMIT ?""",
        owner, like, like, None if limit < 0 else limit)


def resolve_food(owner, item, *, historical=False):
    if item.get("foodId"):
        return one("SELECT * FROM food WHERE id=? AND owner_id=?" + ("" if historical else " AND archived=0"), item["foodId"], owner)
    name = str(item.get("name") or "").strip()
    if not name:
        return None
    exact = one("SELECT * FROM food WHERE owner_id=? AND name=? AND archived=0 LIMIT 1", owner, name)
    if exact:
        return exact
    candidates = exact_catalog_candidates(rows("SELECT * FROM food WHERE owner_id=? AND archived=0", owner), name)
    return candidates[0] if len(candidates) == 1 else None


def to_grams(item, food):
    amount = item.get("amount", item.get("grams")) or 0
    serving = (food or {}).get("serving_grams") if item.get("unit") == "serving" else None
    if (food or {}).get("base_unit") == "serving" and item.get("unit") == "serving" and serving is None:
        # The schema stores historical grams as NOT NULL. Zero means no gram
        # measurement was supplied for this serving-based entry, not 1 g/serving.
        return 0
    return round1(float(amount) * (serving or 1))


def validate_food_unit(food, unit):
    if (food or {}).get("base_unit") == "serving" and unit != "serving":
        if unit != "g" or not food.get("serving_grams"):
            from fastapi import HTTPException
            raise HTTPException(422, "此食物按份标注；没有每份克重时请选择份")


def macro_values(values):
    macros = {name: round1(values.get(name)) for name in MACROS}
    kcal = values.get("kcal")
    if kcal is None:
        kcal = sum((values.get(name) or 0) * factor for name, factor in zip(MACROS, (4, 4, 9)))
    return {**macros, "kcal": round1(kcal)}


def macros_for(food, grams, amount=None, unit="g"):
    validate_food_unit(food, unit)
    if food.get("base_unit") == "serving":
        factor = float(amount) if unit == "serving" else grams / food["serving_grams"]
    else:
        factor = grams / 100
    macros = {key: round1((food.get(key) or 0) * factor) for key in MACROS}
    if (food.get("kcal") or 0) > 0:
        macros["kcal"] = food["kcal"] * factor
    return macro_values(macros)


@transactional
def add_meal(owner, data):
    day = data.get("date") or local_date()
    stamp = now()
    ids, unknown = [], []
    for item in data["items"]:
        food = resolve_food(owner, item)
        validate_food_unit(food, item.get("unit", "g"))
        grams = item.get("grams")
        if grams is None:
            grams = to_grams(item, food)
        explicit = any(item.get(key) is not None for key in (*MACROS, "kcal"))
        macros = macros_for(food, grams, item.get("amount"), item.get("unit", "g")) if food and not explicit else macro_values(item)
        if not food and not explicit:
            unknown.append(item.get("name") or "")
        row = one("""INSERT INTO meal_entry(owner_id,local_date,eaten_at,meal,food_id,food_name,amount,unit,grams,
            carbs,protein,fat,kcal,sodium_mg,sugar_g,note,source,session_id,created_at,updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id""",
            owner, day, stamp, data["meal"], (food or {}).get("id"), item.get("name", (food or {}).get("name", "未命名")),
            float(item.get("amount", grams)), item.get("unit", "g"), grams, *(macros[key] for key in (*MACROS, "kcal")),
            round1(item.get("sodium_mg")), round1(item.get("sugar_g")), item.get("note", data.get("note", "")),
            data.get("source", "xixi"), data.get("sessionId"), stamp, stamp)
        ids.append(row["id"])
    return {"ids": ids, "unknown": unknown, "day": day_summary(owner, day)}


def update_meal_nutrients(owner, date, entry_id, sodium_mg=None, sugar_g=None):
    # Do not recalculate manually entered macros or grams from the food catalog.
    return one("""UPDATE meal_entry SET sodium_mg=COALESCE(?,sodium_mg),
        sugar_g=COALESCE(?,sugar_g),updated_at=?
        WHERE owner_id=? AND local_date=? AND id=? AND deleted_at IS NULL
        RETURNING id,sodium_mg,sugar_g""",
        round1(sodium_mg) if sodium_mg is not None else None,
        round1(sugar_g) if sugar_g is not None else None, now(), owner, date, entry_id)


@transactional
def fix_meal(owner, data):
    from .store import execute

    meal_id = data["id"]
    row = one("SELECT * FROM meal_entry WHERE id=? AND owner_id=? AND deleted_at IS NULL FOR UPDATE", meal_id, owner)
    if not row:
        return {"ok": False, "error": "没有这条记录"}
    if data.get("action") == "delete":
        execute("UPDATE meal_entry SET deleted_at=?,updated_at=? WHERE id=? AND owner_id=?", now(), now(), meal_id, owner)
    else:
        food = resolve_food(owner, {"foodId": row["food_id"]}, historical=True) if row["food_id"] else None
        amount, unit = (data.get(key) if data.get(key) is not None else row[key] for key in ("amount", "unit"))
        # Existing snapshot quantities remain editable even if the food definition
        # later changes basis; a new unit conversion needs reliable mass data.
        if unit != row["unit"]:
            validate_food_unit(food, unit)
            if not row["grams"] and row["unit"] == "serving" and unit != "serving":
                from fastapi import HTTPException
                raise HTTPException(422, "原份量克重未知，不能换算为克或毫升")
        # Preserve historical gram overrides when only metadata is edited.
        grams = data.get("grams")
        if grams is None:
            if (amount, unit) == (row["amount"], row["unit"]):
                grams = row["grams"]
            elif unit == row["unit"] and row["amount"] > 0:
                grams = round1(row["grams"] * amount / row["amount"])
            else:
                grams = to_grams({"amount": amount, "unit": unit}, food)
        if any(data.get(key) is not None for key in (*MACROS, "kcal")):
            macros = macro_values({**{key: data[key] if data.get(key) is not None else row[key] for key in MACROS},
                                   "kcal": data.get("kcal")})
        elif unit == row["unit"] == "serving" and row["amount"] > 0 and amount != row["amount"]:
            # A portion snapshot with unknown mass still scales by recorded portions.
            macros = {key: round1(row[key] * amount / row["amount"]) for key in (*MACROS, "kcal")}
        elif grams == row["grams"]:
            macros = row
        elif row["grams"] > 0:
            # Quantity-only edits scale recorded nutrition, not a different catalog estimate.
            macros = {key: round1(row[key] * grams / row["grams"]) for key in (*MACROS, "kcal")}
        else:
            macros = macros_for(food, grams, amount, unit) if food else row
        execute("""UPDATE meal_entry SET amount=?,unit=?,grams=?,carbs=?,protein=?,fat=?,kcal=?,
            sodium_mg=COALESCE(?,sodium_mg),sugar_g=COALESCE(?,sugar_g),food_name=COALESCE(?,food_name),
            meal=COALESCE(?,meal),note=COALESCE(?,note),updated_at=? WHERE id=? AND owner_id=?""",
            amount, unit, grams, *(macros[key] for key in (*MACROS, "kcal")),
            *(data.get(key) for key in ("sodium_mg", "sugar_g", "name", "meal", "note")), now(), meal_id, owner)
    return {"ok": True, "day": day_summary(owner, row["local_date"])}


@transactional
def day_summary(owner, date):
    from .repo import energy, expenditure, get_target, training_burn
    from .energy_targets import workout_refill

    entries = rows("""SELECT id,food_id,meal,food_name,amount,unit,grams,carbs,protein,fat,kcal,sodium_mg,sugar_g,
        source,created_at,note FROM meal_entry WHERE owner_id=? AND local_date=? AND deleted_at IS NULL ORDER BY id""", owner, date)
    meals = {meal: {"items": [], **dict.fromkeys(TOTALS, 0)} for meal in MEALS}
    totals = dict.fromkeys(TOTALS, 0)
    for entry in entries:
        bucket = meals.get(entry["meal"], meals["snack"])
        displayed = {**entry, "grams": None} if entry["unit"] == "serving" and entry["grams"] == 0 else entry
        bucket["items"].append(displayed)
        for key in TOTALS:
            values = entry[key] or 0
            bucket[key] = round1(bucket[key] + values)
            totals[key] = round1(totals[key] + values)
    baseline, burn = energy(owner, date), training_burn(owner, date)
    base_target = get_target(owner, date, estimate=baseline)
    added, refill_status = workout_refill(base_target, burn, base_target["refillFraction"])
    target = {**base_target, "added": round1(added), "refillStatus": refill_status}
    if base_target["kcal"] is not None:
        target.update(kcal=round1(base_target["kcal"] + added), carbs=round1(base_target["carbs"] + added / 4),
                      protein=round1(base_target["protein"]), fat=round1(base_target["fat"]))
    main_meals = sum(bool(meals[key]["items"]) for key in MEALS[:3])
    estimate = expenditure(owner, date, totals["kcal"], main_meals, baseline, burn)
    return {"date": date, "meals": meals, "totals": totals, "target": target, "baseTarget": base_target,
            "count": len(entries), "burn": burn, "water": get_water(owner, date), "source": (baseline or {}).get("source", "formula"),
            "remaining": round1(target["kcal"] - totals["kcal"]) if target["kcal"] is not None else None, "expenditure": estimate,
            "balance": estimate if estimate["diff"] is not None else None, "energy": baseline}


def range_totals(owner, start, end):
    return rows("""SELECT local_date,SUM(kcal) AS kcal,SUM(carbs) AS carbs,SUM(protein) AS protein,SUM(fat) AS fat,
        SUM(sodium_mg) AS sodium_mg,SUM(sugar_g) AS sugar_g,
        COUNT(*) AS n,COUNT(DISTINCT CASE WHEN meal IN ('breakfast','lunch','dinner') THEN meal END) AS "mainMeals"
        FROM meal_entry WHERE owner_id=? AND local_date BETWEEN ? AND ? AND deleted_at IS NULL
        GROUP BY local_date ORDER BY local_date""", owner, start, end)


def week_macros(owner):
    end = local_date()
    by_day = range_totals(owner, week_range(end)["from"], end)
    return {**{key: round1(sum(row[key] or 0 for row in by_day)) for key in MACROS}, "days": len(by_day)}


@transactional
def week_summary(owner, end_date=None):
    from .repo import average_balance, burn_for_range

    end_date = end_date or local_date()
    dates = week_range(end_date)
    start, end = dates["from"], dates["to"]
    cutoff = min(end_date, end)
    current = range_totals(owner, start, cutoff)
    previous = range_totals(owner, add_days(start, -7), add_days(cutoff, -7))
    def average(entries, key):
        return round1(round1(sum(row[key] or 0 for row in entries)) / max(1, len(entries)))
    current_balance, previous_balance = average_balance(owner, current), average_balance(owner, previous)
    return {"from": start, "to": end, "days": len(current), "intake": average(current, "kcal"),
            "prevIntake": average(previous, "kcal"), **{key: average(current, key) for key in MACROS},
            **{f"prev{key.title()}": average(previous, key) for key in MACROS},
            "burn": burn_for_range(owner, start, cutoff)["kcal"], "source": "formula",
            "balance": current_balance["value"], "balanceDays": current_balance["days"],
            "prevBalance": previous_balance["value"]}


@transactional
def history(owner, month):
    start, end = f"{month}-01", f"{month}-31"
    days = {}
    def entry(day):
        return days.setdefault(day, {"date": day, "kcal": 0, "meals": 0, "volume": 0, "title": "", "sets": 0, "weight": None})
    for row in range_totals(owner, start, end):
        entry(row["local_date"]).update(kcal=round0(row["kcal"]), meals=row["n"])
    for row in rows("""SELECT w.local_date,(ARRAY_AGG(w.title ORDER BY w.id))[1] AS title,COUNT(s.id) AS sets,
        COALESCE(SUM((s.weight_kg+COALESCE(s.bodyweight_kg,0))*s.reps),0) AS vol
        FROM workout w LEFT JOIN workout_set s ON s.workout_id=w.id AND s.is_warmup=0
        WHERE w.owner_id=? AND w.local_date BETWEEN ? AND ? GROUP BY w.local_date""", owner, start, end):
        entry(row["local_date"]).update(title=row["title"], sets=row["sets"], volume=round1(row["vol"] / 1000))
    for row in rows("""SELECT local_date,weight_kg,body_fat,waist_cm,chest_cm,arm_cm,hip_cm,thigh_cm FROM body_metric
        WHERE owner_id=? AND local_date BETWEEN ? AND ?""", owner, start, end):
        entry(row["local_date"]).update(weight=row["weight_kg"], fat=row["body_fat"], waist=row["waist_cm"],
                                       chest=row["chest_cm"], arm=row["arm_cm"], hip=row["hip_cm"], thigh=row["thigh_cm"])
    for row in rows("""SELECT local_date,ml FROM water_log
        WHERE owner_id=? AND local_date BETWEEN ? AND ? AND ml>0""", owner, start, end):
        entry(row["local_date"])["water"] = row["ml"]
    return [days[day] for day in sorted(days, reverse=True)]


def add_water(owner, data):
    day = data.get("date") or local_date()
    amount = float(data.get("ml") or 0)
    stamp = now()
    row = one("""INSERT INTO water_log(owner_id,local_date,ml,updated_at) VALUES (?,?,?,?)
        ON CONFLICT(owner_id,local_date) DO UPDATE SET
        ml=CASE WHEN ? THEN excluded.ml ELSE GREATEST(0,FLOOR(water_log.ml+?+0.5)) END,
        updated_at=excluded.updated_at RETURNING ml""",
        owner, day, round0(max(0, amount)), stamp, data.get("mode") == "set", amount)
    return {"day": day, "water": row["ml"]}


def get_water(owner, date=None):
    row = one("SELECT ml FROM water_log WHERE owner_id=? AND local_date=?", owner, date or local_date())
    return row["ml"] if row else 0


@transactional
def daily_series(owner, days=14, end=None):
    from .repo import expenditure

    end = end or local_date()
    result = []
    for offset in range(days - 1, -1, -1):
        day = add_days(end, -offset)
        data = range_totals(owner, day, day)
        row = data[0] if data else {}
        result.append({"date": day, "logged": bool(row),
                       **expenditure(owner, day, row.get("kcal") or 0, row.get("mainMeals") or 0)})
    return result


def meal_split(owner, start, end):
    sums = rows("""SELECT meal,SUM(kcal) AS kcal FROM meal_entry
        WHERE owner_id=? AND local_date BETWEEN ? AND ? AND deleted_at IS NULL GROUP BY meal""", owner, start, end)
    return {**dict.fromkeys(MEALS, 0), **{row["meal"]: round0(row["kcal"]) for row in sums},
            "total": round0(sum(row["kcal"] for row in sums))}
