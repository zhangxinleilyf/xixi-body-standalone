"""Shared administrator catalogue tests; run only against disposable Postgres."""
import os
import unittest
from unittest.mock import patch
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import db, repo, muscle_groups
from backend.admin_exercises import router
from backend.auth import require_user
from backend.workouts import resolve_exercise, set_exercise_category, delete_exercise


@unittest.skipUnless(os.getenv("ADMIN_EXERCISE_TEST_DATABASE_URL"), "isolated PostgreSQL required")
class AdminExercises(unittest.TestCase):
    def account(self, role):
        owner = role + "-" + uuid4().hex
        with db.connection() as conn:
            conn.execute("""INSERT INTO standalone_user(owner_id,username,display_name,password_hash,role,created_at)
                VALUES (%s,%s,%s,'disabled',%s,0)""", (owner, owner, owner, role))
        return owner

    def setUp(self):
        url = os.environ["ADMIN_EXERCISE_TEST_DATABASE_URL"]
        self.enterContext(patch.dict(os.environ, {"DATABASE_URL": url}))
        db.init_db(url)
        self.owner, self.foreign = self.account("admin"), self.account("member")
        self.actor = {"owner_id": self.owner, "role": "admin", "read_only": False}
        self.prefix = "/api/admin/exercises"
        self.tag = uuid4().hex[:12]
        repo.seed_exercises(self.owner)
        repo.seed_exercises(self.foreign)
        app = FastAPI()
        app.dependency_overrides[require_user] = lambda: self.actor
        app.include_router(router)
        self.client = self.enterContext(TestClient(app))

    def create(self, name, alias="", **other):
        return self.client.post(self.prefix, json={
            "requestId": uuid4().hex, "name": name, "alias": alias,
            "muscle": "肩", "equipment": "哑铃", "met": 5,
            "primary_muscles": ["side_delts"], "secondary_muscles": [], **other})

    def projection(self, owner, pid):
        with db.connection() as conn:
            return conn.execute("SELECT * FROM exercise WHERE owner_id=%s AND public_exercise_id=%s",
                                (owner, pid)).fetchone()

    def test_shared_create_rename_archive_and_future_accounts(self):
        self.actor["role"] = "member"
        self.assertEqual(self.client.get(self.prefix).status_code, 403)
        self.assertEqual(self.create(self.tag).status_code, 403)
        self.actor.update(role="admin", read_only=True)
        self.assertEqual(self.client.get(self.prefix).status_code, 403)
        self.actor["read_only"] = False
        private = "私人" + self.tag
        with db.connection() as conn:
            conn.execute("INSERT INTO exercise(owner_id,name,alias,created_at) VALUES (%s,%s,'',0)",
                         (self.foreign, private))
        self.assertEqual(self.create(private).status_code, 409)
        self.assertEqual(self.create(self.tag, primary_muscles=[]).status_code, 422)
        first = self.create(self.tag, alias="别名" + self.tag)
        self.assertEqual(first.status_code, 200, first.text)
        item = first.json()["item"]
        pid = item["id"]
        self.assertFalse(item["locked"])
        with self.assertRaises(Exception) as error:
            set_exercise_category(self.foreign, {"name": self.tag, "met": 10})
        self.assertEqual(error.exception.status_code,409)
        with self.assertRaises(Exception) as error:
            delete_exercise(self.foreign, self.tag)
        self.assertEqual(error.exception.status_code,409)
        with self.assertRaises(ValueError):
            muscle_groups.update_annotations(self.foreign, self.tag, ["front_delts"], [])

        ids = [self.projection(owner,pid)["id"] for owner in (self.owner,self.foreign)]
        self.assertEqual(self.create("别名" + self.tag).status_code, 409)
        self.assertEqual(self.client.patch(self.prefix + "/" + str(pid), json={"name": private}).status_code, 409)
        second = self.client.patch(self.prefix + "/" + str(pid), json={"name": "新" + self.tag})
        self.assertEqual(second.status_code, 200, second.text)
        repo.seed_exercises(self.owner)
        self.assertEqual([self.projection(owner,pid)["id"] for owner in (self.owner,self.foreign)], ids)
        future = self.account("member")
        repo.seed_exercises(future)
        self.assertEqual(self.projection(future,pid)["name"], "新" + self.tag)
        self.assertEqual(self.client.delete(self.prefix + "/" + str(pid)).status_code, 200)
        repo.seed_exercises(future)
        self.assertEqual(self.projection(future,pid)["archived"], 1)
        self.assertEqual(self.client.get(self.prefix,params={"q":self.tag}).json()["exercises"], [])
        self.assertEqual(self.client.get(self.prefix,params={"q":private}).json()["exercises"], [])
        with self.assertRaises(Exception) as ex:
            resolve_exercise(future,"新" + self.tag)
        self.assertEqual(ex.exception.status_code, 409)

    def test_foreign_history_and_pr_lock_public_metadata(self):
        result = self.create("锁定" + self.tag)
        self.assertEqual(result.status_code, 200, result.text)
        pid = result.json()["item"]["id"]
        row = self.projection(self.foreign,pid)
        with db.connection() as conn:
            wid = conn.execute("""INSERT INTO workout(owner_id,local_date,title,created_at,updated_at)
                VALUES (%s,'2026-12-23','history',0,0) RETURNING id""", (self.foreign,)).fetchone()["id"]
            sid = conn.execute("""INSERT INTO workout_set(workout_id,exercise_id,set_index,weight_kg,reps,rpe,note)
                VALUES (%s,%s,1,12,10,8,'note') RETURNING id""", (wid,row["id"])).fetchone()["id"]
        path = self.prefix + "/" + str(pid)
        self.assertEqual(self.client.patch(path,json={"met":8}).status_code,409)
        self.assertEqual(self.client.delete(path).status_code,409)
        item = self.client.get(self.prefix,params={"q":self.tag}).json()["exercises"][0]
        self.assertTrue(item["locked"])
        self.assertEqual(item["historySets"],1)
        self.assertNotIn("owner_id",item)
        with db.connection() as conn:
            self.assertEqual(conn.execute("SELECT exercise_id,weight_kg,reps,note FROM workout_set WHERE id=%s",(sid,)).fetchone(),
                             {"exercise_id":row["id"], "weight_kg":12.0,"reps":10,"note":"note"})
            conn.execute("DELETE FROM workout_set WHERE id=%s",(sid,))
            conn.execute("""INSERT INTO pr_event(owner_id,exercise_id,kind,value,achieved_on,created_at)
                VALUES (%s,%s,'weight',12,'2026-12-23',0)""",(self.foreign,row["id"]))
        self.assertEqual(self.client.delete(path).status_code,409)
        item = self.client.get(self.prefix,params={"q":self.tag}).json()["exercises"][0]
        self.assertTrue(item["locked"])
        self.assertEqual(item["historySets"],0)

    def test_legacy_projection_links_without_overwriting_history(self):
        owner = self.account("member")
        with db.connection() as conn:
            private = "私人" + self.tag
            legacy = conn.execute("""INSERT INTO exercise(owner_id,name,alias,muscle,equipment,met,created_at)
                VALUES (%s,'卧推','自定义别名','胸','杠铃',7,0) RETURNING id""",(owner,)).fetchone()["id"]
            conn.execute("INSERT INTO exercise(owner_id,name,created_at) VALUES (%s,%s,0)",(owner,private))
            wid=conn.execute("""INSERT INTO workout(owner_id,local_date,title,created_at,updated_at)
                VALUES (%s,'2026-12-23','legacy',0,0) RETURNING id""",(owner,)).fetchone()["id"]
            sid=conn.execute("""INSERT INTO workout_set(workout_id,exercise_id,set_index,weight_kg,reps)
                VALUES (%s,%s,1,90,6) RETURNING id""",(wid,legacy)).fetchone()["id"]
        repo.seed_exercises(owner)
        with db.connection() as conn:
            row=conn.execute("SELECT * FROM exercise WHERE id=%s",(legacy,)).fetchone()
            self.assertEqual(row["met"],7)
            self.assertEqual(row["alias"],"自定义别名")
            self.assertIsNotNone(row["public_exercise_id"])
            self.assertEqual(conn.execute("SELECT exercise_id FROM workout_set WHERE id=%s",(sid,)).fetchone()["exercise_id"],legacy)
            self.assertIsNone(conn.execute("SELECT public_exercise_id FROM exercise WHERE owner_id=%s AND name=%s",(owner,private)).fetchone()["public_exercise_id"])
        pid=row["public_exercise_id"]
        self.assertEqual(self.client.patch(self.prefix+"/"+str(pid),json={"met":8}).status_code,409)
        self.assertEqual(self.client.get(self.prefix,params={"q":private}).json()["exercises"],[])
