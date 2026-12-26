"""Stateless JSON MCP endpoint for the private body-log tools."""
import base64
import json
import os
import re
from datetime import date
from hmac import compare_digest
from pathlib import Path
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse, Response
from fastapi.encoders import jsonable_encoder
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError
from starlette.concurrency import run_in_threadpool

from .catalog import FoodInput, ExerciseInput
from .agent_connections import authenticate_agent
from .oauth import challenge
from .mcp_config import configured_resource

router = APIRouter()
TOKEN_FORMAT = re.compile(r"[A-Za-z0-9_-]{43,128}")
PROTOCOL_VERSIONS = ("2025-11-25", "2025-06-18", "2025-03-26")
NAME = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
NOTE = Annotated[str, Field(max_length=1000)]
NUTRIENT = Annotated[float, Field(ge=0, le=30000)]


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class DateInput(Input):
    date: date


class RecordInput(DateInput):
    requestId: Annotated[str, Field(pattern=r"^[-:A-Za-z0-9_.]{1,120}$")]


SODIUM = Annotated[NUTRIENT, Field(description="这份食物实际摄入的钠总量（mg），不是食盐重量。未知时省略。")]
SUGAR = Annotated[NUTRIENT, Field(description="这份食物实际摄入的糖总量（g），不是总碳水。未知时省略。")]


class MealNutrients(DateInput):
    entryId: Annotated[int, Field(gt=0, le=9223372036854775807, description="get_day 返回的 meals[餐次].items[].id")]
    sodium_mg: SODIUM | None = None
    sugar_g: SUGAR | None = None


class MealItem(Input):
    name: NAME
    amount: Annotated[float, Field(ge=0.01, le=15000)]
    unit: Literal["g", "ml", "serving"]
    kcal: NUTRIENT | None = None
    protein: NUTRIENT | None = None
    carbs: NUTRIENT | None = None
    fat: NUTRIENT | None = None
    sodium_mg: SODIUM | None = None
    sugar_g: SUGAR | None = None
    note: NOTE | None = None


class Meal(RecordInput):
    meal: Literal["breakfast", "lunch", "dinner", "snack"]
    items: Annotated[list[MealItem], Field(min_length=1, max_length=30)]


class TrainingSet(Input):
    weight: Annotated[float, Field(ge=0, le=2000)]
    reps: Annotated[int, Field(ge=0, le=5000)]
    rpe: Annotated[float, Field(ge=0, le=10)] | None = None
    warmup: bool | None = None
    note: NOTE | None = None


class CardioMetrics(Input):
    speed_kmh: Annotated[float,Field(ge=0.1,le=120)] | None = None
    incline_percent: Annotated[float,Field(ge=0,le=30)] | None = None
    distance_km: Annotated[float,Field(ge=0.001,le=1000)] | None = None
    pace_sec_per_km: Annotated[int,Field(ge=60,le=7200)] | None = None
    power_watts: Annotated[int,Field(ge=1,le=2000)] | None = None
    cadence_rpm: Annotated[int,Field(ge=1,le=300)] | None = None
    resistance_level: Annotated[float,Field(ge=0,le=100)] | None = None
    stroke_rate_spm: Annotated[int,Field(ge=1,le=120)] | None = None
    pace_sec_per_500m: Annotated[int,Field(ge=30,le=3600)] | None = None
    floors: Annotated[int,Field(ge=0,le=10000)] | None = None
    steps: Annotated[int,Field(ge=0,le=200000)] | None = None
    steps_per_min: Annotated[int,Field(ge=1,le=300)] | None = None
    pool_length_m: Annotated[float,Field(ge=5,le=100)] | None = None
    laps: Annotated[int,Field(ge=1,le=10000)] | None = None
    pace_sec_per_100m: Annotated[int,Field(ge=10,le=3600)] | None = None
    repetitions: Annotated[int,Field(ge=0,le=200000)] | None = None
    reps_per_min: Annotated[int,Field(ge=1,le=500)] | None = None
    active_minutes: Annotated[float,Field(ge=0,le=600)] | None = None
    rest_minutes: Annotated[float,Field(ge=0,le=600)] | None = None
    load_kg: Annotated[float,Field(ge=0,le=1000)] | None = None
    elevation_gain_m: Annotated[int,Field(ge=0,le=20000)] | None = None
    avg_heart_rate_bpm: Annotated[int,Field(ge=30,le=250)] | None = None
    rpe: Annotated[float,Field(ge=0,le=10)] | None = None
    effort_level: Literal["moderate","vigorous"] | None = None


class Exercise(Input):
    name: NAME
    cardioMetrics: Annotated[CardioMetrics, Field(description="有氧分段参数，仅传当前完整动作名称支持的实际测量字段；未知省略")] | None = None
    inclinePercent: Annotated[float, Field(ge=0, le=30, description="跑步机坡度百分比（旧客户端兼容字段；新用 cardioMetrics），未知省略")] | None = None
    speedKmh: Annotated[float, Field(ge=0.1, le=30, description="跑步机速度 km/h（旧客户端兼容字段；新用 cardioMetrics）")] | None = None
    muscle: Annotated[str, Field(max_length=40)] | None = None
    equipment: Annotated[str, Field(max_length=40)] | None = None
    durationMinutes: Annotated[float, Field(ge=1, le=600,
        description="本次新增动作的正式组总时长（分钟）；未知可填 null，避免误分配整场时长")] | None = None
    sets: Annotated[list[TrainingSet], Field(min_length=1, max_length=100)]


class Workout(RecordInput):
    title: NAME
    note: NOTE | None = None
    startedAt: Annotated[int, Field(ge=0, le=8640000000000000)] | None = None
    endedAt: Annotated[int, Field(ge=0, le=8640000000000000)] | None = None
    durationMinutes: Annotated[float, Field(ge=1, le=600,
        description="已知的整场训练时长（分钟）；可优先在具体动作上提供实际时长")] | None = None
    exercises: Annotated[list[Exercise], Field(min_length=1, max_length=30)]


class WorkoutExerciseReplacement(Input):
    sourceName: Annotated[NAME, Field(description="当前账号中的完整原动作名，精确匹配，不匹配别名或模糊变式")]
    targetName: Annotated[NAME, Field(description="目标完整动作名")]
    scope: Literal["all", "date_range"]
    startDate: date | None = None
    endDate: date | None = None
    createTargetIfMissing: bool = False
    allowMetadataMismatch: Annotated[bool, Field(description="仅在用户确认是同义动作并接受器械/MET差异后设为 true；保留原训练组 MET、器械及原始数据，不允许跨部位或自重/负重转换")] = False


class WorkoutExerciseReplacementApply(WorkoutExerciseReplacement):
    planToken: Annotated[str, Field(pattern=r"^[0-9a-f]{64}$",
        description="先调用 preview_workout_exercise_replacement 获取；该预览范围须经用户确认")]


class ExerciseSearch(Input):
    query: NAME
    limit: Annotated[int, Field(ge=1, le=20)] = 8


class MCPFoodCreate(FoodInput):
    confirmed: Literal[True] | None = None
    createPlanToken: Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")] | None = None


class MCPExerciseCreate(ExerciseInput):
    confirmed: Literal[True] | None = None
    createPlanToken: Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")] | None = None


class PersonalCatalogPreview(Input):
    library: Literal["food", "exercise"]
    name: NAME


class PersonalCatalogDelete(Input):
    name: NAME
    planToken: Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]
    confirmed: Literal[True]


class BodyMetrics(RecordInput):
    weight: Annotated[float, Field(ge=20, le=500)] | None = None
    body_fat: Annotated[float, Field(ge=0, le=90)] | None = None
    waist: Annotated[float, Field(ge=20, le=350)] | None = None
    chest: Annotated[float, Field(ge=20, le=350)] | None = None
    arm: Annotated[float, Field(ge=5, le=150)] | None = None
    hip: Annotated[float, Field(ge=20, le=350)] | None = None
    thigh: Annotated[float, Field(ge=10, le=200)] | None = None
    note: NOTE | None = None


class ProfileUpdate(Input):
    height_cm: Annotated[float, Field(ge=50, le=280)] | None = None
    sex: Literal["male", "female"] | None = None
    birth_date: Annotated[str, Field(pattern=r"^\d{4}-\d{2}-\d{2}$")] | None = None
    target_weight: Annotated[float, Field(ge=20, le=500)] | None = None
    goal: Literal["cut", "maintain", "bulk"] | None = None
    activity: Literal["sedentary", "light", "active"] | None = None


class Water(RecordInput):
    ml: Annotated[int, Field(ge=1, le=30000)]


class Period(Input):
    range: Literal["week", "month"]


class Trend(Input):
    days: Annotated[int, Field(ge=1, le=90)] = 30


class MissingImages(Input):
    library: Literal["food", "exercise"]
    query: Annotated[str, Field(max_length=120)] = ""
    offset: Annotated[int, Field(ge=0, le=1000000)] = 0
    limit: Annotated[int, Field(ge=1, le=50)] = 20


class LibraryImage(Input):
    library: Literal["food", "exercise"]
    name: Annotated[str, Field(min_length=1, max_length=256)]
    imageBase64: Annotated[str, Field(min_length=4, max_length=1398104)]


class PublicLibraryImage(Input):
    library: Literal["food", "exercise"]
    id: Annotated[int, Field(gt=0)] | Annotated[str, Field(min_length=1, max_length=256)]
    name: Annotated[str, Field(min_length=1, max_length=256)]
    image: Annotated[str, Field(min_length=4, max_length=7000000)]
    confirmed: Literal[True]


class FeedbackQuery(Input):
    limit: Annotated[int,Field(ge=1,le=50)] = 20
    offset: Annotated[int,Field(ge=0,le=10000)] = 0


class FeedbackSubmit(Input):
    text: Annotated[str,Field(min_length=1,max_length=3000)]
    requestId: Annotated[str,Field(pattern=r"^[A-Za-z0-9_-]{1,80}$")]
    attachmentIds: Annotated[list[str],Field(max_length=4)] = []
    screenshots: Annotated[list[Annotated[str,Field(min_length=4,max_length=300000)]],Field(max_length=4)] = []
    useMessageImage: bool = False


class FeedbackStatus(Input):
    issueId: Annotated[str,Field(pattern=r"^[a-f0-9]{32}$")]
    status: Literal["pending","processing","resolved"]
    fixTag: Annotated[str,Field(min_length=1,max_length=80)] | None = None
    note: Annotated[str,Field(max_length=2000)] | None = None
    confirmed: Literal[True]


PUBLIC_IMAGE_TOOLS = {"list_missing_public_images", "add_public_library_image"}
FEEDBACK_ADMIN_TOOLS = {"list_all_feedback", "update_feedback_issue_status"}


def feedback_admin_allowed(owner):
    if not owner:
        return False
    from .db import connection
    with connection() as conn:
        row=conn.execute("SELECT role,active FROM standalone_user WHERE owner_id=%s",(owner,)).fetchone()
        return bool(row and row["role"]=="admin" and row["active"])


TOOLS = {
    "submit_feedback": (FeedbackSubmit,"feedback","用户明确要求提交问题反馈时使用，保留用户原文和明确授权的截图；平台免费异步分析。截图可传已上传 attachmentIds 或压缩后的原始 base64，最多4张。重试复用 requestId。当前 AI 聊天若用户明确要求包含本条照片可用 useMessageImage=true。"),
    "list_my_feedback": (FeedbackQuery,None,"查询当前账号的反馈原文、AI 拆分及解决状态；不访问其他用户。"),
    "list_all_feedback": (FeedbackQuery,None,"仅管理员，查询反馈及关联问题编号、原文和处理状态。"),
    "update_feedback_issue_status": (FeedbackStatus,"feedback_status","仅管理员且用户已确认后更新问题处理状态、关联修复版本及说明。开发完成但未上线仍为 processing；只有部署已核验包含修复版本才能 resolved。"),
    "list_missing_public_images": (MissingImages, None, "仅管理员且已获读写授权。查询公共动作或食物缺图清单，返回公共标准 ID、名称，不返回个人信息。"),
    "add_public_library_image": (PublicLibraryImage, "public_image", "仅管理员且已获读写授权。先取得用户明确同意将新生成或授权使用的非个人图片向全体用户公开，再提交 confirmed=true。精确使用 list_missing_public_images 返回的公共 ID 和名称；只补缺，不覆盖，不发布个人照片。图片为 Data URL，建议原图压缩至 170 KB 以内以兼容反代请求体限制，服务端最大 5 MiB，JPEG/PNG/GIF/WebP；动作支持动图，食物仅静态图。"),
    "search_foods": (ExerciseSearch, None, "新增食物或补图前查询公共和本人食物库；精确名称/别名与近似候选分开并注明来源、每100g/100ml或每份营养及单位，未知则明确标示。品牌/做法近似不等于同款，先让用户选择；明确要求自建后才使用 createPlanToken 与 confirmed=true。"),
    "search_exercises": (ExerciseSearch, None, "记录训练、新增动作、补图前优先查询公共及本人动作库：精确完整名称或别名，返回近似候选及原因。近似项不可自动代替；须由用户选择。无精确项且用户确认无合适候选并授权新建后，使用返回的 createPlanToken 和 confirmed=true 创建个人动作。"),
    "preview_personal_catalog_delete": (PersonalCatalogPreview, None, "只读预览本人创建的非公共动作或食物按精确名称软归档的影响；保留所有历史训练和饮食记录。返回短期 planToken，先展示给用户并取得明确确认后才可应用。"),
    "delete_personal_exercise": (PersonalCatalogDelete, "catalog_delete", "仅软归档本人创建的私有动作，禁止归档公共、引用导入、他人动作。调用前必须预览并取得用户明确确认，提交相同名称及 planToken，confirmed=true。绝不删除训练历史。"),
    "delete_personal_food": (PersonalCatalogDelete, "catalog_delete", "仅软归档本人创建的私有食物，禁止归档公共及他人食物。调用前必须预览并取得用户明确确认，提交相同名称及 planToken，confirmed=true。绝不删除饮食历史。"),
    "add_food": (MCPFoodCreate, "food_library", "仅在 search_foods 无精确项且用户看过候选、明确同意自建时新增本人食物（不是饮食记录）；confirmed=true、createPlanToken 必填。base_unit 为 g 时填写每100g，ml 为每100ml，serving 为每份营养；热量 kcal 和碳水、蛋白、脂肪准确提供，不能把未知填0。整餐仅知每份营养时使用 serving，每份克重未知可留空，不得编造。可选别名和来源。重复名称或别名不覆盖，重试复用 requestId。"),
    "add_exercise": (MCPExerciseCreate, "exercise_library", "仅在 search_exercises 无精确候选且用户已看过近似候选、明确同意新建本人动作时调用：confirmed=true、createPlanToken。重复项不覆盖，不能为了配图创建动作；重试复用 requestId。"),
    "list_missing_images": (MissingImages, None, "查询当前账号食物库 food 或动作库 exercise 的缺图清单。补图后从 offset=0 重新查。"),
    "add_library_image": (LibraryImage, "image", "仅为已有缺图清单中的完整名称补一张图，不覆盖已有图，也不得为画图新建动作。传入已生成或获准使用的单帧 JPEG、PNG 或 WebP 原始 Base64，无前缀，最大 1 MiB，单边 128–4096 像素且不超过 1200 万像素。"),
    "log_meal": (Meal, "meals", "追加用户确认吃过的食物。逐项填写实际份量的钠 sodium_mg（mg）和糖 sugar_g（g），按份量换算标签值，未知时省略。重试复用 requestId。"),
    "update_meal_nutrients": (MealNutrients, "nutrients", "先用 get_day 核对日期和食物记录 ID。按用户确认的总量补录或更正钠（mg）或糖（g），只替换传入项，不新增食物。"),
    "preview_workout_exercise_replacement": (WorkoutExerciseReplacement, None, "只读预览本人历史训练动作替换。必须使用完整动作名称，明确 scope=all 全历史或 date_range 并填起止日期。返回影响组数、训练数、目标动作信息、metadataMismatch、planToken 与阻塞原因；默认阻止器械/MET差异，若用户确认是同义动作，可显式设置 allowMetadataMismatch=true 重新预览；若目标不存在且用户明确需要新建同参数动作，可设置 createTargetIfMissing=true。先向用户说明范围，不修改数据。"),
    "replace_workout_exercise": (WorkoutExerciseReplacementApply, "workout_edit", "替换本人历史训练组的动作名称，不删除或重建训练组，保留原 ID、日期、重量、次数、RPE、备注和时长。必须先调用 preview_workout_exercise_replacement，并在用户已明确授权该范围后提交同样的参数及 planToken。精确匹配，不改公共动作定义或其他账号；允许差异时保留原组有效 MET 与器械，不允许跨部位或自重/负重转换；参数或历史已变化时重新预览，不盲目重试。"),
    "log_workout": (Workout, "workouts", "追加已完成的训练，只使用 search_exercises 中精确完整名称或唯一精确别名；缺项或歧义先向用户确认，禁止自动新建。重量千克，时长 durationMinutes 分钟；有氧动作使用 cardioMetrics 中适用的实际参数（速度km/h、坡度%、距离km、配速秒/公里或秒/500米或秒/100米、功率W、时长分钟），每段一组 weight=0/reps=1；未知省略，不猜测。"),
    "get_body_profile": (Input, None, "查询本人的身高、性别、出生日期、活动量、训练目标和目标体重。"),
    "update_body_profile": (ProfileUpdate, "profile", "只更新用户明确指定的档案字段。身高 cm，目标体重 kg，出生日期 YYYY-MM-DD，cut 减脂、maintain 维持、bulk 增肌。实测体重用 log_body_metrics。"),
    "log_body_metrics": (BodyMetrics, "body", "按日期录入实测体重 kg、体脂率 %、腰围 waist、胸围 chest、臂围 arm、臀围 hip、大腿围 thigh（围度均为 cm）。同日仅更新提供的指标。"),
    "log_water": (Water, "water", "追加当日已饮用的水量，单位 ml。"),
    "get_day": (DateInput, None, "查询指定日期的身体指标、饮食、营养、训练和饮水。逐项、各餐及 totals 含钠 sodium_mg（mg）和糖 sugar_g（g）。未填也存为 0，合计仅代表已记录量。"),
    "get_period_summary": (Period, None, "获取本周或本月至今的复盘依据，totals 含已记录的钠 sodium_mg（mg）和糖 sugar_g（g）合计。"),
    "get_body_trend": (Trend, None, "查询近期实测体重、腰围和现有体脂记录。"),
}


def server_info(origin, resource=None):
    icons = []
    for filename, mime, size in (("mark.png", "image/png", "256x256"), ("mark.svg", "image/svg+xml", "any")):
        if origin:
            src = ((resource.removesuffix("/mcp/agent") if resource else f"https://{origin.netloc}") + "/" + filename)
        else:
            # A remote client cannot fetch icons from the server's loopback address.
            data = (Path(__file__).resolve().parents[1] / "web" / filename).read_bytes()
            src = f"data:{mime};base64,{base64.b64encode(data).decode('ascii')}"
        icons.append({"src": src, "mimeType": mime, "sizes": [size]})
    return {"name": "loop-body", "title": "Loop Body", "version": "1.0.0", "icons": icons}


def tool_list(scopes, owner=None):
    from .public_mcp_images import allowed
    public_access = {"read", "write"}.issubset(scopes) and allowed(owner)
    feedback_access=feedback_admin_allowed(owner)
    return [
        {
            "name": name, "description": description, "inputSchema": model.model_json_schema(),
            "annotations": {
                "readOnlyHint": kind is None, "destructiveHint": kind in ("profile", "nutrients", "workout_edit", "catalog_delete"),
                "openWorldHint": False, **({"idempotentHint": True} if kind else {}),
            },
        }
        for name, (model, kind, description) in TOOLS.items()
        if ("write" if kind else "read") in scopes
        and (name not in PUBLIC_IMAGE_TOOLS or public_access)
        and (name not in FEEDBACK_ADMIN_TOOLS or feedback_access)
    ]


def reply_result(result):
    result = jsonable_encoder(result)
    return {
        "content": [{"type": "text", "text": json.dumps(result, ensure_ascii=False)}],
        "structuredContent": result,
    }


def reply_error(message):
    return {"isError": True, "content": [{"type": "text", "text": message}]}


def tool_service(owner, name, kind, data):
    from . import repo

    if name in ("submit_feedback","list_my_feedback","list_all_feedback","update_feedback_issue_status"):
        from . import feedback
        from .db import connection
        if name=="list_my_feedback":
            return feedback.list_feedback(owner,**data)
        if name=="list_all_feedback":
            return feedback.list_feedback(owner,admin=True,**data)
        if name=="update_feedback_issue_status":
            return feedback.admin_status(owner,data["issueId"],data["status"],data.get("fixTag"),data.get("note"),data["confirmed"])
        if data.get("useMessageImage") and not data.get("screenshots"):
            raise HTTPException(422,"未提供当前消息截图")
        key=data["requestId"]
        ids=list(data.get("attachmentIds") or [])
        images=data.get("screenshots") or []
        if len(ids)+len(images)>4:
            raise HTTPException(422,"最多上传4张截图")
        with connection() as conn:
            conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s,45172821))",(owner,))
            existing=conn.execute("SELECT id FROM feedback_entry WHERE owner_id=%s AND client_id=%s",(owner,key)).fetchone()
            if existing:
                return feedback.submit_feedback(owner,data["text"],ids or None,key)
            for raw in images:
                ids.append(feedback.upload_screenshot(owner,raw)["attachment"]["id"])
            return feedback.submit_feedback(owner,data["text"],ids,key)

    if name == "get_body_profile":
        profile = repo.get_profile(owner) or {}
        return {"profile": {key: profile.get(key) for key in (*ProfileUpdate.model_fields, "birth_year")}}
    if name == "update_body_profile":
        from .api import profile_update
        if not data:
            raise HTTPException(422, "请至少提供一项档案信息")
        profile_update(owner, data)
        return {"ok": True, "updated": sorted(data)}
    if name == "update_meal_nutrients":
        from .nutrition import update_meal_nutrients
        values = {key: data[key] for key in ("sodium_mg", "sugar_g") if key in data}
        if not values:
            raise HTTPException(422, "请提供钠（mg）或糖（g）")
        updated = update_meal_nutrients(owner, data["date"], data["entryId"], **values)
        if not updated:
            raise HTTPException(404, "未找到当天的食物记录，请用 get_day 核对")
        return {"ok": True, "entryId": updated["id"], **{key: updated[key] for key in values}}
    if name in ("preview_workout_exercise_replacement", "replace_workout_exercise"):
        from . import workout_edit
        action = workout_edit.replace if kind else workout_edit.preview
        return action(owner, data)
    if name == "preview_personal_catalog_delete":
        from .personal_catalog_delete import preview
        return preview(owner, data)
    if name in ("delete_personal_exercise", "delete_personal_food"):
        from .personal_catalog_delete import apply
        return apply(owner, "exercise" if name.endswith("exercise") else "food", data)
    if name == "search_foods":
        from .food_lookup import search
        return search(owner, **data)
    if name == "search_exercises":
        from .exercise_lookup import search
        return search(owner, **data)
    if name == "add_exercise":
        from .exercise_lookup import create_personal
        return create_personal(owner,data)
    if name == "add_food":
        from .food_lookup import create_personal
        return create_personal(owner, data)
    if name in PUBLIC_IMAGE_TOOLS:
        from . import public_mcp_images
        if name == "add_public_library_image":
            data.pop("confirmed")
            return public_mcp_images.add(owner, **data)
        return public_mcp_images.missing(owner, **data)
    if name in ("list_missing_images", "add_library_image"):
        from . import library_images
        action = library_images.add if kind else library_images.missing
        return action(owner, **data)
    if kind:
        from .records import record

        status, saved = record(owner, kind, "mcp:" + data.pop("requestId"), data, strict_exercises=kind=="workouts")
        info = {"ok": True, "kind": kind, "date": data["date"], "replayed": status == 200}
        if kind == "meals":
            result = saved["result"]
            info.update(items=len(data["items"]), unknownFoods=result.get("unknown", []))
            info["nutrients"] = [
                {"entryId": entry_id, **{key: repo.round1(item[key]) if key in item else None
                                        for key in ("sodium_mg", "sugar_g")}}
                for entry_id, item in zip(result["ids"], data["items"])
            ]
        return info
    if name == "get_day":
        day = data["date"]
        return {**repo.day_summary(owner, day), "body": repo.body_at(owner, day)["body"],
                "workout": repo.workout_day(owner, day)}
    if name == "get_period_summary":
        from .assessment import assessment_facts
        return assessment_facts(owner, data["range"])
    days = data["days"]
    return {"days": days, "measurements": repo.body_series(owner, days)}


def run_tool(owner, scopes, params):
    args = params.get("arguments", {})
    definition = TOOLS.get(params.get("name")) if isinstance(params.get("name"), str) else None
    if not definition:
        return reply_error("未知工具")
    model, kind, _ = definition
    if params["name"] in FEEDBACK_ADMIN_TOOLS and not feedback_admin_allowed(owner):
        return reply_error("仅管理员可管理反馈")
    if params["name"] in PUBLIC_IMAGE_TOOLS and not {"read","write"}.issubset(scopes):
        return reply_error("Shared image tools require read and write permission")
    if ("write" if kind else "read") not in scopes:
        return reply_error("当前 AI 连接未获得该操作的权限")
    try:
        data = model.model_validate_json(json.dumps(args)).model_dump(mode="json", exclude_none=True)
        if kind == "workouts":
            # Unlike omitted legacy session timing, explicit null means this new action is untimed.
            for exercise, supplied in zip(data["exercises"], args["exercises"]):
                if "durationMinutes" in supplied and supplied["durationMinutes"] is None:
                    exercise["durationMinutes"] = None
    except (ValidationError, ValueError):
        return reply_error("工具参数无效")
    try:
        return reply_result(tool_service(owner, params["name"], kind, data))
    except HTTPException as error:
        return reply_error(str(error.detail))
    except Exception:
        if params["name"] in ("preview_workout_exercise_replacement", "replace_workout_exercise"):
            return reply_error("历史训练动作操作异常，请重新预览并核对实际记录，不要盲目重试")
        if kind == "profile" or params["name"] == "get_body_profile":
            return reply_error("档案操作异常，请核对个人资料")
        if params["name"] in ("add_food", "add_exercise"):
            return reply_error("资料库操作结果未知，请核对资料库并复用原 requestId")
        if params["name"] in ("list_missing_images", "add_library_image"):
            return reply_error("配图处理失败，请重新查询缺图清单")
        return reply_error("执行结果未知，请先查询当日记录，不要换键重试")


def rpc(request_id, result=None, error=None, status=200):
    payload = {"jsonrpc": "2.0", "id": request_id}
    if error:
        payload["error"] = {"code": error[0], "message": error[1]}
    else:
        payload["result"] = result
    headers = {"Cache-Control": "no-store"}
    if status == 405:
        headers["Allow"] = "POST"
    return JSONResponse(payload, status_code=status, headers=headers)


MCP_METHODS = ["POST", "GET", "DELETE", "PUT", "PATCH", "HEAD", "OPTIONS"]


@router.api_route("/mcp/desktop", methods=MCP_METHODS)
@router.api_route("/mcp/agent", methods=MCP_METHODS)
@router.api_route("/mcp", methods=MCP_METHODS)
async def mcp(request: Request):
    supplied = request.headers.get("authorization", "")
    match = re.fullmatch(r"Bearer ([A-Za-z0-9_-]{43,128})", supplied)
    principal = None
    resource = None
    if request.scope["path"] == "/mcp/desktop":
        from .desktop import desktop_mcp_principal
        principal = await run_in_threadpool(desktop_mcp_principal, request)
    elif request.scope["path"] == "/mcp/agent":
        resource = configured_resource()
        if match:
            principal = await run_in_threadpool(authenticate_agent, match[1], resource)
    else:
        expected = os.getenv("BODY_MCP_TOKEN", "")
        if os.getenv("BODY_PUBLIC_MODE", "").lower() == "true" or not TOKEN_FORMAT.fullmatch(expected):
            raise HTTPException(404, "MCP 未启用")
        if match and compare_digest(match[1], expected):
            principal = {"owner_id": "master", "scopes": {"read", "write"}}
    if principal is None:
        headers = challenge() if request.scope["path"] == "/mcp/agent" else {"WWW-Authenticate": 'Bearer realm="xixi-body"'}
        raise HTTPException(401, "需要有效的 AI 连接令牌", headers=headers)
    if request.method != "POST":
        return rpc(None, error=(-32000, "Method not allowed"), status=405)
    accept = request.headers.get("accept", "")
    if "application/json" not in accept or "text/event-stream" not in accept:
        return rpc(None, error=(-32000, "Not Acceptable"), status=406)
    if request.headers.get("content-type", "").split(";", 1)[0].strip().lower() != "application/json":
        return rpc(None, error=(-32000, "Unsupported Media Type"), status=415)
    from .public_mcp_images import allowed
    public_access = {"read", "write"}.issubset(principal["scopes"]) and await run_in_threadpool(allowed, principal["owner_id"])
    body = bytearray()
    async for chunk in request.stream():
        body.extend(chunk)
        if len(body) > (7100000 if public_access else 1450000 if "write" in principal["scopes"] else 65536):
            return rpc(None, error=(-32000, "Request body too large"), status=413)
    try:
        message = json.loads(body)
    except (UnicodeDecodeError, ValueError):
        return rpc(None, error=(-32700, "Parse error"), status=400)
    if not isinstance(message, dict) or message.get("jsonrpc") != "2.0" or not isinstance(message.get("method"), str):
        return rpc(None, error=(-32600, "Invalid Request"), status=400)
    request_id = message.get("id")
    if request_id is not None and type(request_id) not in (str, int, float):
        return rpc(None, error=(-32600, "Invalid Request"), status=400)
    protocol = request.headers.get("mcp-protocol-version")
    if protocol and protocol not in PROTOCOL_VERSIONS:
        return rpc(request_id, error=(-32600, "Unsupported protocol version"), status=400)
    method = message["method"]
    if "id" not in message:
        return Response(status_code=202, headers={"Cache-Control": "no-store"})
    params = message.get("params", {})
    if not isinstance(params, dict):
        return rpc(request_id, error=(-32602, "Invalid params"))
    image_call = method == "tools/call" and params.get("name") == "add_library_image"
    shared_call = method == "tools/call" and params.get("name") == "add_public_library_image" and public_access
    if (len(body) > 65536 and not (image_call or shared_call)) or (len(body) > 1450000 and not shared_call):
        return rpc(None, error=(-32000, "Request body too large"), status=413)
    if method == "initialize":
        version = params.get("protocolVersion")
        return rpc(request_id, {
            "protocolVersion": version if version in PROTOCOL_VERSIONS else PROTOCOL_VERSIONS[0],
            "capabilities": {"tools": {"listChanged": False}},
            "serverInfo": server_info(request.app.state.public_origin, resource),
        })
    if method == "ping":
        return rpc(request_id, {})
    if method == "tools/list":
        tools = tool_list(principal["scopes"], principal["owner_id"])
        if request.scope["path"] == "/mcp/desktop":
            for tool in tools:
                if tool["name"] == "add_library_image":
                    tool["inputSchema"]["required"] = [
                        field for field in tool["inputSchema"]["required"] if field != "imageBase64"
                    ]
                    tool["description"] += " 当前消息已上传图片时可省略 imageBase64，服务端使用该照片。"
        return rpc(request_id, {"tools": tools})
    if method == "tools/call":
        if request.scope["path"] == "/mcp/desktop":
            from .desktop import desktop_mcp_call
            return rpc(request_id, await run_in_threadpool(desktop_mcp_call, request, params))
        return rpc(request_id, await run_in_threadpool(run_tool, principal["owner_id"], principal["scopes"], params))
    return rpc(request_id, error=(-32601, "Method not found"))
