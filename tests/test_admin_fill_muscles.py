import os, unittest
from uuid import uuid4
from unittest.mock import patch
from fastapi import FastAPI
from fastapi.testclient import TestClient
from psycopg.types.json import Jsonb
from backend import db, muscle_groups, repo
from backend.admin_exercises import router
from backend.auth import require_user

@unittest.skipUnless(os.getenv("ADMIN_EXERCISE_TEST_DATABASE_URL"),"isolated database required")
class FillMuscles(unittest.TestCase):
    def test_locked_fill_only_missing(self):
        self.enterContext(patch.dict(os.environ,{"DATABASE_URL":os.environ["ADMIN_EXERCISE_TEST_DATABASE_URL"]}))
        db.init_db()
        tag=uuid4().hex
        owners=[f"fill-{i}-{tag}" for i in range(3)]
        name="unmapped-"+tag
        with db.connection() as con:
            for owner in owners:
                con.execute("INSERT INTO standalone_user(owner_id,username,display_name,password_hash,role,created_at) VALUES(%s,%s,%s,'disabled','member',0)",(owner,owner,owner))
            public=con.execute("INSERT INTO public_exercise(name,alias,muscle,equipment,met,created_at) VALUES(%s,'','肩','哑铃',4,0) RETURNING id",(name,)).fetchone()["id"]
            exids=[]
            for owner, p, s in zip(owners,[None,Jsonb(["front_delts"]),Jsonb([])],[None,Jsonb([]),Jsonb([])]):
                ex=con.execute("INSERT INTO exercise(owner_id,name,muscle,equipment,met,primary_muscles,secondary_muscles,created_at,public_exercise_id) VALUES(%s,%s,'肩','哑铃',4,%s,%s,0,%s) RETURNING id",(owner,name,p,s,public)).fetchone()["id"]
                exids.append(ex)
                w=con.execute("INSERT INTO workout(owner_id,local_date,title,created_at,updated_at,duration_minutes) VALUES(%s,'2026-12-20','test',0,0,20) RETURNING id",(owner,)).fetchone()["id"]
                con.execute("INSERT INTO workout_set(workout_id,exercise_id,set_index,weight_kg,reps) VALUES(%s,%s,1,12,10)",(w,ex))
            before=con.execute("SELECT * FROM workout_set WHERE exercise_id=ANY(%s) ORDER BY id",(exids,)).fetchall()
        prev_burn=repo.training_burn(owners[0],"2026-12-20")
        prev=muscle_groups.distribution(owners[0],"2026-12-20","2026-12-20")
        self.assertEqual(prev["unmappedSets"],1)
        actor={"owner_id":owners[0],"role":"member","read_only":False}
        app=FastAPI();app.include_router(router);app.dependency_overrides[require_user]=lambda:actor
        with TestClient(app) as client:
            path=f"/api/admin/exercises/{public}/fill-muscles"
            body={"primary_muscles":["side_delts"],"secondary_muscles":["front_delts"]}
            self.assertEqual(client.patch(path,json=body).status_code,403)
            actor["role"]="admin"
            self.assertEqual(client.patch(path,json={**body,"name":"changed"}).status_code,422)
            self.assertEqual(client.patch(path,json={"primary_muscles":[],"secondary_muscles":[]}).status_code,422)
            r=client.patch(path,json=body)
            self.assertEqual(r.status_code,200,r.text)
            self.assertTrue(r.json()["item"]["locked"])
            self.assertEqual(client.patch(path,json=body).status_code,409)
            self.assertEqual(client.patch(f"/api/admin/exercises/{public}",json={"name":"changed"}).status_code,409)
            self.assertEqual(client.delete(f"/api/admin/exercises/{public}").status_code,409)
        after=muscle_groups.distribution(owners[0],"2026-12-20","2026-12-20")
        self.assertEqual(after["unmappedSets"],0);self.assertEqual(after["muscles"]["primary"]["side_delts"],1)
        self.assertEqual(repo.training_burn(owners[0],"2026-12-20"),prev_burn)
        with db.connection() as con:
            self.assertEqual(con.execute("SELECT * FROM workout_set WHERE exercise_id=ANY(%s) ORDER BY id",(exids,)).fetchall(),before)
            rows=con.execute("SELECT primary_muscles,secondary_muscles,name,equipment,met FROM exercise WHERE id=ANY(%s) ORDER BY id",(exids,)).fetchall()
            self.assertEqual([r["primary_muscles"] for r in rows],[["side_delts"],["front_delts"],[]])
            self.assertEqual([r["secondary_muscles"] for r in rows],[["front_delts"],[],[]])
            self.assertTrue(all(r["name"]==name and r["equipment"]=="哑铃" and r["met"]==4 for r in rows))
        # Explicit blank is a definition, not an invitation to fill.
        with TestClient(app) as client:
            with db.connection() as con:
                con.execute("UPDATE public_exercise SET primary_muscles=%s,secondary_muscles=%s WHERE id=%s",(Jsonb([]),Jsonb([]),public))
            self.assertEqual(client.patch(path,json=body).status_code,409)
            # A null annotation with an exact known alias resolves to a built-in definition.
            with db.connection() as con:
                con.execute("UPDATE public_exercise SET primary_muscles=NULL,secondary_muscles=NULL,alias='卧推' WHERE id=%s",(public,))
            self.assertEqual(client.patch(path,json=body).status_code,409)

    def test_patch_muscles_preserves_exact_unrequested_fields(self):
        self.enterContext(patch.dict(os.environ,{"DATABASE_URL":os.environ["ADMIN_EXERCISE_TEST_DATABASE_URL"]}))
        db.init_db()
        tag=uuid4().hex
        owner="unused-"+tag
        name="测试动作（全角）"+tag
        actor={"owner_id":owner,"role":"admin","read_only":False}
        with db.connection() as con:
            con.execute("INSERT INTO standalone_user(owner_id,username,display_name,password_hash,role,created_at) VALUES(%s,%s,%s,'disabled','admin',0)",(owner,owner,owner))
            public=con.execute("INSERT INTO public_exercise(name,alias,muscle,equipment,met,created_at) VALUES(%s,'别名（原样）','肩','器械（原样）',4,0) RETURNING id",(name,)).fetchone()["id"]
            con.execute("INSERT INTO exercise(owner_id,name,alias,muscle,equipment,met,created_at,public_exercise_id) VALUES(%s,%s,'别名（原样）','肩','器械（原样）',4,0,%s)",(owner,name,public))
        app=FastAPI();app.include_router(router);app.dependency_overrides[require_user]=lambda:actor
        with TestClient(app) as client:
            r=client.patch(f"/api/admin/exercises/{public}",json={"primary_muscles":["side_delts"],"secondary_muscles":[]})
            self.assertEqual(r.status_code,200,r.text)
            item=r.json()["item"]
            self.assertEqual((item["name"],item["alias"],item["equipment"],item["met"]),(name,"别名（原样）","器械（原样）",4))
        with db.connection() as con:
            row=con.execute("SELECT name,alias,equipment,met,primary_muscles FROM exercise WHERE public_exercise_id=%s",(public,)).fetchone()
            self.assertEqual((row["name"],row["alias"],row["equipment"],row["met"],row["primary_muscles"]),(name,"别名（原样）","器械（原样）",4,["side_delts"]))
