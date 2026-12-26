"""Test new library creation through HTTP and MCP against disposable PostgreSQL."""
import os
import secrets
import unittest
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient

from backend import auth, db, mcp
from backend.api import food_catalog
from backend.main import app
from backend.store import local_date


class CatalogSchema(unittest.TestCase):
    def test_tools_and_validation(self):
        read = {item["name"] for item in mcp.tool_list(["read"])}
        write = {item["name"]: item for item in mcp.tool_list(["write"])}
        for name in ("add_food", "add_exercise"):
            self.assertNotIn(name, read)
            self.assertTrue(write[name]["annotations"]["idempotentHint"])
            self.assertFalse(write[name]["annotations"]["readOnlyHint"])
        self.assertTrue(mcp.run_tool("nobody", ["write"], {"name": "add_food", "arguments": {
            "name": "无营养", "requestId": "missing", "kcal": 10, "protein": 1, "fat": 2
        }})["isError"])
        self.assertTrue(mcp.run_tool("nobody", ["write"], {"name": "add_exercise", "arguments": {
            "name": "错误动作", "requestId": "invalid", "muscle": "肩", "equipment": "哑铃",
            "primary_muscles": ["side_delts"], "secondary_muscles": ["side_delts"]
        }})["isError"])


@unittest.skipUnless(os.getenv("MCP_TEST_DATABASE_URL"), "disposable MCP_TEST_DATABASE_URL required")
class CatalogIntegration(unittest.TestCase):
    def test_page_mcp_duplicate_image_and_record_reuse(self):
        origin = "https://catalog.example.test"
        env = {"DATABASE_URL": os.environ["MCP_TEST_DATABASE_URL"], "BODY_PUBLIC_MODE": "true",
               "BODY_PUBLIC_ORIGIN": origin, "BODY_PASSWORD": "disposable-catalog-test-password",
               "BODY_TOTP_REQUIRED": "false"}
        with patch.dict(os.environ, env), TestClient(app, base_url=origin) as client:
            owners = [uuid4().hex, uuid4().hex]
            sessions = {}
            with db.connection() as conn:
                for owner in owners:
                    auth.insert_account(conn, owner, owner, "Catalog Test", "disabled", "member")
                    for readonly in (0, 1):
                        token = secrets.token_urlsafe(32)
                        conn.execute("INSERT INTO standalone_session VALUES (%s,%s,%s,%s)",
                                     (auth.digest(token), owner, readonly, auth.now() + 600_000))
                        sessions[owner, readonly] = {"Origin": origin, "Cookie": f"{auth.cookie_name()}={token}"}
            panel = "/api/plugins/xixi-body"
            owner, other = owners
            headers = sessions[owner, 0]
            suffix = uuid4().hex
            # Exact new IDs can be selected and saved through the manual page route,
            # and returned through the same authenticated catalog used by MCP.
            teres = {"name": "测试大剪刀下拉" + suffix, "requestId": uuid4().hex,
                     "muscle": "背", "equipment": "器械",
                     "primary_muscles": ["lats", "teres_major"],
                     "secondary_muscles": ["teres_minor", "traps"]}
            added_teres = client.post(panel + "/exercises", json=teres, headers=headers)
            self.assertEqual(added_teres.status_code, 201, added_teres.text)
            found_teres = client.get(panel + "/exercises", params={"q":teres["name"]}, headers=headers).json()["exercises"][0]
            self.assertEqual(found_teres["primary_muscles"], teres["primary_muscles"])
            self.assertEqual(found_teres["secondary_muscles"], teres["secondary_muscles"])
            self.assertEqual(client.get(panel + "/exercises", params={"q": teres["name"]},
                                        headers=sessions[other, 0]).json()["exercises"], [])
            food = {"name": "测试麦片" + suffix, "alias": "测试别名" + suffix, "requestId": uuid4().hex,
                    "kcal": 400, "carbs": 50, "protein": 20, "fat": 13, "serving_grams": 40, "source": "测试标签"}
            def call(name, args, scopes=("read", "write"), who=owner):
                return mcp.run_tool(who, scopes, {"name": name, "arguments": args})

            readonly = client.post(panel + "/food-library", json=food, headers=sessions[owner, 1])
            self.assertEqual(readonly.status_code, 403, readonly.text)
            self.assertTrue(call("add_food", food, ("read",))["isError"])
            missing = dict(food)
            missing.pop("carbs")
            self.assertEqual(client.post(panel + "/food-library", json=missing, headers=headers).status_code, 422)
            created = client.post(panel + "/food-library", json=food, headers=headers)
            self.assertEqual(created.status_code, 201, created.text)
            self.assertTrue(created.json()["added"])
            replay = call("add_food", food)["structuredContent"]
            self.assertTrue(replay["replayed"])
            self.assertEqual(replay["item"]["id"], created.json()["item"]["id"])
            self.assertTrue(call("add_food", {**food, "kcal": 401})["isError"])
            duplicate = call("add_food", {**food, "requestId": uuid4().hex, "kcal": 401})["structuredContent"]
            self.assertFalse(duplicate["added"])
            self.assertEqual(duplicate["item"]["kcal"], 400)
            alias = call("add_food", {**food, "name": food["alias"], "requestId": uuid4().hex})["structuredContent"]
            self.assertFalse(alias["added"])
            out = client.get(panel + "/food-library", params={"q": food["name"]}, headers=headers).json()
            self.assertEqual((out["total"], out["foods"][0]["nutritionSource"]), (1, "测试标签"))
            self.assertEqual(client.get(panel + "/food-library", params={"q": food["name"]},
                                        headers=sessions[other, 0]).json()["total"], 0)
            found = client.get(panel + "/foods", params={"q": food["alias"]}, headers=headers).json()["foods"]
            self.assertEqual(found[0]["name"], food["name"])
            posted = call("log_meal", {"date": local_date(), "requestId": uuid4().hex, "meal": "snack",
                                       "items": [{"name": food["name"], "amount": 1, "unit": "serving"}]})
            self.assertTrue(posted["structuredContent"]["ok"])
            day = call("get_day", {"date": local_date()})["structuredContent"]
            self.assertEqual(day["meals"]["snack"]["items"][0]["kcal"], 160)
            # New custom food appears in the existing missing-image workflow.
            gaps = call("list_missing_images", {"library": "food", "query": food["name"]})["structuredContent"]
            self.assertEqual(gaps["total"], 1)
            builtin = next(row["name"] for row in food_catalog(owner, "", 1, "all")["foods"]
                           if row["name"] != food["name"])
            self.assertFalse(call("add_food", {**food, "name": builtin, "requestId": uuid4().hex})["structuredContent"]["added"])
            exercise = {"name": "测试肩推" + suffix, "requestId": uuid4().hex, "muscle": "肩",
                        "equipment": "哑铃", "primary_muscles": ["front_delts"], "secondary_muscles": ["triceps"]}
            self.assertEqual(client.post(panel + "/exercises", json=exercise, headers=sessions[owner, 1]).status_code, 403)
            self.assertTrue(call("add_exercise", exercise)["isError"])
            lookup=call("search_exercises", {"query":exercise["name"]})["structuredContent"]
            created = call("add_exercise", {**exercise,"confirmed":True,"createPlanToken":lookup["createPlanToken"]})["structuredContent"]
            self.assertTrue(created["added"])
            self.assertIsNone(created["item"]["met"])
            replay = client.post(panel + "/exercises", json=exercise, headers=headers)
            self.assertEqual(replay.status_code, 200)
            self.assertTrue(replay.json()["replayed"])
            duplicate = call("add_exercise", {**exercise, "requestId": uuid4().hex, "equipment": "杠铃"})["structuredContent"]
            self.assertFalse(duplicate["added"])
            self.assertEqual(duplicate["item"]["equipment"], "哑铃")
            self.assertEqual(client.get(panel + "/exercises", params={"q": exercise["name"]},
                                        headers=sessions[other, 0]).json()["exercises"], [])
            registered = client.get(panel + "/exercises", params={"q": exercise["name"]}, headers=headers).json()["exercises"][0]
            self.assertEqual(registered["primary_muscles"], ["front_delts"])
            saved = call("log_workout", {"date": local_date(), "requestId": uuid4().hex, "title": "测试训练",
                                        "exercises": [{"name": exercise["name"], "sets": [{"weight": 4, "reps": 5}]}]})
            self.assertTrue(saved["structuredContent"]["ok"])
            with db.connection() as conn:
                row = conn.execute("SELECT COUNT(*) n FROM exercise WHERE name=%s AND owner_id=%s",
                                   (exercise["name"], owner)).fetchone()
                self.assertEqual(row["n"], 1)
                count = conn.execute("SELECT count(*) n FROM exercise WHERE name=%s AND owner_id=%s",
                                     (exercise["name"], other)).fetchone()
                self.assertEqual(count["n"], 0)
