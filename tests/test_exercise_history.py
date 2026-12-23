"""Exercise history calculations and HTTP account isolation against disposable PostgreSQL."""
import os
import secrets
import unittest
from unittest.mock import patch
from uuid import uuid4

from fastapi import HTTPException
from fastapi.testclient import TestClient

from backend import auth, db
from backend.exercise_history import _estimated_1rm, _effective_weight, _group_metrics, _parameters
from backend.main import app


class ExerciseHistoryMetrics(unittest.TestCase):
    def test_weights_and_1rm_are_only_supported_for_real_strength_sets(self):
        strength = {"muscle": "胸", "equipment": "杠铃"}
        bodyweight = {"muscle": "背", "equipment": "自重"}
        cardio = {"muscle": "有氧", "equipment": "跑步机"}
        row = {"weight_kg": 100, "bodyweight_kg": None, "reps": 1, "is_warmup": 0}
        self.assertEqual(_effective_weight(strength, row), 100)
        self.assertEqual(_estimated_1rm(strength, row, 100), 100)
        self.assertIsNone(_estimated_1rm(strength, {**row, "reps": 11}, 100))
        self.assertIsNone(_estimated_1rm(strength, {**row, "reps": 0}, 100))
        self.assertIsNone(_effective_weight(bodyweight, row))
        self.assertIsNone(_estimated_1rm(bodyweight, {**row, "bodyweight_kg": 65}, 165))
        self.assertIsNone(_effective_weight(cardio, row))
        metric = _group_metrics(strength, [row, {**row, "weight_kg": 999, "is_warmup": 1}])
        self.assertEqual(metric["volumeKg"], 100)
        self.assertEqual(metric["maxWeightKg"], 100)
        self.assertEqual(metric["workingSets"], 1)

    def test_unknown_year_or_page_is_not_interpreted_as_any_other_filter(self):
        self.assertEqual(_parameters({"name": "卧推"}), ("卧推", "history", "all", 1))
        for query in ({"name": ""}, {"name": "卧推", "year": "202x"},
                      {"name": "卧推", "page": "0"}, {"name": "卧推", "view": "anything"}):
            with self.assertRaises(HTTPException) as error:
                _parameters(query)
            self.assertEqual(error.exception.status_code, 422)


@unittest.skipUnless(os.getenv("EXERCISE_TEST_DATABASE_URL"), "disposable EXERCISE_TEST_DATABASE_URL required")
class ExerciseHistoryRoutes(unittest.TestCase):
    def test_real_history_year_aggregation_and_owner_isolation(self):
        origin = "https://exercise-history.example.test"
        prefix = "/api/plugins/xixi-body"
        env = {"DATABASE_URL": os.environ["EXERCISE_TEST_DATABASE_URL"],
               "BODY_PUBLIC_MODE": "true", "BODY_PUBLIC_ORIGIN": origin,
               "BODY_PASSWORD": "disposable-exercise-history-password",
               "BODY_TOTP_REQUIRED": "false"}
        with patch.dict(os.environ, env), TestClient(app, base_url=origin) as client:
            a, b = uuid4().hex, uuid4().hex
            sessions = {}
            with db.connection() as conn:
                for owner in (a, b):
                    auth.insert_account(conn, owner, owner, "Test", "disabled", "member")
                    for read_only in (0, 1):
                        token = secrets.token_urlsafe(32)
                        conn.execute("INSERT INTO standalone_session VALUES (%s,%s,%s,%s)",
                                     (auth.digest(token), owner, read_only, auth.now() + 60000))
                        sessions[owner, read_only] = {"Origin": origin, "Cookie": f"{auth.cookie_name()}={token}"}

                def exercise(owner, name, muscle="胸", equipment="杠铃", alias=""):
                    return conn.execute("""INSERT INTO exercise(owner_id,name,muscle,equipment,alias,created_at)
                        VALUES (%s,%s,%s,%s,%s,0) RETURNING id""",
                        (owner, name, muscle, equipment, alias)).fetchone()["id"]

                def workout(owner, day, title="训练", duration=60):
                    return conn.execute("""INSERT INTO workout(owner_id,local_date,title,created_at,updated_at,duration_minutes)
                        VALUES (%s,%s,%s,0,0,%s) RETURNING id""",
                        (owner, day, title, duration)).fetchone()["id"]

                def add(w, e, index, kg, reps, warmup=0, body=None, minutes=None, note="", rpe=None):
                    conn.execute("""INSERT INTO workout_set(workout_id,exercise_id,set_index,weight_kg,reps,
                        is_warmup,bodyweight_kg,extra_minutes,note,rpe) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
                        (w, e, index, kg, reps, warmup, body, minutes, note, rpe))

                lift = exercise(a, "测试卧推", alias="测试别名")
                alternate = exercise(a, "测试卧推变式")
                owner_b = exercise(b, "测试卧推")
                selfweight = exercise(a, "测试引体", "背", "自重")
                cardio = exercise(a, "测试跑步", "有氧", "跑步机")
                exercise(a, "测试空动作")
                many = exercise(a, "测试分页")
                w1 = workout(a, "2026-01-05", "上午")
                w2 = workout(a, "2026-01-05", "下午")
                w3 = workout(a, "2025-12-30")
                foreign = workout(b, "2026-01-05")
                add(w1, lift, 1, 200, 3, warmup=1)
                add(w1, lift, 2, 100, 5, note="正式记录", rpe=8)
                add(w1, alternate, 1, 999, 1)
                add(w2, lift, 1, 80, 15)
                add(w2, lift, 2, 90, 1)
                add(w2, lift, 3, 80, 0)
                add(w3, lift, 1, 60, 10)
                add(foreign, owner_b, 1, 222, 3)
                # 即使历史外键误连他人动作，也不允许跨账号读出来。
                add(foreign, lift, 1, 999, 2)
                add(w1, selfweight, 1, 10, 5, body=65)
                add(w1, selfweight, 2, 0, 10)
                add(w1, cardio, 1, 0, 0, minutes=20, note="20分钟")
                add(w1, cardio, 2, 0, 0)
                for day in range(1, 17):
                    add(workout(a, f"2026-02-{day:02d}"), many, 1, 10, 1)

            def get(name, owner=a, view="history", year="all", page="1", read_only=0):
                response = client.get(prefix + "/exercise-history",
                                      params={"name": name, "view": view, "year": year, "page": page},
                                      headers=sessions[owner, read_only])
                self.assertEqual(response.status_code, 200, response.text)
                return response.json()

            route = prefix + "/exercise-history"
            self.assertEqual(client.get(route, params={"name": "测试卧推"}).status_code, 401)
            for bad in ({"name": "测试别名"}, {"name": "测试引体"}):
                self.assertEqual(client.get(route, params=bad, headers=sessions[b if bad["name"] == "测试引体" else a, 0]).status_code, 404)
            self.assertEqual(client.get(route, params={"name": "测试卧推", "year": "202x"},
                                        headers=sessions[a, 0]).status_code, 422)

            history = get("测试卧推", year="2026", read_only=1)
            self.assertEqual(history["years"], [2026, 2025])
            self.assertEqual(history["total"], 2)
            self.assertEqual([row["title"] for row in history["rows"]], ["下午", "上午"])
            self.assertEqual(history["rows"][1]["workingSets"], 1)
            self.assertEqual(history["rows"][1]["sets"][0]["warmup"], True)
            self.assertEqual(history["rows"][1]["sets"][1]["note"], "正式记录")
            self.assertEqual(history["rows"][1]["sets"][1]["rpe"], 8)
            self.assertEqual(history["rows"][1]["maxWeightKg"], 100)

            stats = get("测试卧推", view="stats", year="2026")
            self.assertEqual(len(stats["points"]), 1)
            self.assertEqual(stats["points"][0]["date"], "2026-01-05")
            self.assertEqual(stats["summary"]["volumeKg"], 1790)
            self.assertEqual(stats["summary"]["workingSets"], 4)
            self.assertEqual(stats["summary"]["maxWeightKg"], 100)
            self.assertEqual(stats["summary"]["e1rmKg"], 116.7)
            all_years = get("测试卧推", view="stats")
            self.assertEqual([row["date"] for row in all_years["points"]], ["2025-12-30", "2026-01-05"])
            self.assertEqual(all_years["summary"]["volumeKg"], 2390)
            self.assertEqual(get("测试卧推", owner=b, view="stats")["summary"]["maxWeightKg"], 222)

            bw = get("测试引体", view="stats")["summary"]
            self.assertEqual((bw["volumeKg"], bw["maxWeightKg"], bw["e1rmKg"], bw["missingBodyweightSets"]), (375, 75, None, 1))
            bodygroup = get("测试引体")["rows"][0]["sets"]
            self.assertEqual(bodygroup[0]["effectiveKg"], 75)
            self.assertIsNone(bodygroup[1]["effectiveKg"])
            cardio_summary = get("测试跑步", view="stats")["summary"]
            self.assertEqual(cardio_summary["workingSets"], 2)
            for key in ("volumeKg", "maxWeightKg", "e1rmKg"):
                self.assertIsNone(cardio_summary[key])
            cardio_history = get("测试跑步")["rows"][0]["sets"]
            self.assertEqual(cardio_history[0]["durationMinutes"], 20)
            self.assertIsNone(cardio_history[1]["durationMinutes"])
            empty = get("测试空动作", view="stats")
            self.assertEqual(empty["points"], [])
            self.assertIsNone(empty["summary"]["volumeKg"])
            first = get("测试分页")
            second = get("测试分页", page="2")
            self.assertEqual((first["total"], first["pages"], len(first["rows"])), (16, 2, 15))
            self.assertEqual(second["rows"][0]["date"], "2026-02-01")
            self.assertEqual(get("测试分页", page="99")["page"], 2)
