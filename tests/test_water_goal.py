"""Water goals are account preferences, independent of daily water logs."""
import os
import unittest
from uuid import uuid4

from fastapi import HTTPException
from backend import api, db, repo


@unittest.skipUnless(os.getenv("TEST_DATABASE_URL"), "requires isolated PostgreSQL")
class WaterGoal(unittest.TestCase):
    def setUp(self):
        url = os.environ["TEST_DATABASE_URL"]
        db.init_db(url)
        conn = self.enterContext(db.connection(url))
        self.enterContext(conn.transaction(force_rollback=True))
        self.owner = uuid4().hex

    def test_water_goal_is_independent_of_logs_and_other_preferences(self):
        owner = self.owner
        date = "2026-12-21"
        repo.add_water(owner, {"date": date, "ml": 200})
        self.assertEqual(repo.get_target(owner)["waterGoalMl"], 2000)
        api.target_update(owner, {"refillFraction": .25, "workoutRefill": False})
        saved = api.target_update(owner, {"waterGoalMl": 2350})["target"]
        self.assertEqual(saved["waterGoalMl"], 2350)
        self.assertEqual(saved["refillFraction"], .25)
        self.assertFalse(saved["workoutRefill"])
        api.target_update(owner, {"workoutRefill": True})
        day = repo.day_summary(owner, date)
        self.assertEqual(day["water"], 200)
        self.assertEqual(day["target"]["waterGoalMl"], 2350)
        self.assertEqual(repo.get_target(uuid4().hex)["waterGoalMl"], 2000)
        self.assertEqual(repo.add_water(owner, {"date": date, "ml": 250})["water"], 450)
        repo.add_water(owner, {"date": date, "ml": 300, "mode": "set"})
        self.assertEqual(repo.get_target(owner)["waterGoalMl"], 2350)

    def test_validate_and_reset(self):
        api.target_update(self.owner, {"waterGoalMl": 2500})
        for invalid in (0, -1, 30001, 1.5, "2500", None, True):
            with self.assertRaises(HTTPException) as ctx:
                api.target_update(self.owner, {"waterGoalMl": invalid})
            self.assertEqual(ctx.exception.status_code, 422)
        self.assertEqual(repo.get_target(self.owner)["waterGoalMl"], 2500)
        api.target_update(self.owner, {"waterGoalMl": 2000})
        self.assertEqual(repo.get_target(self.owner)["waterGoalMl"], 2000)
