"""Real authenticated record-link and per-set delete regression."""
import os,secrets,unittest
from uuid import uuid4
from unittest.mock import patch
from fastapi.testclient import TestClient
from backend import auth,db,api
from backend.main import app

@unittest.skipUnless(os.getenv("EXERCISE_TEST_DATABASE_URL"),"disposable PostgreSQL required")
class RecordCatalogLinks(unittest.TestCase):
    def test_exact_owner_scope_and_archival(self):
        origin="https://catalog-links.example.test"
        env={"DATABASE_URL":os.environ["EXERCISE_TEST_DATABASE_URL"],"BODY_PUBLIC_MODE":"true",
             "BODY_PUBLIC_ORIGIN":origin,"BODY_PASSWORD":"disposable-record-links-password","BODY_TOTP_REQUIRED":"false"}
        with patch.dict(os.environ,env),TestClient(app,base_url=origin) as client:
            a,b=uuid4().hex,uuid4().hex
            headers={}
            with db.connection() as conn:
                for owner in (a,b):
                    auth.insert_account(conn,owner,owner,"Test","disabled","member")
                    token=secrets.token_urlsafe(32)
                    conn.execute("INSERT INTO standalone_session VALUES (%s,%s,0,%s)",(auth.digest(token),owner,auth.now()+60000))
                    headers[owner]={"Origin":origin,"Cookie":f"{auth.cookie_name()}={token}"}
                public_names=list(api.public_food_names().values())
                shared,other_name=public_names[0],public_names[1]
                f=conn.execute("INSERT INTO food(owner_id,name,source,created_at,updated_at) VALUES (%s,%s,'custom',0,0) ON CONFLICT(owner_id,name) DO UPDATE SET source='custom' RETURNING id",(a,shared)).fetchone()["id"]
                def meal(name,id=None):
                    return conn.execute("""INSERT INTO meal_entry(owner_id,local_date,eaten_at,meal,food_id,food_name,amount,grams,carbs,protein,fat,kcal,created_at,updated_at)
                    VALUES (%s,'2026-12-24',0,'lunch',%s,%s,100,100,0,0,0,0,0,0) RETURNING id""",(a,id,name)).fetchone()["id"]
                private_entry=meal(shared,f);ambiguous=meal(shared);unlinked=meal(other_name);missing=meal("绝无对应食物XYZ")
                p=conn.execute("SELECT id,name FROM public_exercise WHERE archived=0 LIMIT 1").fetchone()
                personal=conn.execute("INSERT INTO exercise(owner_id,name,muscle,created_at) VALUES (%s,'本人动作','肩',0) RETURNING id",(a,)).fetchone()["id"]
                public=conn.execute("SELECT id FROM exercise WHERE owner_id=%s AND public_exercise_id=%s",(a,p["id"])).fetchone()["id"]
                w=conn.execute("INSERT INTO workout(owner_id,local_date,title,created_at,updated_at) VALUES (%s,'2026-12-24','测试',0,0) RETURNING id",(a,)).fetchone()["id"]
                def add(ex,index):return conn.execute("INSERT INTO workout_set(workout_id,exercise_id,set_index,reps) VALUES (%s,%s,%s,10) RETURNING id",(w,ex,index)).fetchone()["id"]
                s1,s2,s3=add(personal,1),add(personal,2),add(public,1)
            def call(owner,status,**params):
                res=client.get("/api/plugins/xixi-body/record-catalog-link",params=params,headers=headers[owner])
                self.assertEqual(res.status_code,status,res.text);return res.json()
            x=call(a,200,kind="food",entry=private_entry);self.assertEqual((x["scope"],x["item"]["id"]),("personal",f))
            self.assertEqual(call(a,200,kind="food",entry=unlinked)["scope"],"public")
            call(a,409,kind="food",entry=ambiguous);call(a,404,kind="food",entry=missing);call(b,404,kind="food",entry=private_entry)
            with db.connection() as conn: conn.execute("UPDATE food SET name='本人改名食物' WHERE id=%s",(f,))
            x=call(a,200,kind="food",entry=private_entry);self.assertEqual(x["item"]["name"],"本人改名食物");self.assertTrue(x["renamed"])
            with db.connection() as conn: conn.execute("UPDATE food SET archived=1 WHERE id=%s",(f,))
            call(a,409,kind="food",entry=private_entry)
            self.assertEqual(call(a,200,kind="exercise",workout=w,exercise=personal)["targetId"],personal)
            x=call(a,200,kind="exercise",workout=w,exercise=public);self.assertEqual((x["scope"],x["targetId"]),("public",p["id"]))
            call(b,404,kind="exercise",workout=w,exercise=personal)
            call(a,404,kind="exercise",workout=w+99999999,exercise=personal)
            # Actual exact delete endpoint: one set only, other account denied, workout and siblings retained.
            res=client.request("DELETE",f"/api/plugins/xixi-body/sets/{s1}",headers=headers[b],json={});self.assertNotEqual(res.status_code,200,res.text)
            res=client.request("DELETE",f"/api/plugins/xixi-body/sets/{s1}",headers=headers[a],json={});self.assertEqual(res.status_code,200,res.text)
            with db.connection() as conn:
                ids={r["id"] for r in conn.execute("SELECT id FROM workout_set WHERE workout_id=%s",(w,)).fetchall()}
                self.assertEqual(ids,{s2,s3})
                conn.execute("UPDATE exercise SET archived=1 WHERE id=%s",(personal,))
            call(a,409,kind="exercise",workout=w,exercise=personal)
