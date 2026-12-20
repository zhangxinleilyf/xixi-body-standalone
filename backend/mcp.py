"""Stateless JSON MCP endpoint for the private body-log tools."""
import json
import os
import re
from datetime import date
from hmac import compare_digest
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse, Response
from fastapi.encoders import jsonable_encoder
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError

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


class MealItem(Input):
    name: NAME
    amount: Annotated[float, Field(ge=0.01, le=15000)]
    unit: Literal["g", "ml", "serving"]
    kcal: NUTRIENT | None = None
    protein: NUTRIENT | None = None
    carbs: NUTRIENT | None = None
    fat: NUTRIENT | None = None
    sodium_mg: NUTRIENT | None = None
    sugar_g: NUTRIENT | None = None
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


class Exercise(Input):
    name: NAME
    muscle: Annotated[str, Field(max_length=40)] | None = None
    equipment: Annotated[str, Field(max_length=40)] | None = None
    sets: Annotated[list[TrainingSet], Field(min_length=1, max_length=100)]


class Workout(RecordInput):
    title: NAME
    note: NOTE | None = None
    startedAt: Annotated[int, Field(ge=0, le=8640000000000000)] | None = None
    endedAt: Annotated[int, Field(ge=0, le=8640000000000000)] | None = None
    exercises: Annotated[list[Exercise], Field(min_length=1, max_length=30)]


class BodyMetrics(RecordInput):
    weight: Annotated[float, Field(ge=20, le=500)] | None = None
    body_fat: Annotated[float, Field(ge=0, le=90)] | None = None
    waist: Annotated[float, Field(ge=20, le=350)] | None = None
    note: NOTE | None = None


class Water(RecordInput):
    ml: Annotated[int, Field(ge=1, le=30000)]


class Period(Input):
    range: Literal["week", "month"]


class Trend(Input):
    days: Annotated[int, Field(ge=1, le=90)] = 30


TOOLS = {
    "log_meal": (Meal, "meals", "追加用户确认吃过的食物。重试时复用 requestId。"),
    "log_workout": (Workout, "workouts", "追加已完成的训练。重量用千克，时间用 Unix 毫秒。"),
    "log_body_metrics": (BodyMetrics, "body", "录入实测体重、体脂或腰围。"),
    "log_water": (Water, "water", "追加当日已饮用的水量，单位 ml。"),
    "get_day": (DateInput, None, "查询指定日期的饮食、营养、训练和饮水。缺失不等于零。"),
    "get_period_summary": (Period, None, "获取本周或本月至今的复盘依据。"),
    "get_body_trend": (Trend, None, "查询近期实测体重、腰围和现有体脂记录。"),
}


def tool_list():
    return [
        {
            "name": name, "description": description, "inputSchema": model.model_json_schema(),
            "annotations": {
                "readOnlyHint": kind is None, "destructiveHint": False,
                "openWorldHint": False, **({"idempotentHint": True} if kind else {}),
            },
        }
        for name, (model, kind, description) in TOOLS.items()
    ]


def reply_result(result):
    result = jsonable_encoder(result)
    return {
        "content": [{"type": "text", "text": json.dumps(result, ensure_ascii=False)}],
        "structuredContent": result,
    }


def reply_error(message):
    return {"isError": True, "content": [{"type": "text", "text": message}]}


def tool_service(name, kind, data):
    from . import repo

    owner = "master"
    if kind:
        from .records import record

        status, saved = record(owner, kind, "mcp:" + data.pop("requestId"), data)
        info = {"ok": True, "kind": kind, "date": data["date"], "replayed": status == 200}
        if kind == "meals":
            info.update(items=len(data["items"]), unknownFoods=saved.get("result", {}).get("unknown", []))
        return info
    if name == "get_day":
        day = data["date"]
        return {**repo.day_summary(owner, day), "workout": repo.workout_day(owner, day)}
    if name == "get_period_summary":
        from .assessment import assessment_facts
        return assessment_facts(owner, data["range"])
    days = data["days"]
    return {"days": days, "measurements": repo.body_series(owner, days)}


def run_tool(params):
    args = params.get("arguments", {})
    definition = TOOLS.get(params.get("name")) if isinstance(params.get("name"), str) else None
    if not definition:
        return reply_error("未知工具")
    model, kind, _ = definition
    try:
        data = model.model_validate_json(json.dumps(args)).model_dump(mode="json", exclude_none=True)
    except (ValidationError, ValueError):
        return reply_error("工具参数无效")
    try:
        return reply_result(tool_service(params["name"], kind, data))
    except HTTPException as error:
        return reply_error(str(error.detail))
    except Exception:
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


@router.api_route("/mcp", methods=["POST", "GET", "DELETE", "PUT", "PATCH", "HEAD", "OPTIONS"])
async def mcp(request: Request):
    expected = os.getenv("BODY_MCP_TOKEN", "")
    if os.getenv("BODY_PUBLIC_MODE", "").lower() == "true" or not TOKEN_FORMAT.fullmatch(expected):
        raise HTTPException(404, "MCP 未启用")
    supplied = request.headers.get("authorization", "")
    match = re.fullmatch(r"Bearer ([A-Za-z0-9_-]{43,128})", supplied)
    if not match or not compare_digest(match[1], expected):
        raise HTTPException(401, "需要身体记录 MCP 专用令牌", headers={"WWW-Authenticate": 'Bearer realm="xixi-body"'})
    if request.method != "POST":
        return rpc(None, error=(-32000, "Method not allowed"), status=405)
    accept = request.headers.get("accept", "")
    if "application/json" not in accept or "text/event-stream" not in accept:
        return rpc(None, error=(-32000, "Not Acceptable"), status=406)
    if request.headers.get("content-type", "").split(";", 1)[0].strip().lower() != "application/json":
        return rpc(None, error=(-32000, "Unsupported Media Type"), status=415)
    body = bytearray()
    async for chunk in request.stream():
        body.extend(chunk)
        if len(body) > 65536:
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
    if method == "initialize":
        version = params.get("protocolVersion")
        return rpc(request_id, {
            "protocolVersion": version if version in PROTOCOL_VERSIONS else PROTOCOL_VERSIONS[0],
            "capabilities": {"tools": {"listChanged": False}},
            "serverInfo": {"name": "xixi-body", "version": "1.0.0"},
        })
    if method == "ping":
        return rpc(request_id, {})
    if method == "tools/list":
        return rpc(request_id, {"tools": tool_list()})
    if method == "tools/call":
        from starlette.concurrency import run_in_threadpool

        return rpc(request_id, await run_in_threadpool(run_tool, params))
    return rpc(request_id, error=(-32601, "Method not found"))
