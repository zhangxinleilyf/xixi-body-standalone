import os
import unittest
from unittest.mock import patch
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient
from backend import api, db, repo
from backend.auth import require_user
from backend.personal_catalog_edit import router


@unittest.skipUnless(os.getenv("ADMIN_EXERCISE_TEST_DATABASE_URL"),"disposable PostgreSQL required")
class PersonalCatalogEdit(unittest.TestCase):
    def test_edit_archive_history_and_account_boundaries(self):
        url=os.environ["ADMIN_EXERCISE_TEST_DATABASE_URL"]
        self.enterContext(patch.dict(os.environ,{"DATABASE_URL":url}))
        db.init_db(url)
        tag=uuid4().hex
        owner,foreign="owner-"+tag,"foreign-"+tag
        with db.connection() as conn:
            for o in (owner,foreign):
                conn.execute("""INSERT INTO standalone_user(owner_id,username,display_name,password_hash,role,created_at)
                    VALUES (%s,%s,%s,'disabled','member',0)""",(o,o,o))
        repo.seed_exercises(owner)
        repo.seed_exercises(foreign)
        repo.seed_foods(owner)
        actor={"owner_id":owner,"role":"member","read_only":False}
        app=FastAPI()
        app.dependency_overrides[require_user]=lambda:actor
        app.include_router(router)
        app.include_router(api.router)
        with TestClient(app) as c:
            ex=repo.log_workout(owner,{"date":"2026-12-24","title":"personal",
                "exercises":[{"name":"own-"+tag,"muscle":"肩","equipment":"哑铃","sets":[{"weight":10,"reps":12}]}]})
            repo.log_body(owner,"2026-12-24",{"weight":65})
            before=repo.workout_day(owner,"2026-12-24")
            food=c.post(api.PANEL+"/food-library",json={"requestId":tag,"name":"food-"+tag,
                "kcal":100,"carbs":10,"protein":8,"fat":2}).json()["item"]
            repo.add_meal(owner,{"date":"2026-12-24","meal":"lunch","items":[{"foodId":food["id"],"name":food["name"],"grams":100}]})
            with db.connection() as conn:
                exercise=conn.execute("SELECT * FROM exercise WHERE owner_id=%s AND name=%s",(owner,"own-"+tag)).fetchone()
                public=conn.execute("SELECT id FROM exercise WHERE owner_id=%s AND public_exercise_id IS NOT NULL LIMIT 1",(owner,)).fetchone()["id"]
                other=conn.execute("INSERT INTO food(owner_id,name,source,created_at,updated_at) VALUES (%s,%s,'custom',0,0) RETURNING id",(foreign,"food-"+tag)).fetchone()["id"]
                builtin=conn.execute("SELECT id FROM food WHERE owner_id=%s AND source='builtin' LIMIT 1",(owner,)).fetchone()["id"]
                conn.execute("INSERT INTO library_image(owner_id,kind,item_key,jpeg) VALUES (%s,'exercise',%s,%s)",(owner,exercise["name"],b"old"))
            ep="/api/personal/catalog/exercise/"+str(exercise["id"])
            fp="/api/personal/catalog/food/"+str(food["id"])
            self.assertEqual(c.patch("/api/personal/catalog/exercise/"+str(public),json={"name":"x"}).status_code,409)
            self.assertEqual(c.patch("/api/personal/catalog/food/"+str(builtin),json={"name":"x"}).status_code,409)
            self.assertEqual(c.patch("/api/personal/catalog/food/"+str(other),json={"name":"x"}).status_code,404)
            self.assertEqual(c.patch(ep,json={"muscle":"有氧"}).status_code,409)
            self.assertEqual(c.patch(ep,json={"name":"卧推"}).status_code,409)
            self.assertEqual(c.patch(fp,json={"name":"米饭"}).status_code,409)
            self.assertEqual(c.patch(fp,json={"fat":100,"carbs":100}).status_code,422)
            actor["read_only"]=True
            self.assertEqual(c.patch(ep,json={"met":8}).status_code,403)
            actor["read_only"]=False
            update=c.patch(ep,json={"name":"new-"+tag,"met":12,"equipment":"器械","primary_muscles":["side_delts"],"secondary_muscles":[]})
            self.assertEqual(update.status_code,200,update.text)
            self.assertEqual(update.json()["item"]["id"],exercise["id"])
            after=repo.workout_day(owner,"2026-12-24")
            self.assertEqual(before["burn"],after["burn"])
            self.assertEqual(before["volume"],after["volume"])
            future=repo.log_workout(owner,{"date":"2026-12-25","title":"future",
                "exercises":[{"name":"new-"+tag,"sets":[{"weight":10,"reps":12}]}]})
            self.assertGreater(repo.workout_day(owner,"2026-12-25")["burn"]["kcal"],before["burn"]["kcal"])

            with db.connection() as conn:
                s=conn.execute("SELECT exercise_id,historical_met,historical_equipment,weight_kg,reps FROM workout_set WHERE workout_id=%s",(ex["workoutId"],)).fetchone()
                self.assertEqual(s,{"exercise_id":exercise["id"],"historical_met":5.0,"historical_equipment":"哑铃","weight_kg":10.0,"reps":12})
                self.assertIsNotNone(conn.execute("SELECT id FROM library_image WHERE owner_id=%s AND kind='exercise' AND item_key=%s",(owner,"new-"+tag)).fetchone())
            update=c.patch(fp,json={"name":"new-food-"+tag,"kcal":222,"carbs":20,"protein":12,"fat":4})
            self.assertEqual(update.status_code,200,update.text)
            self.assertEqual(update.json()["item"]["id"],food["id"])
            with db.connection() as conn:
                self.assertEqual(conn.execute("SELECT food_id,food_name,kcal,carbs FROM meal_entry WHERE owner_id=%s",(owner,)).fetchone(),
                    {"food_id":food["id"],"food_name":food["name"],"kcal":100.0,"carbs":10.0})
            self.assertEqual(c.post(ep+"/archive",json={"name":exercise["name"]}).status_code,409)
            self.assertEqual(c.post(ep+"/archive",json={"name":"new-"+tag}).status_code,200)
            self.assertEqual(c.post(fp+"/archive",json={"name":"new-food-"+tag}).status_code,200)
            self.assertEqual(c.patch(ep,json={"met":6}).status_code,409)
            self.assertEqual(repo.workout_day(owner,"2026-12-24")["burn"],before["burn"])
