import os
import unittest
from uuid import uuid4
from fastapi import HTTPException
from backend import db, mcp, nutrition, workouts
from backend.store import execute, one

@unittest.skipUnless(os.getenv("TEST_DATABASE_URL"), "requires isolated PostgreSQL")
class ReviewRegressions(unittest.TestCase):
    def setUp(self):
        url = os.environ["TEST_DATABASE_URL"]
        db.init_db(url)
        conn = self.enterContext(db.connection(url))
        self.enterContext(conn.transaction(force_rollback=True))
        self.owner = uuid4().hex

    def add_exercise(self, name, alias="", equipment=""):
        return one("""INSERT INTO exercise(owner_id,name,alias,equipment,created_at)
            VALUES (?,?,?,?,0) RETURNING id""", self.owner, name, alias, equipment)["id"]

    def add_food(self):
        return one("""INSERT INTO food(owner_id,name,alias,serving_grams,carbs,protein,fat,kcal,created_at,updated_at)
            VALUES (?, 'Greek yogurt', 'Plain yogurt, cultured milk', 150, 4, 10, 1, 65, 0, 0) RETURNING id""",
            self.owner)["id"]

    def test_historical_bodyweight_and_add_set_use_workout_day(self):
        self.add_exercise("Pull-up", equipment="自重")
        execute("INSERT INTO body_metric(owner_id,local_date,weight_kg,created_at) VALUES (?,?,70,0),(?,?,80,0)",
                self.owner, "2025-01-01", self.owner, "2025-02-01")
        data = {"date":"2025-01-01","title":"past","exercises":[{"name":"Pull-up","sets":[{"weight":0,"reps":10}]}]}
        workout = workouts.log_workout(self.owner,data)["day"]["workouts"][0]
        self.assertEqual(workout["exercises"][0]["sets"][0]["bodyweight_kg"],70)
        result = workouts.add_set(self.owner,{"workoutId":workout["id"],"name":"Pull-up","weight":0,"reps":8})
        self.assertEqual([row["bodyweight_kg"] for row in result["day"]["workouts"][0]["exercises"][0]["sets"]], [70,70])

    def test_exercise_alias_exact_and_no_wildcard(self):
        exercise_id = self.add_exercise("Seated row", "Wide grip row、Machine row")
        self.assertEqual(workouts.resolve_exercise(self.owner,"machine row")["id"],exercise_id)
        self.assertNotEqual(workouts.resolve_exercise(self.owner,"Wide")["id"],exercise_id)
        self.assertNotEqual(workouts.resolve_exercise(self.owner,"%")["id"],exercise_id)

    def test_food_alias_exact_and_no_wildcard(self):
        food_id = self.add_food()
        self.assertEqual(nutrition.resolve_food(self.owner,{"name":"plain yogurt"})["id"],food_id)
        self.assertIsNone(nutrition.resolve_food(self.owner,{"name":"yogurt"}))
        self.assertIsNone(nutrition.resolve_food(self.owner,{"name":"%"}))

    def test_meal_note_patch_never_overwrites_manual_nutrition_or_grams(self):
        food_id = self.add_food()
        result = nutrition.add_meal(self.owner,{"date":"2025-01-01","meal":"breakfast","items":[{
            "name":"Greek yogurt","foodId":food_id,"amount":1,"unit":"serving","grams":125,
            "carbs":20,"protein":30,"fat":15,"kcal":330}]})
        identifier = result["ids"][0]
        nutrition.fix_meal(self.owner,{"id":identifier,"note":"updated"})
        row=one("SELECT * FROM meal_entry WHERE id=?",identifier)
        self.assertEqual((row["grams"],row["carbs"],row["protein"],row["fat"],row["kcal"]),(125,20,30,15,330))
        self.assertEqual(row["note"],"updated")
        nutrition.fix_meal(self.owner,{"id":identifier,"amount":2})
        row=one("SELECT * FROM meal_entry WHERE id=?",identifier)
        self.assertEqual((row["grams"],row["carbs"],row["protein"],row["fat"],row["kcal"]),(250,40,60,30,660))

    def test_ambiguous_alias_does_not_silently_attach_or_create_exercise(self):
        self.add_exercise("Seated row", "shared row")
        self.add_exercise("Low row", "shared row")
        with self.assertRaises(HTTPException) as caught:
            workouts.resolve_exercise(self.owner, "shared row")
        self.assertEqual(caught.exception.status_code, 409)
        count = one("SELECT COUNT(*) AS n FROM exercise WHERE owner_id=?",self.owner)["n"]
        self.assertEqual(count, 2)
        self.assertFalse(workouts.delete_exercise(self.owner, "shared row")["ok"])
        self.assertEqual(one("SELECT COUNT(*) AS n FROM exercise WHERE owner_id=?",self.owner)["n"], 2)

    def test_quantity_only_edit_scales_recorded_macros(self):
        food_id = self.add_food()
        result = nutrition.add_meal(self.owner,{"date":"2025-01-01","meal":"breakfast","items":[{
            "name":"Greek yogurt","foodId":food_id,"amount":100,"unit":"g",
            "carbs":20,"protein":30,"fat":15,"kcal":330}]})
        identifier = result["ids"][0]
        nutrition.fix_meal(self.owner,{"id":identifier,"amount":200})
        row = one("SELECT * FROM meal_entry WHERE id=?",identifier)
        self.assertEqual((row["grams"],row["carbs"],row["protein"],row["fat"],row["kcal"]),(200,40,60,30,660))
        nutrition.fix_meal(self.owner,{"id":identifier,"action":"delete"})
        self.assertFalse(nutrition.fix_meal(self.owner,{"id":identifier,"note":"expired edit"})["ok"])

    def test_mcp_workout_preserves_explicit_duration(self):
        schema = next(t["inputSchema"] for t in mcp.tool_list(["write"]) if t["name"] == "log_workout")
        self.assertIn("durationMinutes",schema["properties"])
        self.assertIn("durationMinutes",schema["$defs"]["Exercise"]["properties"])
        date = "2025-01-01"
        execute("INSERT INTO body_metric(owner_id,local_date,weight_kg,created_at) VALUES (?,?,70,0)", self.owner, date)
        call = lambda name, args: mcp.run_tool(self.owner,{"read","write"},{"name":name,"arguments":args})
        execute("INSERT INTO exercise(owner_id,name,muscle,equipment,created_at) VALUES (?,?,?,?,0)",self.owner,"Incline walk","有氧","跑步机")
        self.add_exercise("Untimed exercise")
        exercise = {"name":"Incline walk","muscle":"有氧","equipment":"跑步机","sets":[{"weight":0,"reps":1}],"durationMinutes":40}
        args = {"date":date,"requestId":"review-duration","title":"Cardio","exercises":[exercise]}
        self.assertFalse(call("log_workout",args).get("isError",False))
        burn = call("get_day",{"date":date})["structuredContent"]["workout"]["burn"]
        self.assertEqual(burn["minutes"],40)
        self.assertFalse(burn["estimatedDuration"])
        # Explicit null isolates a later untimed batch from a legacy session clock.
        later = {**args,"requestId":"review-duration-2","durationMinutes":60,
                 "exercises":[{"name":"Untimed exercise","sets":[{"weight":10,"reps":10}],"durationMinutes":None}]}
        self.assertFalse(call("log_workout",later).get("isError",False))
        burn = call("get_day",{"date":date})["structuredContent"]["workout"]["burn"]
        self.assertEqual(burn["minutes"],43)
        self.assertTrue(burn["estimatedDuration"])
        bad = {**args,"requestId":"review-duration-invalid","exercises":[{**exercise,"durationMinutes":601}]}
        self.assertTrue(call("log_workout",bad)["isError"])

if __name__ == "__main__":
    unittest.main()