"""Exercise ordering through authenticated recording and training-log endpoints."""
import os
import secrets
import unittest
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient
from backend import auth, db
from backend.main import app


@unittest.skipUnless(os.getenv("ORDER_TEST_DATABASE_URL"), "requires disposable PostgreSQL")
class WorkoutOrder(unittest.TestCase):
    def test_first_recorded_action_order_across_additions_edits_and_days(self):
        origin = "https://workout-order.example.test"
        panel = "/api/plugins/xixi-body"
        date = "2026-12-26"
        earlier = "2026-12-24"
        env = {
            "DATABASE_URL": os.environ["ORDER_TEST_DATABASE_URL"],
            "BODY_PUBLIC_MODE": "true",
            "BODY_PUBLIC_ORIGIN": origin,
            "BODY_PASSWORD": "disposable-workout-order-password",
            "BODY_TOTP_REQUIRED": "false",
        }
        with patch.dict(os.environ, env), TestClient(app, base_url=origin) as client:
            owner = uuid4().hex
            token = secrets.token_urlsafe(32)
            with db.connection() as conn:
                auth.insert_account(conn, owner, owner, "Test", "disabled", "member")
                conn.execute("INSERT INTO standalone_session VALUES (%s,%s,0,%s)",
                             (auth.digest(token), owner, auth.now() + 60000))
            headers = {"Origin": origin, "Cookie": f"{auth.cookie_name()}={token}"}

            # The names intentionally oppose both lexical and catalog-ID ordering.
            names = ["Z-order", "A-order", "M-order"]
            def record(title, actions, day=date):
                payload = {"date": day, "title": title, "exercises": [
                    {"name": name, "muscle": "背", "equipment": "器械", "sets": [
                        {"weight": weight, "reps": 8} for weight in weights]}
                    for name, weights in actions]}
                response = client.post("/api/v1/workouts", json=payload,
                                       headers={**headers, "Idempotency-Key": uuid4().hex})
                self.assertEqual(response.status_code, 201, response.text)
                return response.json()["result"]

            def read(day=date):
                response = client.get(panel + "/workout", params={"date": day}, headers=headers)
                self.assertEqual(response.status_code, 200, response.text)
                return response.json()["workout"]["workouts"]

            def displayed(workout):
                return [ex["name"] for ex in workout["exercises"]]

            # First appearance order, within one AI/batch submission and later
            # single-action manual submissions, governs the display.
            first = record("日常训练", [(names[0], [10, 20]), (names[1], [30])])
            workout = first["workoutId"]
            self.assertEqual(displayed(first["day"]["workouts"][0]), names[:2])
            self.assertEqual(displayed(record("日常训练", [(names[2], [40])])["day"]["workouts"][0]), names)
            result = record("日常训练", [(names[0], [50])])
            self.assertEqual(result["workoutId"], workout)
            ordered = read()[0]
            self.assertEqual(displayed(ordered), names)
            first_action = ordered["exercises"][0]
            self.assertEqual([entry["weight_kg"] for entry in first_action["sets"]], [10, 20, 50])
            self.assertEqual([entry["set_index"] for entry in first_action["sets"]], [1, 2, 3])
            first_id = first_action["sets"][0]["id"]
            second_id = first_action["sets"][1]["id"]

            # A manual add-one-set uses the same recording order and appends to
            # the existing action; edits keep its existing set identity.
            response = client.post(panel + "/sets", headers=headers, json={
                "workoutId": workout, "name": names[1], "weight": 60, "reps": 9})
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(displayed(read()[0]), names)
            response = client.patch(panel + f"/sets/{second_id}", headers=headers, json={"weight": 25})
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual([entry["weight_kg"] for entry in read()[0]["exercises"][0]["sets"]], [10, 25, 50])
            response = client.request("DELETE", panel + f"/sets/{first_id}", headers=headers, json={})
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(displayed(read()[0]), names)

            # A separately named training and a backdated entry each retain their
            # own action sequence without rearranging other workouts/days.
            second = record("额外训练", [(names[2], [5]), (names[0], [6])])
            record("日常训练", [(names[1], [8]), (names[0], [9])], earlier)
            history = read()
            self.assertEqual([w["id"] for w in history], [workout, second["workoutId"]])
            self.assertEqual(displayed(history[0]), names)
            self.assertEqual(displayed(history[1]), [names[2], names[0]])
            self.assertEqual(displayed(read(earlier)[0]), [names[1], names[0]])

            # Simulate old imported duplicate set indices; id resolves ties
            # without rewriting the stored historical values on read.
            with db.connection() as conn:
                sets = history[0]["exercises"][0]["sets"]
                conn.execute("UPDATE workout_set SET set_index=2 WHERE id=%s", (sets[-1]["id"],))
                before = conn.execute("SELECT * FROM workout_set WHERE workout_id=%s ORDER BY id", (workout,)).fetchall()
            history = read()
            self.assertEqual(displayed(history[0]), names)
            self.assertEqual([s["id"] for s in history[0]["exercises"][0]["sets"]], [s["id"] for s in sets])
            with db.connection() as conn:
                self.assertEqual(conn.execute("SELECT * FROM workout_set WHERE workout_id=%s ORDER BY id", (workout,)).fetchall(), before)

            # Removing a complete action and recording it anew makes it the
            # latest action, not the old position nor the alphabetic position.
            exercise_id = history[0]["exercises"][0]["exercise_id"]
            response = client.request("DELETE", panel + f"/workouts/{workout}/exercises/{exercise_id}", headers=headers, json={})
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(displayed(read()[0]), names[1:])
            record("日常训练", [(names[0], [70])])
            self.assertEqual(displayed(read()[0]), [names[1], names[2], names[0]])
            self.assertEqual(displayed(read()[1]), [names[2], names[0]])
            self.assertEqual(displayed(read(earlier)[0]), [names[1], names[0]])
