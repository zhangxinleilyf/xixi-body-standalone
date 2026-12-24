"""FastAPI endpoints used by the existing React dashboard."""
from functools import lru_cache
import json
import os
from pathlib import Path
import re
from unicodedata import normalize
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse, Response

from . import assessment, catalog, fitness, muscle_groups, records, repo
from .auth import require_user
from .exercise_images import apply_exercise_corrections, correction_version
from .db import connection
from .energy_targets import macro_kcal

router = APIRouter()
PANEL = "/api/plugins/xixi-body"
DATA = Path(__file__).resolve().parents[1] / "data"
FOOD_REFERENCE = json.loads((DATA / "food-reference.json").read_text(encoding="utf-8"))["foods"]


def file_index(subdir=""):
    result = {}
    roots = [DATA / "img"]
    if root := os.getenv("BODY_LIBRARY_IMAGE_DIR"):
        roots.append(Path(root))
    for root in roots:
        directory = root / subdir
        if directory.is_dir():
            for file in directory.iterdir():
                if file.is_file() and file.suffix.lower() == ".jpg":
                    result[normalize("NFC", file.name)] = file
    if not subdir:
        apply_exercise_corrections(result, DATA / "img")
    return result


IMAGES = file_index()
FOOD_IMAGES = file_index("food")
STEMS = {name[:-4]: path for name, path in FOOD_IMAGES.items()}


def image_url(path, food=False):
    if not path:
        return None
    url = ("/ui/img/food/" if food else "/ui/img/") + quote(path.name, safe="")
    version = correction_version(path) if not food else None
    return f"{url}?v={version}" if version else url


def exercise_image(name):
    file = IMAGES.get(normalize("NFC", name) + ".jpg")
    if not file and re.match(r"跑步机坡走\s*[（(]", name):
        file = IMAGES.get("跑步机坡走.jpg")
    return image_url(file)


@lru_cache(maxsize=2048)
def food_image(name):
    raw = normalize("NFC", name or "")
    clean = re.sub(r"[（(][^）)]*[）)]", "", raw)
    clean = re.sub(r"^(瑞幸|星巴克|麦当劳|肯德基|必胜客)", "", clean)
    clean = re.sub(r"超大杯|大杯|中杯|小杯|无糖|不加糖|加冰|去冰|[\s·,，、]", "", clean)
    clean = re.sub(r"[丁片丝块份杯碗个根张]$", "", clean)
    hit = STEMS.get(raw) or STEMS.get(clean)
    if not hit and re.search(r"蛋白粉|蛋白棒|蛋白饮|增肌粉", clean):
        return None
    if not hit and clean in ("卤蛋", "咸蛋", "蒸蛋", "炖蛋", "茶叶蛋", "水煮蛋"):
        hit = STEMS.get("鸡蛋")
    if not hit:
        for size in range(min(6, len(clean)), 1, -1):
            substrings = {clean[start:start + size] for start in range(len(clean) - size + 1)}
            matches = [stem for stem in STEMS if any(part in stem for part in substrings)]
            if matches:
                hit = STEMS[min(matches, key=len)]
                break
    return image_url(hit, True)


def food_key(name):
    return normalize("NFKC", name).strip().lower()


def image_index(owner, kind):
    with connection() as db:
        rows = db.execute("SELECT item_key,id,created_at FROM library_image WHERE owner_id=%s AND kind=%s",
                          (owner, kind)).fetchall()
    return {row["item_key"]: f"/ui/library-image/{row['id']}" + (f"?v={int(row['created_at'].timestamp()*1000)}" if kind=="exercise" else "") for row in rows}


def public_exercise_image_index():
    with connection() as db:
        rows = db.execute("SELECT public_exercise_id,updated_at FROM public_exercise_image").fetchall()
    return {row["public_exercise_id"]: f"/ui/public-exercise-image/{row['public_exercise_id']}?v={int(row['updated_at'].timestamp()*1000)}"
            for row in rows}


def public_exercise_static_index():
    with connection() as db:
        rows=db.execute("SELECT id,image_name,name FROM public_exercise").fetchall()
    return {row["id"]: exercise_image(row["image_name"] or row["name"]) for row in rows}


def food_rows(owner):
    rows = {
        food_key(food["name"]): {**food, "nutritionSource": (food["source"].removeprefix("custom:")
            if food.get("source", "").startswith("custom:") else
            "用户自定义参考值" if food.get("source") == "custom" else "系统原有参考值")}
        for food in repo.search_foods(owner, "", -1)
    }
    for name, values in FOOD_REFERENCE.items():
        rows.setdefault(food_key(name), {"name": name, **values})
    for name, file in STEMS.items():
        rows.setdefault(food_key(name), {"name": name})["image"] = image_url(file, True)
    for key, url in image_index(owner, "food").items():
        if key in rows:
            rows[key].setdefault("image", url)
    return rows


def exercise_rows(owner, term=""):
    images = image_index(owner, "exercise")
    public = public_exercise_image_index()
    fallback = public_exercise_static_index()
    return [{**muscle_groups.add_annotations(row), "image": public.get(row.get("public_exercise_id"))
             or images.get(row["name"]) or fallback.get(row.get("public_exercise_id")) or exercise_image(row["name"])}
            for row in repo.list_exercises(owner, term)]


def food_catalog(owner, term, page, filter_name):
    rows = food_rows(owner)
    query = food_key(term)
    matches = []
    for key, row in rows.items():
        if any(query in food_key(value) for value in (row["name"], row.get("alias")) if value):
            matches.append({
                **row, "catalogKey": key,
                "hasNutrition": all(isinstance(row.get(field), (int, float))
                                    for field in ("kcal", "protein", "carbs", "fat")),
            })
    counts = {
        "all": len(matches),
        "pending": sum(not row["hasNutrition"] for row in matches),
        "noImage": sum(not row.get("image") for row in matches),
    }
    results = [
        row for row in matches if filter_name == "all"
        or (not row["hasNutrition"] if filter_name == "pending" else not row.get("image"))
    ]
    results.sort(key=lambda row: row["name"].encode("gb18030"))
    total = len(results)
    pages = max(1, (total + 23) // 24)
    page = min(page, pages)
    return {"foods": results[(page - 1) * 24:page * 24], "page": page,
            "pages": pages, "total": total, "counts": counts}


def bounded_int(value, fallback, lo, hi):
    match = re.match(r"^\s*[+-]?\d+", value or "")
    parsed = int(match.group()) if match else fallback
    return min(hi, max(lo, parsed or fallback))


def reply(result, status=200):
    return JSONResponse(result, status_code=status, headers={"Cache-Control": "no-store"})


def change_result(result):
    return reply(result, 200 if result.get("ok") else 404)


def panel_date(request):
    value = request.query_params.get("date") or repo.local_date()
    if not records.valid_date(value):
        raise HTTPException(422, "无效日期")
    return value


def panel_reads(endpoint, owner, date, query):
    if endpoint == "day":
        day = repo.day_summary(owner, date)
        images = image_index(owner, "food")
        for meal in day["meals"].values():
            for item in meal["items"]:
                name = item["food_name"]
                item["image"] = images.get(food_key(name)) or food_image(name)
        return {"day": day, **repo.body_at(owner, date), "recent": repo.daily_series(owner, 7, date)}
    if endpoint == "workout":
        day = repo.workout_day(owner, date)
        images = image_index(owner, "exercise")
        public = public_exercise_image_index()
        fallback = public_exercise_static_index()
        for training in day["workouts"]:
            for exercise in training["exercises"]:
                exercise["image"] = public.get(exercise.get("public_exercise_id")) or images.get(exercise["name"]) \
                    or fallback.get(exercise.get("public_exercise_id")) or exercise_image(exercise["name"])
        return {"workout": day}
    if endpoint == "week":
        return {"week": repo.week_summary(owner, date)}
    if endpoint == "history":
        month = query.get("month") or repo.local_date()[:7]
        if not records.valid_date(month + "-01"):
            raise HTTPException(422, "无效月份")
        return {"month": month, "days": repo.history(owner, month)}
    if endpoint == "weight":
        return {"weight": repo.weight_series(owner, bounded_int(query.get("days"), 30, 1, 3650))}
    if endpoint == "exercises":
        return {"exercises": exercise_rows(owner, query.get("q", ""))}
    if endpoint == "foods":
        images = image_index(owner, "food")
        return {"foods": [{**row, "image": images.get(food_key(row["name"])) or food_image(row["name"])}
                          for row in repo.search_foods(owner, query.get("q", ""), 50)]}
    if endpoint == "exercise-reference":
        from .exercise_reference import detail
        name = query.get("name", "").strip()
        if not name or len(name) > 256:
            raise HTTPException(422, "请提供动作名称")
        return {"reference": detail(owner, name)}
    if endpoint == "exercise-history":
        from .exercise_history import exercise_history
        return exercise_history(owner, query)
    if endpoint == "muscle-distribution":
        begin, end = query.get("from"), query.get("to")
        if not records.valid_date(begin) or not records.valid_date(end):
            raise HTTPException(422, "请提供有效的起止日期")
        try:
            return {"distribution": muscle_groups.distribution(owner, begin, end)}
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
    if endpoint == "food-library":
        term, page, filter_name = query.get("q", "").strip(), query.get("page", "1"), query.get("filter", "all")
        if len(term) > 120 or not re.fullmatch(r"[1-9][0-9]{0,5}", page) or filter_name not in ("all", "pending", "noImage"):
            raise HTTPException(422, "请检查搜索词、筛选条件或页码")
        return food_catalog(owner, term, int(page), filter_name)
    if endpoint == "profile":
        weight = repo.latest_weight(owner)
        return {"profile": repo.get_profile(owner), "weight_kg": weight["weight_kg"] if weight else None,
                "target": repo.get_target(owner), "energy": repo.energy(owner)}
    if endpoint == "stats":
        weeks = bounded_int(query.get("weeks"), 8, 2, 52)
        today = repo.local_date()
        return {
            "kpi": repo.week_kpi(owner, date), "parts": repo.part_volume(owner, date, weeks),
            "progress": repo.exercise_progress(owner, weeks), "weight": repo.weight_series(owner, 30),
            "energy": repo.energy(owner), "profile": repo.get_profile(owner), "target": repo.get_target(owner),
            "days": repo.daily_series(owner, 14), "macros": repo.week_macros(owner),
            "body": repo.body_series(owner, 30), "physique": fitness.physique_trend(owner),
            "meals": repo.meal_split(owner, repo.week_range(today)["from"], today),
        }
    if endpoint == "assessment":
        period = "month" if query.get("range") == "month" else "week"
        facts = assessment.assessment_facts(owner, period)
        return {"facts": facts, "text": assessment.facts_text(facts), "saved": assessment.latest_assessment(owner),
                "history": assessment.assessment_history(owner)}
    if endpoint == "health":
        with connection() as conn:
            counts = {name: conn.execute(f"SELECT count(*) AS n FROM {table} WHERE owner_id=%s",
                                         (owner,)).fetchone()["n"]
                      for name, table in (("meals", "meal_entry"), ("workouts", "workout"),
                                          ("exercises", "exercise"), ("foods", "food"))}
            return {"db": True, "schema": 1, **counts}
    raise HTTPException(404, "未知接口")


@router.get(PANEL + "/ui/library-image/{image_id}")
def library_image(image_id: int, user=Depends(require_user)):
    with connection() as db:
        row = db.execute("SELECT jpeg FROM library_image WHERE owner_id=%s AND id=%s",
                         (user["owner_id"], image_id)).fetchone()
    if not row:
        raise HTTPException(404, "没有这张图")
    return Response(bytes(row["jpeg"]), media_type="image/jpeg", headers={"Cache-Control": "private, no-store"})


@router.get(PANEL + "/ui/public-exercise-image/{exercise_id}")
def public_exercise_image(exercise_id: int,user=Depends(require_user)):
    with connection() as db:
        row=db.execute("SELECT image_bytes,media_type FROM public_exercise_image WHERE public_exercise_id=%s",
                       (exercise_id,)).fetchone()
    if not row:
        raise HTTPException(404,"没有这张公共配图")
    return Response(bytes(row["image_bytes"]),media_type=row["media_type"],headers={"Cache-Control":"private, no-store"})


@router.get(PANEL + "/ui/img/{name:path}")
def panel_image(name: str, user=Depends(require_user)):
    parts = name.split("/")
    if len(parts) == 1:
        file = IMAGES.get(normalize("NFC", parts[0]))
    elif len(parts) == 2 and parts[0] == "food":
        file = FOOD_IMAGES.get(normalize("NFC", parts[1]))
    else:
        file = None
    if not file or not file.is_file():
        raise HTTPException(404, "没有这张图")
    return FileResponse(file, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=86400"})


@router.get(PANEL + "/{endpoint}")
def panel_get(request: Request, endpoint: str, user=Depends(require_user)):
    return reply({"ok": True, **panel_reads(endpoint, user["owner_id"], panel_date(request), request.query_params)})


def target_update(owner, body):
    fields = ("kcal", "protein", "carbs", "fat")
    protect, refill = body.get("protected"), body.get("workoutRefill")
    fraction, ratios, offsets = (body.get(key) for key in ("refillFraction", "ratios", "goalOffsets"))
    water_goal = body.get("waterGoalMl")
    if "waterGoalMl" in body and (type(water_goal) is not int or not 1 <= water_goal <= 30000):
        raise HTTPException(422, "每日饮水推荐量请填写 1 到 30000 之间的整数（ml）")
    manual = protect is True or any(key in body for key in fields)
    values = {key: body.get(key) for key in fields}
    invalid = ("protected" in body and type(protect) is not bool
        or "workoutRefill" in body and type(refill) is not bool
        or "refillFraction" in body and not records.number(fraction, 0, 1)
        or "goalOffsets" in body and (not isinstance(offsets, dict) or set(offsets) != {"cut", "maintain", "bulk"}
            or not all(records.number(offsets[key], -30 if key == "maintain" else 0, 30) for key in offsets))
        or "weeklyPlan" in body)
    if "ratios" in body:
        invalid = invalid or (protect is False or any(key in body for key in fields)
            or not isinstance(ratios, dict) or set(ratios) != set(fields[1:])
            or not all(records.number(ratios[key], 0, 30 if key == "carbs" else 10) for key in fields[1:])
            or not any(ratios.values()))
        if not invalid and not repo.latest_weight(owner):
            raise HTTPException(422, "请先记录体重，再用克／公斤设置目标")
    elif protect is not False and manual:
        invalid = invalid or any(not records.number(values[key], 0, 5000) for key in fields[1:])
        if not invalid:
            original_kcal = values["kcal"]
            values = {key: repo.round1(values[key]) for key in fields[1:]}
            kcal = repo.round1(macro_kcal(values))
            if "kcal" in body and (not records.number(original_kcal, 1, 30000) or abs(original_kcal - kcal) > .05):
                raise HTTPException(422, "热量与碳水、蛋白质和脂肪不一致。请只提交三项克数，热量由系统计算。")
            invalid = not records.number(kcal, 1, 30000)
            values["kcal"] = kcal
    if invalid or all(option is None for option in (protect, refill, fraction, ratios, offsets, water_goal)) and not manual:
        raise HTTPException(422, "请填写有效的热量、营养目标或回补比例")
    repo.update_target(owner, {"manual": values if manual else None, "protect": protect, "workoutRefill": refill,
                               "ratios": ratios, "refillFraction": fraction, "goalOffsets": offsets, "waterGoalMl": water_goal})
    return {"target": repo.get_target(owner)}


def profile_update(owner, body):
    for field, choices in (("sex", ("female", "male")), ("goal", ("cut", "maintain", "bulk")),
                           ("activity", ("sedentary", "light", "active"))):
        if body.get(field) is not None and body[field] not in choices:
            raise HTTPException(422, "请检查个人资料")
    if body.get("birth_year") is not None and type(body["birth_year"]) is not int:
        raise HTTPException(422, "请检查个人资料")
    birthday = body.get("birth_date")
    if birthday is not None and (not records.valid_date(birthday) or not "1900-01-01" <= birthday <= repo.local_date()):
        raise HTTPException(422, "请检查出生日期")
    ranges = (("birth_year", 1900, int(repo.local_date()[:4])),
              ("height_cm", 50, 280), ("target_weight", 20, 500), ("weight_kg", 20, 500))
    if not all(records.optional(body.get(key), lo, hi) for key, lo, hi in ranges):
        raise HTTPException(422, "请检查个人资料")
    patch = {key: body[key] for key in ("sex", "birth_year", "birth_date", "height_cm", "activity", "goal", "target_weight") if key in body}
    return {"profile": repo.set_profile(owner, patch, body.get("weight_kg")), "target": repo.get_target(owner)}


@router.api_route(PANEL + "/{endpoint:path}", methods=["POST", "PATCH", "PUT", "DELETE"])
def panel_write(request: Request, endpoint: str, body: dict | None = None, user=Depends(require_user)):
    body = body or {}
    owner, method, date = user["owner_id"], request.method, panel_date(request)
    if endpoint in ("food-library", "exercises") and method == "POST":
        library = "food" if endpoint == "food-library" else "exercise"
        result = catalog.add(owner, library, body)
        return reply(result, 201 if result["added"] and not result["replayed"] else 200)
    if endpoint == "exercise-muscles" and method == "PATCH":
        name = body.get("name")
        if not isinstance(name, str) or not name.strip() or len(name) > 256:
            raise HTTPException(422, "请填写动作名称")
        if not isinstance(body.get("primary_muscles"), list) or not isinstance(body.get("secondary_muscles"), list):
            raise HTTPException(422, "请提供主要和辅助肌群")
        try:
            updated = muscle_groups.update_annotations(owner, name, body["primary_muscles"], body["secondary_muscles"])
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        if not updated:
            raise HTTPException(404, "当前账号找不到此动作")
        return reply({"ok": True, "exercise": updated})
    match = re.fullmatch(r"(entries|sets)/(\d+)", endpoint)
    if match and method in ("PATCH", "DELETE"):
        kind, identifier = match.groups()
        patch = {**body, "id": int(identifier), "action": "delete" if method == "DELETE" else "update"}
        if kind == "entries":
            if not records.valid_meal(body):
                raise HTTPException(422, "请检查食物份量和单位")
            return change_result(repo.fix_meal(owner, patch))
        if not records.valid_set(body, True):
            raise HTTPException(422, "请检查重量、次数和 RPE")
        return change_result(repo.fix_workout_set(owner, patch))
    if endpoint == "sets" and method == "POST":
        if type(body.get("workoutId")) is not int or not records.text(body.get("name")) or not records.valid_set(body):
            raise HTTPException(422, "请检查训练组信息")
        return change_result(repo.add_set(owner, body))
    if endpoint == "target" and method == "PUT":
        return reply({"ok": True, **target_update(owner, body)})
    if endpoint == "profile" and method == "PATCH":
        return reply({"ok": True, **profile_update(owner, body)})
    if endpoint in ("assessment", "assessment/draft") and method == "POST":
        period = body.get("range")
        if period not in ("week", "month"):
            raise HTTPException(422, "请选择周或月")
        if endpoint == "assessment/draft":
            return reply({"ok": True, **fitness.review_draft(owner, period)})
        if not records.text(body.get("content"), 3000):
            raise HTTPException(422, "请输入 1 至 3000 字的复盘")
        facts = assessment.assessment_facts(owner, period)
        source = body.get("source")
        identifier = assessment.save_assessment(owner, {"kind": period, "from": facts["from"], "to": facts["to"],
                                                   "facts": facts, "content": body["content"].strip(),
                                                   "model": source if source in ("local-ai", "local-summary") else None})
        return reply({"ok": True, "id": identifier}, 201)
    if endpoint == "body" and method == "DELETE":
        return change_result(repo.delete_body(owner, date))
    match = re.fullmatch(r"workouts/(\d+)/exercises/(\d+)", endpoint)
    if match and method == "DELETE":
        workout_id, exercise_id = map(int, match.groups())
        if not all(0 < value <= 9223372036854775807 for value in (workout_id, exercise_id)):
            raise HTTPException(422, "无效的训练或动作编号")
        return change_result(repo.delete_workout_exercise(owner, workout_id, exercise_id))
    match = re.fullmatch(r"workouts/(\d+)", endpoint)
    if match and method == "DELETE":
        return change_result(repo.delete_workout(owner, int(match[1])))
    raise HTTPException(405, "不支持这个操作")


@router.get("/api/v1/meal-templates")
def template_get(user=Depends(require_user)):
    return reply({"ok": True, "templates": records.templates(user["owner_id"])})


@router.post("/api/v1/meal-templates")
def template_post(body: dict, user=Depends(require_user)):
    return reply({"ok": True, "template": records.create_template(user["owner_id"], body)}, 201)


@router.delete("/api/v1/meal-templates/{template_id}")
def template_delete(template_id: int, user=Depends(require_user)):
    records.delete_template(user["owner_id"], template_id)
    return reply({"ok": True})


@router.post("/api/v1/{kind}")
def record_post(request: Request, kind: str, body: dict, user=Depends(require_user)):
    status, result = records.record(user["owner_id"], kind, request.headers.get("idempotency-key"), body)
    return reply(result, status)
