"""Verify authenticated muscle annotations and historical aggregation with an isolated DB."""
import os
import secrets
import unittest
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient
from backend import auth, db
from backend.main import app


@unittest.skipUnless(os.getenv("MUSCLE_TEST_DATABASE_URL"), "disposable MUSCLE_TEST_DATABASE_URL required")
class MuscleRoutes(unittest.TestCase):
    def test_annotations_historical_aggregation_and_account_isolation(self):
        origin = "https://muscles.example.test"
        prefix = "/api/plugins/xixi-body"
        env = {"DATABASE_URL": os.environ["MUSCLE_TEST_DATABASE_URL"],
               "BODY_PUBLIC_MODE": "true", "BODY_PUBLIC_ORIGIN": origin,
               "BODY_PASSWORD": "disposable-muscle-test-password",
               "BODY_TOTP_REQUIRED": "false"}
        with patch.dict(os.environ, env), TestClient(app, base_url=origin) as client:
            owners = [uuid4().hex, uuid4().hex]
            name = "测试未知训练动作"
            sessions = {}
            with db.connection() as conn:
                for owner in owners:
                    auth.insert_account(conn, owner, owner, "Test", "disabled", "member")
                    for read_only in (0, 1):
                        token = secrets.token_urlsafe(32)
                        conn.execute("INSERT INTO standalone_session VALUES (%s,%s,%s,%s)",
                                     (auth.digest(token), owner, read_only, auth.now() + 60000))
                        sessions[owner, read_only] = {"Origin": origin, "Cookie": f"{auth.cookie_name()}={token}"}
                exercise_id = conn.execute("INSERT INTO exercise(name,muscle,equipment,owner_id,created_at) VALUES(%s,'肩','哑铃',%s,0) RETURNING id",
                                           (name, owners[0])).fetchone()["id"]
                workout_id = conn.execute("INSERT INTO workout(owner_id,local_date,title,created_at,updated_at) VALUES(%s,'2026-12-22','测试',0,0) RETURNING id",
                                          (owners[0],)).fetchone()["id"]
                for index, warmup in enumerate((0, 0, 1), 1):
                    conn.execute("INSERT INTO workout_set(workout_id,exercise_id,set_index,reps,is_warmup) VALUES(%s,%s,%s,10,%s)",
                                 (workout_id, exercise_id, index, warmup))
            headers = sessions[owners[0], 0]
            dates = {"from": "2026-12-21", "to": "2026-12-23"}
            def dist(h):
                return client.get(prefix + "/muscle-distribution", params=dates, headers=h).json()["distribution"]
            self.assertEqual(dist(headers)["unmappedSets"], 2)
            payload = {"name": name, "primary_muscles": ["side_delts"], "secondary_muscles": ["traps"]}
            self.assertEqual(client.patch(prefix + "/exercise-muscles", json=payload, headers=sessions[owners[0], 1]).status_code, 403)
            self.assertEqual(client.patch(prefix + "/exercise-muscles", json=payload, headers=sessions[owners[1], 0]).status_code, 404)
            bad = {**payload, "secondary_muscles": ["side_delts"]}
            self.assertEqual(client.patch(prefix + "/exercise-muscles", json=bad, headers=headers).status_code, 422)
            self.assertEqual(client.patch(prefix + "/exercise-muscles", json=payload, headers=headers).status_code, 200)
            marked = dist(headers)
            self.assertEqual(marked["muscles"]["primary"]["side_delts"], 2)
            self.assertEqual(marked["muscles"]["secondary"]["traps"], 2)
            self.assertEqual(marked["unmappedSets"], 0)
            self.assertEqual(dist(sessions[owners[1], 0])["sets"], 0)
            library = client.get(prefix + "/exercises", params={"q": name}, headers=headers).json()["exercises"]
            self.assertEqual(library[0]["primary_muscles"], ["side_delts"])
            self.assertEqual(client.get(prefix + "/muscle-distribution", params={"from": "2020-01-01", "to": "2026-12-22"}, headers=headers).status_code, 422)
