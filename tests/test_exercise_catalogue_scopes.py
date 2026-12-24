"""Exercise catalogue scopes and trained filters through authenticated HTTP routes."""
import os
import unittest
from unittest.mock import patch
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient
from backend import api, db, repo
from backend.admin_exercises import router as admin_router
from backend.auth import require_user


@unittest.skipUnless(os.getenv("ADMIN_EXERCISE_TEST_DATABASE_URL"), "isolated PostgreSQL required")
class CatalogueScopes(unittest.TestCase):
    def test_account_scope_and_trained(self):
        self.enterContext(patch.dict(os.environ, {"DATABASE_URL": os.environ["ADMIN_EXERCISE_TEST_DATABASE_URL"]}))
        db.init_db()
        tag = uuid4().hex
        owner, foreign = "member-"+tag, "foreign-"+tag
        with db.connection() as conn:
            for o in (owner,foreign):
                conn.execute("""INSERT INTO standalone_user(owner_id,username,display_name,password_hash,role,created_at)
                    VALUES (%s,%s,%s,'disabled','member',0)""",(o,o,o))
        repo.seed_exercises(owner)
        repo.seed_exercises(foreign)
        actor = {"owner_id":owner,"role":"member","read_only":False}
        app=FastAPI()
        app.dependency_overrides[require_user] = lambda: actor
        app.include_router(api.router)
        app.include_router(admin_router)
        with TestClient(app) as client:
            path=api.PANEL+"/exercises"
            private="personal-"+tag
            other="foreign-only-"+tag
            legacy="legacy-import-"+tag
            created=client.post(path,json={"requestId":tag,"name":private,"muscle":"肩",
                "equipment":"dumbbell","primary_muscles":["side_delts"]})
            self.assertEqual(created.status_code,201,created.text)
            with db.connection() as conn:
                conn.execute("INSERT INTO exercise(owner_id,name,created_at) VALUES (%s,%s,0)",(foreign,other))
                conn.execute("INSERT INTO exercise(owner_id,name,reference_imported,created_at) VALUES (%s,%s,1,0)",(owner,legacy))
                pubs=conn.execute("SELECT id,name FROM public_exercise WHERE archived=0 ORDER BY id LIMIT 2").fetchall()
                for o, names in ((owner,[private,pubs[0]["name"]]),(foreign,[pubs[1]["name"]])):
                    wid=conn.execute("""INSERT INTO workout(owner_id,local_date,title,created_at,updated_at)
                        VALUES (%s,'2026-12-24','test',0,0) RETURNING id""",(o,)).fetchone()["id"]
                    for n in names:
                        eid=conn.execute("SELECT id FROM exercise WHERE owner_id=%s AND name=%s",(o,n)).fetchone()["id"]
                        conn.execute("INSERT INTO workout_set(workout_id,exercise_id,set_index,reps) VALUES (%s,%s,1,10)",(wid,eid))
            def names(url,**q):
                result=client.get(url,params=q)
                self.assertEqual(result.status_code,200,result.text)
                return {r["name"] for r in result.json()["exercises"]}
            self.assertIn(private,names(path))
            self.assertIn(pubs[0]["name"],names(path))
            self.assertEqual(names(path,scope="personal"),{private})
            private_id=created.json()["item"]["id"]
            with db.connection() as conn:
                conn.execute("""INSERT INTO personal_exercise_image(owner_id,exercise_id,image_bytes,media_type)
                    VALUES (%s,%s,%s,'image/jpeg')""",(owner,private_id,b"img-fixture"))
            item=client.get(path,params={"scope":"personal"}).json()["exercises"][0]
            self.assertEqual(item["id"],private_id)
            self.assertTrue(item["image"].startswith(f"/api/personal/exercises/{private_id}/image/content?"))
            actor["owner_id"]=foreign
            self.assertNotIn(private,names(path,scope="personal"))
            actor["owner_id"]=owner

            self.assertNotIn(private,names(path,scope="public"))
            self.assertEqual(names(path,scope="personal",trained="true"),{private})
            self.assertEqual(names(path,scope="public",trained="true"),{pubs[0]["name"]})
            self.assertNotIn(other,names(path))
            actor["role"]="admin"
            self.assertEqual(names("/api/admin/exercises",trained="true"),{pubs[0]["name"]})

            actor["role"]="member"
            archive=api.PANEL+"/personal-exercises/archive"
            self.assertEqual(client.post(archive,json={"name":pubs[0]["name"]}).status_code,409)
            self.assertEqual(client.post(archive,json={"name":legacy}).status_code,409)
            self.assertEqual(client.post(archive,json={"name":other}).status_code,404)
            result=client.post(archive,json={"name":private})
            self.assertEqual(result.status_code,200,result.text)
            self.assertTrue(result.json()["archived"])
            self.assertNotIn(private,names(path,scope="personal"))
            self.assertNotIn(private,names(path))
            with db.connection() as conn:
                self.assertEqual(conn.execute("""SELECT COUNT(*) n FROM exercise e JOIN workout_set s ON s.exercise_id=e.id
                    JOIN workout w ON w.id=s.workout_id WHERE e.name=%s AND w.owner_id=%s""",(private,owner)).fetchone()["n"],1)

            food_path=api.PANEL+"/food-library"
            personal_food="personal-food-"+tag
            d={"requestId":"food-"+tag,"name":personal_food,"kcal":99,"carbs":5,"protein":8,"fat":2}
            self.assertEqual(client.post(food_path,json=d).status_code,201)
            # Legacy personal override on an exact shared key must not be
            # promoted to a public entry or hide the canonical public nutrition.
            with db.connection() as conn:
                conn.execute("""INSERT INTO food(owner_id,name,kcal,source,created_at,updated_at)
                    VALUES (%s,'米饭',999,'custom:personal',0,0)""",(owner,))
                conn.execute("""INSERT INTO food(owner_id,name,kcal,source,created_at,updated_at)
                    VALUES (%s,%s,99,'custom',0,0)""",(foreign,"foreign-food-"+tag))
            def foods(scope,q):
                r=client.get(food_path,params={"scope":scope,"q":q})
                self.assertEqual(r.status_code,200,r.text)
                return r.json()["foods"]
            self.assertEqual([f["name"] for f in foods("personal",tag)],[personal_food])
            self.assertEqual(foods("public",personal_food),[])
            own=next(f for f in foods("personal","米饭") if f["name"]=="米饭")
            public=next(f for f in foods("public","米饭") if f["name"]=="米饭")
            self.assertEqual(own["kcal"],999)
            self.assertFalse(own.get("publicFood",False))
            self.assertEqual(public["kcal"],116)
            self.assertTrue(public["publicFood"])
            self.assertTrue(client.get(api.PANEL+"/foods",params={"q":personal_food}).json()["foods"])
