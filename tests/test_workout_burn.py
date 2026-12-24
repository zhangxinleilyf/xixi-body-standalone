"""Run against an isolated PostgreSQL database with TEST_DATABASE_URL set."""
import os
import unittest
from uuid import uuid4

from backend import db, nutrition, records, repo, workouts
from backend.energy_targets import workout_refill
from backend.store import execute


@unittest.skipUnless(os.getenv("TEST_DATABASE_URL"), "requires isolated PostgreSQL")
class WorkoutBurn(unittest.TestCase):
    def setUp(self):
        url = os.environ["TEST_DATABASE_URL"]
        db.init_db(url)
        conn = self.enterContext(db.connection(url))
        self.enterContext(conn.transaction(force_rollback=True))
        self.owner = uuid4().hex
        self.date = "2026-12-20"
        execute("INSERT INTO body_metric(owner_id,local_date,weight_kg,created_at) VALUES (?,?,80,0)",
                self.owner, self.date)

    def log(self, name, met, minutes, count=1, legacy=False):
        workouts.set_exercise_category(self.owner, {"name": name, "met": met})
        item = {"name": name, "sets": [{"weight": 10, "reps": 10}] * count}
        data = {"date": self.date, "title": "training", "exercises": [item]}
        (data if legacy else item)["durationMinutes"] = minutes
        return records.record(self.owner, "workouts", uuid4().hex, data)[1]["result"]["day"]

    def test_add_exercise_and_set(self):
        for name, met, minutes, count, expected in [
            ("A", 6, 30, 3, 210), ("B", 6, None, 1, 231),
            ("C", 4, None, 1, 244), ("D", 4, 5, 1, 265),
        ]:
            day = self.log(name, met, minutes, count)
            self.assertEqual(day["burn"]["kcal"], expected)
            self.assertEqual(day["workouts"][0]["exercises"][0]["burn"], 210)
            self.assertEqual(day["burn"], workouts.training_burn(self.owner, self.date))
        self.assertEqual(day["burn"]["minutes"], 41)
        target = {"workoutRefill": True, "kcal": 1800}
        self.assertEqual(workout_refill(target, day["burn"], .5)[0], 54.5)
        result = workouts.add_set(self.owner, {"workoutId": day["workouts"][0]["id"],
                                               "name": "A", "weight": 10, "reps": 8})
        self.assertEqual(result["day"]["burn"]["kcal"], 286)
        extra = result["day"]["workouts"][0]["exercises"][0]["sets"][-1]
        restored = workouts.fix_workout_set(self.owner, {"id": extra["id"], "action": "delete"})
        self.assertEqual(restored["day"]["burn"], day["burn"])

    def test_legacy_duration_and_historical_weight(self):
        execute("INSERT INTO body_metric(owner_id,local_date,weight_kg,created_at) VALUES (?,?,100,0)",
                self.owner, "2026-12-21")
        self.log("A", 6, None, legacy=True)
        original = self.log("A", 6, 30, legacy=True)
        self.assertEqual(original["burn"]["minutes"], 30)
        day = self.log("B", 4, 5)
        self.assertEqual(day["burn"]["minutes"], 35)
        self.assertEqual(day["burn"]["kcal"], 231)
        self.assertEqual([e["burn"] for e in day["workouts"][0]["exercises"]], [210, 21])
        self.assertFalse(day["burn"]["estimatedDuration"])
        self.assertEqual(workouts.week_kpi(self.owner, self.date)["avgMinutes"], 35)

    def test_untimed_and_warmup(self):
        data = {"date": self.date, "title": "test", "exercises": [
            {"name": "A", "durationMinutes": None, "sets": [
                {"weight": 10, "reps": 8, "warmup": True}, {"weight": 20, "reps": 8}]}]}
        key = uuid4().hex
        records.record(self.owner, "workouts", key, data)
        self.assertEqual(records.record(self.owner, "workouts", key, data)[0], 200)
        burn = workouts.training_burn(self.owner, self.date)
        self.assertEqual((burn["sets"], burn["minutes"], burn["kcal"]), (1, 3, 17))
        self.assertEqual(workout_refill({"workoutRefill": True, "kcal": 1800}, burn, .5),
                         (8.5, "calculated"))
        for invalid in (0, -1, 601, True, "5"):
            data["exercises"][0]["durationMinutes"] = invalid
            self.assertFalse(records.valid_record("workouts", data))

    def test_cardio_without_weight_and_legacy_note(self):
        self.owner = uuid4().hex
        data = {"date": "2026-12-19", "title": "mixed", "durationMinutes": 30,
                "exercises": [{"name": "bike", "muscle": "有氧",
                               "sets": [{"weight": 0, "reps": 1, "note": "20 min"}]},
                              {"name": "lift", "sets": [{"weight": 10, "reps": 8}]}]}
        day = workouts.log_workout(self.owner, data)["day"]
        self.assertIsNone(day["burn"]["kcal"])
        self.assertEqual(day["burn"]["minutes"], 30)
        self.assertFalse(day["burn"]["estimatedDuration"])
        self.assertTrue(all(e["burn"] is None for e in day["workouts"][0]["exercises"]))
        self.assertIsNone(workouts.training_burn(self.owner, "2026-12-18"))

    def test_refill_independent_of_duration(self):
        target = {"workoutRefill": True, "kcal": 1800}
        repo.set_profile(self.owner, {"sex": "male", "height_cm": 180, "birth_year": 1990})
        for index, minutes in enumerate((None, 5, 30)):
            self.date = f"2026-12-{20 + index}"
            burn = self.log("A", 6, minutes, count=2)["burn"]
            self.assertEqual(burn["minutes"], minutes or 6)
            self.assertEqual(workout_refill(target, burn, .5), (21, "calculated"))
            self.assertEqual(workout_refill(target, burn, .25), (10.5, "calculated"))
            self.assertEqual(workout_refill(target, burn, 0), (0, "disabled"))
            self.assertEqual(workout_refill(dict(target, protected=True), burn, .5), (0, "disabled"))
            summary = nutrition.day_summary(self.owner, self.date)
            self.assertEqual(summary["target"]["added"], 21)
            self.assertAlmostEqual(summary["target"]["kcal"] - summary["baseTarget"]["kcal"], 21, delta=.06)

    def test_heat_plot_with_estimated_training_duration(self):
        self.date = "2026-12-08"
        repo.set_profile(self.owner, {"sex": "male", "height_cm": 180, "birth_year": 1990})
        repo.log_weight(self.owner, "2026-12-07", 70)
        for meal in ("breakfast", "lunch"):
            nutrition.add_meal(self.owner, {"date": self.date, "meal": meal, "items": [
                {"name": "meal", "amount": 100, "unit": "g", "kcal": 600}]})
        self.log("A", 6, None, count=2)
        point = nutrition.daily_series(self.owner, days=2, end=self.date)[-1]
        self.assertEqual(point["weightDate"], "2026-12-07")
        self.assertEqual(point["status"], "estimated")
        self.assertTrue(point["estimatedDuration"])
        self.assertGreater(point["burn"], 0)
        self.assertAlmostEqual(point["diff"], 1200 - point["tdee"], places=1)
        summary = nutrition.day_summary(self.owner, self.date)
        self.assertEqual(summary["balance"]["diff"], point["diff"])
        self.assertTrue(summary["balance"]["estimatedDuration"])
        self.assertEqual(repo.average_balance(self.owner, nutrition.range_totals(
            self.owner, self.date, self.date)), {"value": point["diff"], "days": 1})
        self.assertIsNone(repo.expenditure(self.owner, self.date, 600, 1)["diff"])
        self.assertIsNone(repo.expenditure(self.owner, repo.local_date(), 1200, 2)["diff"])

    def test_heat_plot_before_first_weigh_in(self):
        self.date = "2026-12-08"
        repo.set_profile(self.owner, {"sex": "male", "height_cm": 180, "birth_year": 1990})
        repo.log_weight(self.owner, "2026-12-17", 70)
        repo.log_weight(uuid4().hex, self.date, 95)
        repo.log_body(self.owner, self.date, {"waist": 78})
        for meal in ("breakfast", "lunch"):
            nutrition.add_meal(self.owner, {"date": self.date, "meal": meal, "items": [
                {"name": "meal", "amount": 100, "unit": "g", "kcal": 600}]})
        self.log("A", 6, 20)
        point = nutrition.daily_series(self.owner, end="2026-12-21")[0]
        self.assertEqual(point["date"], self.date)
        self.assertEqual(point["weightDate"], "2026-12-17")
        self.assertEqual(point["burn"], 123)
        self.assertAlmostEqual(point["diff"], 1200 - point["tdee"], places=1)
        self.assertEqual(nutrition.day_summary(self.owner, self.date)["target"]["weight"], 70)
        self.assertIsNone(repo.body_at(self.owner, self.date)["body"]["weight"])
        repo.log_weight(self.owner, "2026-12-01", 75)
        self.assertEqual(repo.energy(self.owner, self.date)["weightDate"], "2026-12-01")
        repo.log_weight(self.owner, self.date, 76)
        self.assertEqual(repo.energy(self.owner, self.date)["weight"], 76)
