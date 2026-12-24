"""Publishing a personal exercise is explicitly authorized and preserves references."""
import io
import os
import unittest
from unittest.mock import patch
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image

from backend import api, db, repo
from backend.auth import require_user
from backend.personal_catalog_edit import router
from backend.personal_exercise_images import router as images


@unittest.skipUnless(os.getenv("ADMIN_EXERCISE_TEST_DATABASE_URL"),"disposable PostgreSQL required")
class PersonalExercisePublish(unittest.TestCase):
    def account(self,role):
        owner=role+"-"+uuid4().hex
        with db.connection() as conn:
            conn.execute("""INSERT INTO standalone_user(owner_id,username,display_name,password_hash,role,created_at)
                VALUES (%s,%s,%s,'disabled',%s,0)""",(owner,owner,owner,role))
        repo.seed_exercises(owner)
        return owner

    def setUp(self):
        url=os.environ["ADMIN_EXERCISE_TEST_DATABASE_URL"]
        self.enterContext(patch.dict(os.environ,{"DATABASE_URL":url}))
        db.init_db(url)
        self.owner,self.member=self.account("admin"),self.account("member")
        self.actor={"owner_id":self.owner,"role":"admin","read_only":False}
        app=FastAPI()
        app.dependency_overrides[require_user]=lambda:self.actor
        app.include_router(router)
        app.include_router(images)
        app.include_router(api.router)
        self.client=self.enterContext(TestClient(app))
        self.name="publish-"+uuid4().hex
        self.workout=repo.log_workout(self.owner,{"date":"2026-12-24","title":"secret-workout",
            "exercises":[{"name":self.name,"muscle":"肩","equipment":"哑铃","sets":[{"weight":12,"reps":8,"note":"secret-note"}]}]})
        repo.log_body(self.owner,"2026-12-24",{"weight":65})
        with db.connection() as conn:
            self.eid=conn.execute("SELECT id FROM exercise WHERE owner_id=%s AND name=%s",(self.owner,self.name)).fetchone()["id"]
            self.set_before=conn.execute("SELECT * FROM workout_set WHERE workout_id=%s",(self.workout["workoutId"],)).fetchone()
            self.raw=self.picture("white")
            conn.execute("""INSERT INTO personal_exercise_image(owner_id,exercise_id,image_bytes,media_type)
                VALUES (%s,%s,%s,'image/jpeg')""",(self.owner,self.eid,self.raw))
            conn.execute("""INSERT INTO personal_exercise_image_revision(owner_id,exercise_id,image_bytes,media_type)
                VALUES (%s,%s,%s,'image/jpeg')""",(self.owner,self.eid,self.picture("black")))
        self.path=f"/api/personal/catalog/exercise/{self.eid}/publish"

    @staticmethod
    def picture(color):
        output=io.BytesIO()
        Image.new("RGB",(128,128),color).save(output,"JPEG")
        return output.getvalue()

    def preview(self):
        r=self.client.get(self.path)
        self.assertEqual(r.status_code,200,r.text)
        return r.json()

    def body(self,p,confirmed=True):
        return {"name":p["item"]["name"],"confirmed":confirmed,
                "imageDigest":p["imageDigest"],"definitionDigest":p["definitionDigest"]}

    def test_confirmed_publish_is_atomic_and_preserves_history(self):
        p=self.preview()
        self.assertTrue(p["hasImage"])
        self.assertNotIn("owner_id",p["item"])
        self.assertNotIn("secret",str(p))
        self.assertEqual(self.client.post(self.path,json=self.body(p,False)).status_code,422)
        self.actor["role"]="member"
        self.assertEqual(self.client.get(self.path).status_code,403)
        self.assertEqual(self.client.post(self.path,json=self.body(p)).status_code,403)
        self.actor["role"]="admin"
        self.actor["owner_id"]=self.member
        self.assertEqual(self.client.get(self.path).status_code,404)
        self.assertEqual(self.client.post(self.path,json=self.body(p)).status_code,404)
        self.actor["owner_id"]=self.owner
        self.actor["read_only"]=True
        self.assertEqual(self.client.post(self.path,json=self.body(p)).status_code,403)
        self.actor["read_only"]=False
        # A replaced image or edited definition cannot be published from stale preview.
        with db.connection() as conn:
            conn.execute("UPDATE personal_exercise_image SET image_bytes=%s WHERE owner_id=%s AND exercise_id=%s",
                         (self.picture("blue"),self.owner,self.eid))
        self.assertEqual(self.client.post(self.path,json=self.body(p)).status_code,409)
        p=self.preview()
        with db.connection() as conn:
            conn.execute("UPDATE exercise SET alias=%s WHERE owner_id=%s AND id=%s",(self.name+"-alias",self.owner,self.eid))
        self.assertEqual(self.client.post(self.path,json=self.body(p)).status_code,409)
        p=self.preview()
        self.assertEqual(p["item"]["alias"],self.name+"-alias")
        before=repo.workout_day(self.owner,"2026-12-24")
        result=self.client.post(self.path,json=self.body(p))
        self.assertEqual(result.status_code,200,result.text)
        value=result.json()
        pid=value["publicExerciseId"]
        self.assertEqual(value["exerciseId"],self.eid)
        self.assertTrue(value["historyPreserved"])
        self.assertTrue(value["imagePublished"])
        self.assertEqual(before["burn"],repo.workout_day(self.owner,"2026-12-24")["burn"])
        self.assertEqual(self.client.get(p["image"]).status_code,404)
        with db.connection() as conn:
            self.assertEqual(conn.execute("SELECT * FROM workout_set WHERE id=%s",(self.set_before["id"],)).fetchone(),self.set_before)
            self.assertEqual(conn.execute("SELECT public_exercise_id FROM exercise WHERE id=%s",(self.eid,)).fetchone()["public_exercise_id"],pid)
            self.assertEqual(conn.execute("SELECT alias FROM public_exercise WHERE id=%s",(pid,)).fetchone()["alias"],self.name+"-alias")
            self.assertEqual(bytes(conn.execute("SELECT image_bytes FROM public_exercise_image WHERE public_exercise_id=%s",(pid,)).fetchone()["image_bytes"]),self.picture("blue"))
            self.assertEqual(conn.execute("SELECT count(*) n FROM public_exercise_image_revision WHERE public_exercise_id=%s",(pid,)).fetchone()["n"],0)
            self.assertEqual(conn.execute("SELECT count(*) n FROM personal_exercise_image_revision WHERE exercise_id=%s",(self.eid,)).fetchone()["n"],1)
            self.assertEqual(conn.execute("SELECT count(*) n FROM exercise WHERE owner_id=%s AND public_exercise_id=%s",(self.member,pid)).fetchone()["n"],1)
        self.assertEqual(self.client.get(api.PANEL+"/exercises",params={"scope":"personal","q":self.name}).json()["exercises"],[])
        self.actor["owner_id"]=self.member
        self.actor["role"]="member"
        public=self.client.get(api.PANEL+"/exercises",params={"scope":"public","q":self.name}).json()["exercises"][0]
        self.assertEqual(public["public_exercise_id"],pid)
        self.assertTrue(public["image"].startswith("/ui/public-exercise-image/"))
        self.assertEqual(self.client.get(api.PANEL+public["image"]).content,self.picture("blue"))
        self.assertEqual(self.client.get(api.PANEL+"/exercise-history",params={"name":self.name}).json()["total"],0)
        future=self.account("member")
        with db.connection() as conn:
            self.assertEqual(conn.execute("SELECT count(*) n FROM exercise WHERE owner_id=%s AND public_exercise_id=%s",(future,pid)).fetchone()["n"],1)

    def test_conflicting_public_name_refuses_no_merge(self):
        p=self.preview()
        with db.connection() as conn:
            conn.execute("INSERT INTO public_exercise(name,created_at) VALUES (%s,0)",(self.name,))
        result=self.client.post(self.path,json=self.body(p))
        self.assertEqual(result.status_code,409)
        self.assertIn("同名公共动作已存在",result.json()["detail"])
        with db.connection() as conn:
            self.assertIsNone(conn.execute("SELECT public_exercise_id FROM exercise WHERE id=%s",(self.eid,)).fetchone()["public_exercise_id"])
            self.assertEqual(conn.execute("SELECT * FROM workout_set WHERE id=%s",(self.set_before["id"],)).fetchone(),self.set_before)

    def test_other_account_conflict_is_private_and_never_absorbed(self):
        preview=self.preview()
        with db.connection() as conn:
            foreign_id=conn.execute("INSERT INTO exercise(owner_id,name,created_at) VALUES (%s,%s,0) RETURNING id",(self.member,self.name)).fetchone()["id"]
        result=self.client.post(self.path,json=self.body(preview))
        self.assertEqual(result.status_code,409)
        self.assertNotIn(self.member,result.text)
        with db.connection() as conn:
            rows=conn.execute("SELECT id,public_exercise_id FROM exercise WHERE id=ANY(%s)",([self.eid,foreign_id],)).fetchall()
            self.assertTrue(all(r["public_exercise_id"] is None for r in rows))
            self.assertIsNone(conn.execute("SELECT id FROM public_exercise WHERE name=%s",(self.name,)).fetchone())

    def test_no_image_publishes_definition_only(self):
        with db.connection() as conn:
            conn.execute("DELETE FROM personal_exercise_image WHERE owner_id=%s AND exercise_id=%s",(self.owner,self.eid))
        preview=self.preview()
        self.assertFalse(preview["hasImage"])
        self.assertIsNone(preview["image"])
        result=self.client.post(self.path,json=self.body(preview))
        self.assertEqual(result.status_code,200,result.text)
        self.assertFalse(result.json()["imagePublished"])
        with db.connection() as conn:
            self.assertIsNone(conn.execute("SELECT public_exercise_id FROM public_exercise_image WHERE public_exercise_id=%s",(result.json()["publicExerciseId"],)).fetchone())

    def test_archived_alias_to_new_canonical_is_not_a_projection_collision(self):
        with db.connection() as conn:
            foreign=conn.execute("INSERT INTO exercise(owner_id,name,alias,archived,created_at) VALUES (%s,%s,%s,1,0) RETURNING *",(self.member,self.name+'-old',self.name)).fetchone()
        preview=self.preview()
        result=self.client.post(self.path,json=self.body(preview))
        self.assertEqual(result.status_code,200,result.text)
        pid=result.json()["publicExerciseId"]
        with db.connection() as conn:
            from backend import public_exercises
            public_exercises.project(conn,self.member)
            self.assertEqual(conn.execute("SELECT * FROM exercise WHERE id=%s",(foreign['id'],)).fetchone(),foreign)
            public=conn.execute("SELECT id,public_exercise_id FROM exercise WHERE owner_id=%s AND name=%s",(self.member,self.name)).fetchone()
            self.assertEqual(public['public_exercise_id'],pid)
        self.actor['owner_id']=self.member
        self.actor['role']='member'
        self.assertEqual(self.client.get(api.PANEL+'/exercises',params={'scope':'public','q':self.name}).json()['exercises'][0]['public_exercise_id'],pid)

    def test_archived_alias_to_alias_still_rejected(self):
        alias=self.name+'-search-alias'
        with db.connection() as conn:
            conn.execute("UPDATE exercise SET alias=%s WHERE id=%s",(alias,self.eid))
            foreign=conn.execute("INSERT INTO exercise(owner_id,name,alias,archived,created_at) VALUES (%s,%s,%s,1,0) RETURNING *",(self.member,self.name+'-old',alias)).fetchone()
        response=self.client.get(self.path)
        self.assertEqual(response.status_code,409,response.text)
        self.assertIn("别名",response.json()['detail'])
        self.assertNotIn(self.member,response.text)
        with db.connection() as conn:
            self.assertEqual(conn.execute("SELECT * FROM exercise WHERE id=%s",(foreign['id'],)).fetchone(),foreign)
