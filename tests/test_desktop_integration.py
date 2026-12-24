"""Verify desktop relay and confirmation against disposable PostgreSQL."""
import base64
from io import BytesIO
import os
import secrets
import unittest
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient
from PIL import Image

from backend import auth, db
from backend.main import app


@unittest.skipUnless(os.getenv("DESKTOP_TEST_DATABASE_URL"), "disposable DESKTOP_TEST_DATABASE_URL required")
class DesktopIntegration(unittest.TestCase):
    def test_pair_relay_confirm_and_revoke(self):
        origin = "https://loopbody.example.test"
        prefix = "/api/desktop"
        env = {
            "DATABASE_URL": os.environ["DESKTOP_TEST_DATABASE_URL"],
            "BODY_PUBLIC_MODE": "true",
            "BODY_PUBLIC_ORIGIN": origin,
            "BODY_DESKTOP_RECORDING_ENABLED": "1",
            "BODY_PASSWORD": "disposable-desktop-test-password",
        }
        with patch.dict(os.environ, env), TestClient(app, base_url=origin) as client:
            other = uuid4().hex
            with db.connection() as conn:
                auth.insert_account(conn, other, other, "Test account", "disabled", "member")
                browser = {}
                for owner in ("master", other):
                    token = secrets.token_urlsafe(32)
                    conn.execute("INSERT INTO standalone_session VALUES (%s,%s,%s,%s)",
                                 (auth.digest(token), owner, 0, auth.now() + 60_000))
                    browser[owner] = {"Origin": origin, "Cookie": f"{auth.cookie_name()}={token}"}

            def call(method, path, status=200, **kwargs):
                if method in ("POST", "DELETE"):
                    kwargs.setdefault("json", {})
                response = client.request(method, prefix + path, **kwargs)
                self.assertEqual(response.status_code, status, response.text)
                result = response.json()
                if status == 200 and kwargs.get("headers") in browser.values() and "/confirm" not in path:
                    self.assertIs(result.get("ok"), True, path)
                return result

            account = browser["master"]
            call("GET", "/state", 401)
            pairing = call("POST", "/pair/start", json={"name": other})
            self.assertEqual(call("POST", "/pair/claim", json=pairing), {"pending": True})
            preview = call("GET", "/pair/" + pairing["code"], headers=account)
            self.assertEqual(preview["name"], other)
            binding = call("POST", "/pair/confirm", headers=account, json={"code": pairing["code"]})
            self.assertIs(binding["ok"], True)
            claimed = call("POST", "/pair/claim", json=pairing)
            self.assertEqual(claimed["deviceId"], binding["deviceId"])
            connector = {"Authorization": "Bearer " + claimed["token"]}

            image = BytesIO()
            Image.new("RGB", (2, 2)).save(image, "PNG")
            request = {
                "deviceId": binding["deviceId"], "kind": "meals",
                "date": "2026-12-21", "text": "午饭：米饭和鸡腿",
                "image": "data:image/png;base64," + base64.b64encode(image.getvalue()).decode(),
            }
            call("POST", "/messages", 409, headers=account, json=request)
            self.assertIsNone(call("POST", "/poll", headers=connector)["job"])
            call("POST", "/messages", 409, headers=browser[other], json=request)
            job = call("POST", "/messages", headers=account, json=request)
            path = f"/messages/{job['id']}/confirm"
            draft = {"date": request["date"], "meal": "lunch",
                     "items": [{"name": other, "amount": 150, "unit": "g"},
                               {"name": other, "amount": 120, "unit": "g"}]}
            call("POST", path, 404, headers=account, json={"draft": draft})
            work = call("POST", "/poll", headers=connector)["job"]
            self.assertEqual(work["id"], job["id"])
            self.assertEqual(work["text"], request["text"])
            image_type, encoded = work["image"].split(",", 1)
            self.assertTrue(image_type.startswith("data:image/"))
            with Image.open(BytesIO(base64.b64decode(encoded))) as relayed:
                self.assertEqual(relayed.size, (2, 2))
            self.assertIsNone(call("POST", "/poll", headers=connector)["job"])
            call("POST", "/results/" + job["id"], headers=connector, json={"draft": draft})
            state = call("GET", "/state", headers=account)
            self.assertEqual(next(row for row in state["messages"] if row["id"] == job["id"])["status"], "draft")
            self.assertEqual(call("GET", "/state", headers=browser[other]), {"ok": True, "devices": [], "messages": []})
            call("POST", path, 404, headers=browser[other], json={"draft": draft})

            def saved_count():
                with db.connection() as conn:
                    return conn.execute("SELECT count(*) FROM meal_entry WHERE owner_id=%s AND food_name=%s",
                                        ("master", other)).fetchone()["count"]

            self.assertEqual(saved_count(), 0)
            receipt = call("POST", path, headers=account, json={"draft": draft})
            self.assertEqual(receipt, call("POST", path, headers=account, json={"draft": draft}))
            call("POST", path, 409, headers=account, json={"draft": {**draft, "meal": "dinner"}})
            self.assertEqual(saved_count(), 2)

            def new_connector(owner):
                pair = call("POST", "/pair/start", json={"name": uuid4().hex})
                call("POST", "/pair/confirm", headers=browser[owner], json={"code": pair["code"]})
                device = call("POST", "/pair/claim", json=pair)
                bearer = {"Authorization": "Bearer " + device["token"]}
                call("POST", "/poll", headers=bearer)
                return device["deviceId"], bearer

            def auto_message(device_id, owner, connector_headers, text, request_id=None):
                sent = call("POST", "/messages", headers=browser[owner], json={
                    "deviceId": device_id, "kind": "auto", "autoSave": True,
                    "text": text, "date": request["date"],
                    **({"requestId": request_id} if request_id else {}),
                })
                fetched = call("POST", "/poll", headers=connector_headers)["job"]
                self.assertEqual(fetched["id"], sent["id"])
                return fetched

            request_id = uuid4().hex
            auto = auto_message(claimed["deviceId"], "master", connector, "再记一份同样的午餐", request_id)
            result_path = "/results/" + auto["id"]
            calculated = {"kind": "meals", "draft": draft, "reply": "两项食物"}
            saved = call("POST", result_path, headers=connector, json=calculated)["receipt"]
            self.assertEqual(saved["kind"], "meals")
            self.assertEqual(saved, call("POST", result_path, headers=connector, json=calculated)["receipt"])
            replay = call("POST", "/messages", headers=account, json={
                "deviceId": claimed["deviceId"], "kind": "auto", "autoSave": True,
                "text": auto["text"], "date": request["date"], "requestId": request_id,
            })
            self.assertEqual((replay["id"], replay["status"]), (auto["id"], "done"))
            self.assertIsNone(call("POST", "/poll", headers=connector)["job"])
            self.assertEqual(saved_count(), 4)
            state = call("GET", "/state", headers=account)
            saved_row = next(row for row in state["messages"] if row["id"] == auto["id"])
            self.assertEqual((saved_row["status"], saved_row["draft"], saved_row["receipt"]),
                             ("done", None, saved))
            call("POST", "/messages/" + auto["id"] + "/cancel", 409, headers=account)
            queued = call("POST", "/messages", headers=account, json={**request, "kind": "auto", "autoSave": True})
            call("POST", "/messages/" + queued["id"] + "/cancel", headers=account)
            self.assertIsNone(call("POST", "/poll", headers=connector)["job"])
            running = auto_message(claimed["deviceId"], "master", connector, "停止测试")
            stop_path = "/messages/" + running["id"] + "/cancel"
            heartbeat = {"busy": True, "jobId": running["id"]}
            call("POST", stop_path, 409, headers=browser[other])
            self.assertFalse(call("POST", "/poll", headers=connector, json=heartbeat)["cancelled"])
            call("POST", stop_path, headers=account)
            call("POST", stop_path, headers=account)
            self.assertTrue(call("POST", "/poll", headers=connector, json=heartbeat)["cancelled"])
            late = call("POST", "/results/" + running["id"], headers=connector, json=calculated)
            self.assertTrue(late["cancelled"])
            self.assertEqual(saved_count(), 4)

            second_id, second_connector = new_connector("master")
            chat = auto_message(second_id, "master", second_connector, "为什么蛋白质重要？")
            self.assertTrue(any(row["text"] == auto["text"] and row["saved"] for row in chat["history"]))
            reply = call("POST", "/results/" + chat["id"], headers=second_connector,
                         json={"reply": "蛋白质能帮助组织修复"})
            self.assertIsNone(reply["receipt"])
            self.assertEqual(saved_count(), 4)

            foreign_id, foreign_connector = new_connector(other)
            foreign_chat = auto_message(foreign_id, other, foreign_connector, "你好")
            self.assertEqual(foreign_chat["history"], [])
            call("POST", result_path, 409, headers=foreign_connector, json=calculated)
            call("DELETE", "/devices/" + claimed["deviceId"], headers=account)
            call("POST", "/poll", 401, headers=connector)


    def test_one_click_account_and_job_scoped_mcp(self):
        origin = "https://loopbody.example.test"
        env = {"DATABASE_URL": os.environ["DESKTOP_TEST_DATABASE_URL"], "BODY_PUBLIC_MODE": "true",
               "BODY_PUBLIC_ORIGIN": origin, "BODY_DESKTOP_RECORDING_ENABLED": "1",
               "BODY_PASSWORD": "disposable-desktop-test-password"}
        with patch.dict(os.environ, env), TestClient(app, base_url=origin) as client:
            owners = [uuid4().hex, uuid4().hex]
            headers = []
            with db.connection() as conn:
                for owner in owners:
                    auth.insert_account(conn, owner, owner, "Test", "disabled", "member")
                    token = secrets.token_urlsafe(32)
                    conn.execute("INSERT INTO standalone_session VALUES (%s,%s,%s,%s)",
                                 (auth.digest(token), owner, 0, auth.now() + 60000))
                    headers.append({"Origin": origin, "Cookie": f"{auth.cookie_name()}={token}"})
            def post(path, body, who=None, status=200):
                response = client.post("/api/desktop" + path, json=body, headers=who)
                self.assertEqual(response.status_code, status, response.text)
                return response.json()
            post("/connect", {"name": "Test"}, {"Origin": origin}, 401)
            first = post("/connect", {"name": "Test"}, headers[0])
            second = post("/connect", {"name": "Test", "previousToken": first["token"]}, headers[0])
            self.assertEqual(first["deviceId"], second["deviceId"])
            bearer = {"Authorization": "Bearer " + second["token"]}
            post("/poll", {}, {"Authorization": "Bearer " + first["token"]}, 401)
            foreign = post("/connect", {"name": "Other", "previousToken": second["token"]}, headers[1])
            self.assertNotEqual(second["deviceId"], foreign["deviceId"])
            self.assertEqual(post("/connection/check", {"deviceToken": second["token"]}, headers[0])["deviceId"], second["deviceId"])
            post("/connection/check", {"deviceToken": second["token"]}, headers[1], 401)
            post("/poll", {}, bearer)
            date = "2026-12-22"
            body = {"deviceId": second["deviceId"], "kind": "auto", "autoSave": True,
                    "text": "喝了200ml水", "date": date}
            post("/messages", body, headers[1], 409)
            job = post("/messages", body, headers[0])
            self.assertEqual(post("/poll", {}, bearer)["job"]["id"], job["id"])
            def tool(name, arguments, job_id=job["id"], token=second["token"]):
                response = client.post("/mcp/desktop?job=" + job_id,
                    headers={"Authorization": "Bearer " + token, "Accept": "application/json, text/event-stream"},
                    json={"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                          "params": {"name": name, "arguments": arguments}})
                self.assertEqual(response.status_code, 200, response.text)
                return response.json()["result"]
            water = {"date": date, "requestId": "first", "ml": 200}
            self.assertTrue(tool("log_water", water, token=foreign["token"])["isError"])
            self.assertTrue(tool("log_water", water, job_id="0" * 32)["isError"])
            post("/progress/" + job["id"], {"reply": "正在记录", "events": [{"kind": "tool", "text": "正在查询饮水"}], "sequence": 1}, bearer)
            live = client.get("/api/desktop/state", headers=headers[0]).json()
            live_message = next(row for row in live["messages"] if row["id"] == job["id"])
            self.assertEqual(live_message["reply"], "正在记录")
            self.assertEqual(live_message["liveProgress"], [{"kind": "tool", "text": "正在查询饮水"}])
            with db.connection() as conn:
                self.assertIsNone(conn.execute("SELECT reply FROM desktop_message WHERE id=%s", (job["id"],)).fetchone()["reply"])
            self.assertTrue(tool("log_water", water)["structuredContent"]["ok"])
            again = tool("log_water", {**water, "requestId": "another"})
            self.assertTrue(again["structuredContent"]["replayed"])
            post("/messages/" + job["id"] + "/cancel", {}, headers[0], 409)
            saved = post("/results/" + job["id"], {"viaMcp": True, "reply": "已记录"}, bearer)
            self.assertEqual(saved["receipt"]["kind"], "water")
            ended = client.get("/api/desktop/state", headers=headers[0]).json()
            finished = next(row for row in ended["messages"] if row["id"] == job["id"])
            self.assertNotIn("liveProgress", finished)
            self.assertEqual(finished["reply"], "已记录")
            from backend import desktop_progress
            self.assertIsNone(desktop_progress.get(job["id"], owners[0]))
            self.assertTrue(tool("log_water", water)["isError"])
            # Catalog writes have distinct receipts and never create food intake/training.
            catalog_body = {**body, "text": "新增到食物库"}
            catalog_job = post("/messages", catalog_body, headers[0])
            self.assertEqual(post("/poll", {}, bearer)["job"]["id"], catalog_job["id"])
            food = {"name": "测试资料库" + uuid4().hex, "requestId": "first", "kcal": 100,
                    "carbs": 10, "protein": 10, "fat": 2}
            self.assertTrue(tool("add_food", food, job_id=catalog_job["id"])["isError"])
            lookup=tool("search_foods", {"query":food["name"]}, job_id=catalog_job["id"])["structuredContent"]
            approved_food={**food,"confirmed":True,"createPlanToken":lookup["createPlanToken"]}
            added = tool("add_food", approved_food, job_id=catalog_job["id"])["structuredContent"]
            self.assertTrue(added["added"])
            self.assertTrue(tool("add_food", {**approved_food, "requestId": "retry"}, job_id=catalog_job["id"])
                            ["structuredContent"]["replayed"])
            saved = post("/results/" + catalog_job["id"], {"viaMcp": True, "reply": "已新增食物库"}, bearer)
            self.assertEqual(saved["receipt"]["kind"], "food_library")
            self.assertEqual(saved["receipt"]["tools"], ["add_food"])
            duplicate = post("/messages", catalog_body, headers[0])
            self.assertEqual(post("/poll", {}, bearer)["job"]["id"], duplicate["id"])
            self.assertFalse(tool("add_food", food, job_id=duplicate["id"])["structuredContent"]["added"])
            saved = post("/results/" + duplicate["id"], {"viaMcp": True, "reply": "已存在未覆盖"}, bearer)
            self.assertIsNone(saved["receipt"])
            with db.connection() as conn:
                self.assertEqual(conn.execute("SELECT count(*) n FROM food WHERE owner_id=%s AND name=%s",
                                 (owners[0], food["name"])).fetchone()["n"], 1)
                self.assertEqual(conn.execute("SELECT count(*) n FROM meal_entry WHERE owner_id=%s AND food_name=%s",
                                 (owners[0], food["name"])).fetchone()["n"], 0)
            # Historical workout replacement is a separate real-write receipt, not a new training.
            from backend import repo
            repo.log_workout(owners[0], {"date": date, "title": "历史替换测试", "exercises": [
                {"name":"旧动作测试","muscle":"肩","equipment":"哑铃","sets":[{"weight":15,"reps":10}]},
                {"name":"新动作测试","muscle":"肩","equipment":"哑铃","sets":[{"weight":10,"reps":10}]}]})
            rename_body = {**body, "text":"把历史旧动作测试改成新动作测试"}
            rename_job = post("/messages", rename_body, headers[0])
            self.assertEqual(post("/poll", {}, bearer)["job"]["id"], rename_job["id"])
            replacement = {"sourceName":"旧动作测试","targetName":"新动作测试","scope":"all"}
            preview = tool("preview_workout_exercise_replacement", replacement,
                           job_id=rename_job["id"])["structuredContent"]
            self.assertEqual(preview["matchedSets"],1)
            with db.connection() as conn:
                self.assertIsNone(conn.execute("SELECT receipt FROM desktop_message WHERE id=%s",
                                               (rename_job["id"],)).fetchone()["receipt"])
            result = tool("replace_workout_exercise", {**replacement,"planToken":preview["planToken"]},
                          job_id=rename_job["id"])["structuredContent"]
            self.assertEqual(result["movedSets"],1)
            saved = post("/results/" + rename_job["id"], {"viaMcp":True,"reply":"已更换历史动作"}, bearer)
            self.assertEqual(saved["receipt"]["kind"],"workout_edit")
            self.assertEqual(saved["receipt"]["tools"],["replace_workout_exercise"])
            retry_job = post("/messages", rename_body, headers[0])
            self.assertEqual(post("/poll", {}, bearer)["job"]["id"], retry_job["id"])
            self.assertFalse(tool("replace_workout_exercise", {**replacement,"planToken":preview["planToken"]},
                                 job_id=retry_job["id"])["structuredContent"]["changed"])
            saved = post("/results/" + retry_job["id"], {"viaMcp":True,"reply":"没有待修改的组"}, bearer)
            self.assertIsNone(saved["receipt"])
            # Destructive personal archive requires a distinct message with exact user confirmation.
            delete_body = {**body, "text": "删除我的食物"}
            delete_job = post("/messages", delete_body, headers[0])
            self.assertEqual(post("/poll", {}, bearer)["job"]["id"], delete_job["id"])
            plan = tool("preview_personal_catalog_delete", {"library":"food","name":food["name"]}, job_id=delete_job["id"])["structuredContent"]
            args = {"name":food["name"],"planToken":plan["planToken"],"confirmed":True}
            self.assertTrue(tool("delete_personal_food",args,job_id=delete_job["id"])["isError"])
            self.assertIsNone(post("/results/"+delete_job["id"],{"viaMcp":True,"reply":plan["confirmationText"]},bearer)["receipt"])
            confirm_job = post("/messages",{**delete_body,"text":plan["confirmationText"]},headers[0])
            self.assertEqual(post("/poll", {}, bearer)["job"]["id"], confirm_job["id"])
            self.assertTrue(tool("delete_personal_food",args,job_id=confirm_job["id"])["structuredContent"]["changed"])
            self.assertFalse(tool("delete_personal_food",args,job_id=confirm_job["id"])["structuredContent"]["changed"])
            saved = post("/results/"+confirm_job["id"],{"viaMcp":True,"reply":"已归档"},bearer)
            self.assertEqual(saved["receipt"]["tools"],["delete_personal_food"])
            # Cancelling before any write must block late MCP calls.
            next_job = post("/messages", body, headers[0])
            post("/poll", {}, bearer)
            post("/messages/" + next_job["id"] + "/cancel", {}, headers[0])
            self.assertTrue(tool("log_water", water, job_id=next_job["id"])["isError"])
            state = client.get("/api/desktop/state", headers=headers[1]).json()
            self.assertEqual(state["messages"], [])
            with db.connection() as conn:
                conn.execute("DELETE FROM standalone_session WHERE owner_id=%s", (owners[0],))
            post("/poll", {}, bearer, 401)
