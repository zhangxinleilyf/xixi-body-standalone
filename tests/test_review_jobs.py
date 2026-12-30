import os
import json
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
                for owner,goal in zip(owners,("cut","bulk")):
                    conn.execute("INSERT INTO profile(owner_id,goal,updated_at) VALUES(%s,%s,0)",(owner,goal))
                    conn.execute("INSERT INTO diet_target(owner_id,kcal,carbs,protein,fat,updated_at) VALUES(%s,2000,240,125,60,0)",(owner,))
                for owner,day,feeling,label in [(owners[0],"2026-11-04",4,"目标动作"),(owners[0],"2026-11-05",None,"另一次训练"),(owners[0],"2026-11-15",10,"其他周期"),(owners[1],"2026-11-04",10,"其他账号")]:
                    exercise_id=conn.execute("INSERT INTO exercise(owner_id,name,muscle,created_at) VALUES(%s,%s,'背部',0) RETURNING id",(owner,label)).fetchone()["id"]
                    workout_id=conn.execute("INSERT INTO workout(owner_id,local_date,feeling,note,created_at,updated_at,duration_minutes) VALUES(%s,%s,%s,'私人备注',0,0,60) RETURNING id",(owner,day,feeling)).fetchone()["id"]
                    conn.execute("INSERT INTO workout_set(workout_id,exercise_id,set_index,weight_kg,reps,is_warmup,rpe,note) VALUES(%s,%s,0,5,5,1,2,'热身备注'),(%s,%s,1,50,8,0,%s,'正式组备注')",(workout_id,exercise_id,workout_id,exercise_id,8 if feeling is not None else None))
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
            payload=pulled["review"]["payload"]
            context=payload["reviewContext"]
            self.assertEqual(context["goalReference"],{"currentGoal":"cut","historicalGoalVerified":False,"currentSettingsAtPeriodEnd":{"mode":"fixed","kcal":2000,"carbs":240,"protein":125,"fat":60}})
            self.assertEqual(context["intensity"],{"workingSetCount":2,"recordedRpeCount":1,"averageRecordedRpe":8,"recordedRpeAtLeast8Count":1})
            self.assertEqual(context["recoveryEvidence"],{"recordedTrainingDays":2,"maxConsecutiveRecordedTrainingDays":2,"recordedSessionFeelingCount":1,"sleepOrFatigueMeasurement":None})
            self.assertEqual(context["coverage"]["nutritionDays"],1)
            self.assertEqual(context["coverage"]["daysWithAtLeastTwoMainMeals"],0)
            self.assertEqual([x["feeling"] for x in payload["trainingSessions"]],[4,None])
            self.assertNotIn("私人备注",str(payload));self.assertNotIn("正式组备注",str(payload))
            self.assertNotIn("其他账号",str(payload));self.assertNotIn("其他周期",str(payload))
            self.assertEqual(pulled["history"],[])
            post("/reviews/results/"+job["id"],{"content":"复"*12001},bearer,422)
            post("/reviews/results/"+job["id"],{"content":"模型草稿"+"复"*3037},bearer)
            with db.connection() as conn:self.assertEqual(conn.execute("SELECT count(*) AS n FROM assessment WHERE owner_id=%s",(owners[0],)).fetchone()["n"],0)
            self.assertEqual(c.get("/api/desktop/reviews/jobs/"+job["id"],headers=hs[1]).status_code,404)
            long_content="## 复盘"+"复"*3037
            post("/reviews/jobs/"+job["id"]+"/save",{"content":"复"*12001},hs[0],422)
            saved=post("/reviews/jobs/"+job["id"]+"/save",{"content":long_content},hs[0])
            self.assertEqual(saved,post("/reviews/jobs/"+job["id"]+"/save",{"content":"重复提交"},hs[0]))
            next_job=post("/reviews/jobs",{**args,"requestId":uuid4().hex},hs[0])
            self.assertNotEqual(next_job["id"],job["id"])
            post("/reviews/jobs/"+next_job["id"]+"/cancel",{},hs[0])
            with db.connection() as conn:
                rows=conn.execute("SELECT content,range_from,range_to FROM assessment WHERE owner_id=%s",(owners[0],)).fetchall()
                self.assertEqual(rows,[{"content":long_content,"range_from":"2026-11-02","range_to":"2026-11-08"}])
            # A full-length non-BMP Markdown review can exceed the old 64 KiB limit when JSON-escaped.
            content = "## 复盘\n" + "🙂" * 11994
            self.assertEqual(len(content),12000)
            panel="/api/plugins/xixi-body/assessment"
            response=c.post(panel,content=json.dumps({"range":"week","anchor":"2026-11-04","content":content}),
                            headers={**hs[0],"Content-Type":"application/json"})
            self.assertEqual(response.status_code,201,response.text)
            self.assertEqual(c.post(panel,json={"range":"week","anchor":"2026-11-04","content":content+"字"},headers=hs[0]).status_code,422)
            with db.connection() as conn:
                self.assertEqual(conn.execute("SELECT content FROM assessment WHERE owner_id=%s ORDER BY id DESC LIMIT 1",(owners[0],)).fetchone()["content"],content)
    def test_period(self):
        self.assertEqual(review_period("month","2026-11-04"),("2026-11-01","2026-11-30"))
        with self.assertRaises(ValueError):review_period("week","2099-01-01")
