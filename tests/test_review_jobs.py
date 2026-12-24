import os
import secrets
import unittest
from unittest.mock import patch
from uuid import uuid4
from fastapi.testclient import TestClient
from backend import auth, db
from backend.main import app
from backend.review_period import review_period

@unittest.skipUnless(os.getenv("DESKTOP_TEST_DATABASE_URL"),"disposable database only")
class ReviewFlow(unittest.TestCase):
    def test_review(self):
        origin="https://loopbody.example.test"
        env={"DATABASE_URL":os.environ["DESKTOP_TEST_DATABASE_URL"],"BODY_PUBLIC_MODE":"true","BODY_PUBLIC_ORIGIN":origin,
             "BODY_DESKTOP_RECORDING_ENABLED":"1","BODY_PASSWORD":"disposable-review-password"}
        with patch.dict(os.environ,env),TestClient(app,base_url=origin) as c:
            owners=[uuid4().hex,uuid4().hex]
            hs=[]
            with db.connection() as conn:
                for owner in owners:
                    auth.insert_account(conn,owner,owner,"Test","disabled","member")
                    token=secrets.token_urlsafe(32)
                    conn.execute("INSERT INTO standalone_session VALUES(%s,%s,%s,%s)",(auth.digest(token),owner,0,auth.now()+60000))
                    hs.append({"Origin":origin,"Cookie":f"{auth.cookie_name()}={token}"})
                for owner,name,date in [(owners[0],"目标食物","2026-11-04"),(owners[0],"其他周期","2026-11-15"),(owners[1],"其他账号","2026-11-04")]:
                    conn.execute("""INSERT INTO meal_entry(owner_id,local_date,eaten_at,meal,food_name,amount,grams,carbs,protein,fat,kcal,created_at,updated_at)
                    VALUES(%s,%s,0,'lunch',%s,100,100,5,10,5,105,0,0)""",(owner,date,name))
            def post(path,body,h,status=200):
                r=c.post("/api/desktop"+path,json=body,headers=h);self.assertEqual(r.status_code,status,r.text);return r.json()
            d=post("/connect",{"name":"review"},hs[0]); bearer={"Authorization":"Bearer "+d["token"]}
            cap={"reviewSupported":True,"reviewProvider":"official","reviewModel":"fake-model"}
            post("/poll",{},bearer)
            args={"deviceId":d["deviceId"],"provider":"official","model":"fake-model","range":"week","anchor":"2026-11-04","requestId":uuid4().hex}
            post("/reviews/jobs",args,hs[0],409)
            post("/poll",cap,bearer)
            empty={**args,"anchor":"2026-10-01","requestId":uuid4().hex};post("/reviews/jobs",empty,hs[0],422)
            post("/reviews/jobs",args,hs[1],409)
            job=post("/reviews/jobs",args,hs[0]);self.assertEqual(job["range_from"],"2026-11-02");self.assertEqual(job["range_to"],"2026-11-08")
            self.assertEqual(post("/poll",{},bearer)["job"],None)
            pulled=post("/poll",cap,bearer)["job"];self.assertEqual(pulled["id"],job["id"])
            self.assertEqual([x["food_name"] for x in pulled["review"]["payload"]["foodRecords"]],["目标食物"])
            self.assertEqual(pulled["history"],[])
            post("/reviews/results/"+job["id"],{"content":"模型草稿"},bearer)
            with db.connection() as conn:self.assertEqual(conn.execute("SELECT count(*) AS n FROM assessment WHERE owner_id=%s",(owners[0],)).fetchone()["n"],0)
            self.assertEqual(c.get("/api/desktop/reviews/jobs/"+job["id"],headers=hs[1]).status_code,404)
            saved=post("/reviews/jobs/"+job["id"]+"/save",{"content":"手工修改"},hs[0])
            self.assertEqual(saved,post("/reviews/jobs/"+job["id"]+"/save",{"content":"重复提交"},hs[0]))
            next_job=post("/reviews/jobs",{**args,"requestId":uuid4().hex},hs[0])
            self.assertNotEqual(next_job["id"],job["id"])
            post("/reviews/jobs/"+next_job["id"]+"/cancel",{},hs[0])
            with db.connection() as conn:
                rows=conn.execute("SELECT content,range_from,range_to FROM assessment WHERE owner_id=%s",(owners[0],)).fetchall()
                self.assertEqual(rows,[{"content":"手工修改","range_from":"2026-11-02","range_to":"2026-11-08"}])
    def test_period(self):
        self.assertEqual(review_period("month","2026-11-04"),("2026-11-01","2026-11-30"))
        with self.assertRaises(ValueError):review_period("week","2099-01-01")
