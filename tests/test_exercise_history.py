"""Exercise history calculations and HTTP account isolation against disposable PostgreSQL."""
import os
import secrets
import unittest
from unittest.mock import patch
from uuid import uuid4

from fastapi import HTTPException
from fastapi.testclient import TestClient

from backend import auth, db
from backend.exercise_history import _estimated_1rm, _effective_weight, _group_metrics, _parameters, _parameter_trends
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

    def test_aerobic_parameters_use_only_measured_aggregation_weights(self):
        segment1={"metrics":{"distance_km":0.125,"pace_sec_per_km":420,"speed_kmh":5,"power_watts":100},
                  "durationMinutes":None,"estimated":False}
        segment2={"metrics":{"distance_km":0.375,"pace_sec_per_km":300,"speed_kmh":6,"power_watts":200},
                  "durationMinutes":20,"estimated":True}
        trend=_parameter_trends([segment1,segment2])
        self.assertEqual(trend["distance_km"],0.5)
        self.assertEqual(trend["pace_sec_per_km"],330)
        self.assertNotIn("speed_kmh",trend)
        self.assertNotIn("power_watts",trend)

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
            self.assertEqual(cardio_summary["sessions"],1)
            self.assertEqual(cardio_summary["recordedMinutes"],20)
            self.assertEqual(cardio_summary["estimatedMinutes"],8)
            self.assertEqual(cardio_summary["durationMinutes"],28)
            self.assertIsNone(cardio_summary["netKcal"])
            self.assertEqual(cardio_summary["incompleteEnergySessions"],1)
            for key in ("workingSets","volumeKg","maxWeightKg","e1rmKg"):
                self.assertNotIn(key,cardio_summary)
            cardio_history=get("测试跑步")["rows"][0]
            self.assertEqual(cardio_history["notes"],["20分钟"])
            self.assertEqual(cardio_history["durationMinutes"],28)
            self.assertNotIn("sets",cardio_history)
            # Actual MCP record path writes ACSM snapshot, then the authenticated
            # detail endpoint must expose the persisted grade/speed and retain
            # the same energy even if the body-weight record is changed later.
            from backend import mcp
            with db.connection() as conn:
                conn.execute("INSERT INTO body_metric(owner_id,local_date,weight_kg,created_at) VALUES (%s,'2026-12-24',65.6,0)",(a,))
            with db.connection() as conn:
                conn.execute("INSERT INTO exercise(owner_id,name,muscle,equipment,met,created_at) VALUES (%s,'测试坡走','有氧','跑步机',4,0)",(a,))
            name="爬坡"
            # This user's public NAS includes the newly created action;
            # clean seed does not. Insert a fixture to honor exact-name guard.
            with db.connection() as conn:
                conn.execute("INSERT INTO exercise(owner_id,name,muscle,equipment,created_at) VALUES (%s,%s,'有氧','跑步机',0)",(a,name))
            result=mcp.run_tool(a,["read","write"],{"name":"log_workout","arguments":{"date":"2026-12-24",
                "requestId":uuid4().hex,"title":"有氧","exercises":[{"name":name,"muscle":"有氧","equipment":"跑步机",
                    "durationMinutes":40,"inclinePercent":15,"speedKmh":5.3,"sets":[{"weight":0,"reps":1}]}]}})
            self.assertFalse(result.get("isError"),result)
            record=get(name)["rows"][0]
            self.assertEqual(record["segments"][0]["metrics"],{"incline_percent":15,"speed_kmh":5.3})
            self.assertEqual(record["segments"][0]["durationMinutes"],40)
            self.assertFalse(record["segments"][0]["estimated"])
            self.assertEqual(record["segments"][0]["estimateSource"],"acsm_walk")
            self.assertEqual(record["recordedMinutes"],40)
            self.assertEqual(record["durationMinutes"],40)
            self.assertAlmostEqual(record["netKcal"],428.8,places=1)
            self.assertEqual(record["acsmSessions"],1)
            with db.connection() as conn:
                conn.execute("UPDATE body_metric SET weight_kg=80 WHERE owner_id=%s AND local_date='2026-12-24'",(a,))
                unknown=conn.execute("INSERT INTO workout(owner_id,local_date,title,created_at,updated_at) VALUES (%s,'2026-12-25','无时长',0,0) RETURNING id",(a,)).fetchone()["id"]
                ex=conn.execute("SELECT id FROM exercise WHERE owner_id=%s AND name=%s",(a,name)).fetchone()["id"]
                conn.execute("INSERT INTO workout_set(workout_id,exercise_id,set_index,reps,note) VALUES (%s,%s,1,1,'坡度 12，速度5')",(unknown,ex))
            summary=get(name,view="stats")["summary"]
            self.assertEqual(summary["sessions"],2)
            self.assertEqual(summary["recordedMinutes"],40)
            self.assertEqual(summary["durationMinutes"],40)
            self.assertEqual(summary["netKcal"],record["netKcal"])
            self.assertEqual(summary["incompleteDurationSessions"],1)
            self.assertEqual(summary["incompleteEnergySessions"],1)
            unknown_record=get(name)["rows"][0]
            self.assertEqual(unknown_record["segments"],[])
            self.assertIsNone(unknown_record["durationMinutes"])
            self.assertIsNone(unknown_record["netKcal"])
            self.assertEqual(unknown_record["notes"],["坡度 12，速度5"])
            # Two genuine cycle sessions on one date: summed distance and
            # time-weighted average power, never derive distance from speed.
            cycle="单车"
            for minutes, distance, power in ((10,2.125,100),(20,5.250,160)):
                result=mcp.run_tool(a,["read","write"],{"name":"log_workout","arguments":{"date":"2026-12-24",
                    "requestId":uuid4().hex,"title":"骑行"+str(minutes),"exercises":[{"name":cycle,"durationMinutes":minutes,
                    "cardioMetrics":{"distance_km":distance,"power_watts":power,"cadence_rpm":55},"sets":[{"weight":0,"reps":1}]}]}})
                self.assertFalse(result.get("isError"),result)
            cycle_stats=get(cycle,view="stats")
            self.assertEqual(cycle_stats["summary"]["sessions"],2)
            self.assertEqual(cycle_stats["summary"]["durationMinutes"],30)
            self.assertEqual(cycle_stats["summary"]["parameters"]["distance_km"],7.375)
            self.assertEqual(cycle_stats["summary"]["parameters"]["power_watts"],140)
            self.assertNotIn("speed_kmh",cycle_stats["summary"]["parameters"])
            self.assertEqual(cycle_stats["summary"]["estimateSources"],["acsm_cycle"])
            self.assertEqual(len(cycle_stats["points"]),1)
            self.assertEqual(cycle_stats["points"][0]["parameters"]["power_watts"],140)
            self.assertEqual(get(cycle)["rows"][0]["segments"][0]["metrics"]["power_watts"],160)
            # Without measured cadence ACSM cycle is not applicable.
            result=mcp.run_tool(a,["read","write"],{"name":"log_workout","arguments":{"date":"2026-12-25",
                "requestId":uuid4().hex,"title":"单车无踏频","exercises":[{"name":cycle,"durationMinutes":10,
                "cardioMetrics":{"power_watts":100},"sets":[{"weight":0,"reps":1}]}]}})
            self.assertFalse(result.get("isError"),result)
            fallback=get(cycle)["rows"][0]
            self.assertEqual(fallback["estimateSources"],["compendium:01220"])
            self.assertNotIn("cadence_rpm",fallback["segments"][0]["metrics"])

            empty = get("测试空动作", view="stats")
            self.assertEqual(empty["points"], [])
            self.assertIsNone(empty["summary"]["volumeKg"])
            first = get("测试分页")
            second = get("测试分页", page="2")
            self.assertEqual((first["total"], first["pages"], len(first["rows"])), (16, 2, 15))
            self.assertEqual(second["rows"][0]["date"], "2026-02-01")
            self.assertEqual(get("测试分页", page="99")["page"], 2)
