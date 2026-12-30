"""Member image and review jobs: external gateway mocked, isolated DB."""
import os
import json
import unittest
from io import BytesIO
from uuid import uuid4
from unittest.mock import patch
from PIL import Image
from fastapi import HTTPException
from backend import auth, db, member_ai, member_jobs, ai_gateway
from backend import exercise_image_jobs as images, review_jobs as reviews


@unittest.skipUnless(os.getenv("MEMBER_MEDIA_TEST_DATABASE_URL"), "requires disposable PostgreSQL")
class MemberMedia(unittest.TestCase):
    def setUp(self):
        self.env=patch.dict(os.environ,{"DATABASE_URL":os.environ["MEMBER_MEDIA_TEST_DATABASE_URL"],
                                      "BODY_DESKTOP_RECORDING_ENABLED":"0"})
        self.env.start()
        self.addCleanup(self.env.stop)
        db.init_db()
        member_ai.init_db()
        member_jobs.init_db()
        self.owner,self.other=uuid4().hex,uuid4().hex
        self.user={"owner_id":self.owner,"role":"member"}
        self.foreign={"owner_id":self.other,"role":"member"}
        with db.connection() as conn:
            for owner in (self.owner,self.other):
                auth.insert_account(conn,owner,owner,"Test","disabled","member")
            self.food=conn.execute("""INSERT INTO food(owner_id,name,source,kcal,created_at,updated_at)
                VALUES (%s,%s,'custom',123,0,0) RETURNING id""",(self.owner,"鸡胸肉"+uuid4().hex)).fetchone()["id"]
            for owner,name,date in [(self.owner,"目标食物","2026-11-04"),(self.owner,"其他周期","2026-11-15"),(self.other,"其他账户","2026-11-04")]:
                conn.execute("""INSERT INTO meal_entry(owner_id,local_date,eaten_at,meal,food_name,amount,grams,carbs,protein,fat,kcal,created_at,updated_at)
                    VALUES(%s,%s,0,'lunch',%s,100,100,5,10,5,105,0,0)""",(owner,date,name))
        for name,value in (("get_mode","member"),("assert_member_access",None)):
            p=patch.object(member_ai,name,return_value=value)
            p.start()
            self.addCleanup(p.stop)

    def claim(self, job):
        with db.connection() as conn:
            return conn.execute("UPDATE desktop_message SET status='running' WHERE id=%s RETURNING *",(job["id"],)).fetchone()

    def test_member_food_scoped_publish_and_cancel(self):
        d=images.available_devices("food","personal",self.user)
        self.assertEqual(d["mode"],"member")
        self.assertTrue(d["devices"][0]["online"])
        payload={"deviceId":member_jobs.device_id(self.owner),"foodKey":"personal:"+str(self.food),
                 "description":"白底","scope":"personal","requestId":uuid4().hex}
        with self.assertRaises(HTTPException):
            images.create("food",{**payload,"scope":"public"},self.user)
        job=images.create("food",payload,self.user)
        self.assertTrue(images.create("food",payload,self.user)["replayed"])
        self.assertEqual(job["executionMode"],"member")
        self.assertEqual(job["status"],"pending")
        with self.assertRaises(HTTPException):
            images.preview("food",job["id"],"personal",self.foreign)
        img=Image.new("RGB",(1024,1024),"red")
        output=BytesIO()
        img.save(output,"PNG")
        fake={"bytes":output.getvalue(),"mime":"image/png","provider_id":"mock","model":"test-image"}
        with patch.object(ai_gateway,"generate_image",return_value=fake) as generate:
            images.process_member_job(self.claim(job))
            self.assertEqual(generate.call_args.kwargs["operation_id"],job["id"])
        draft=images.state("food",job["id"],"personal",self.user)
        self.assertEqual(draft["status"],"draft")
        self.assertEqual(draft["model"],"test-image")
        preview=images.preview("food",job["id"],"personal",self.user)
        self.assertLessEqual(len(preview.body),250000)
        self.assertEqual(preview.media_type,"image/jpeg")
        with db.connection() as conn:
            self.assertEqual(conn.execute("SELECT count(*) AS n FROM personal_food_image WHERE owner_id=%s",(self.owner,)).fetchone()["n"],0)
        images.publish("food",job["id"],"personal",self.user)
        with db.connection() as conn:
            self.assertEqual(conn.execute("SELECT count(*) AS n FROM personal_food_image WHERE owner_id=%s",(self.owner,)).fetchone()["n"],1)
        second=images.create("food",{**payload,"requestId":uuid4().hex},self.user)
        def cancel(*args,**kwargs):
            images.cancel("food",second["id"],"personal",self.user)
            return fake
        with patch.object(ai_gateway,"generate_image",side_effect=cancel):
            images.process_member_job(self.claim(second))
        self.assertEqual(images.state("food",second["id"],"personal",self.user)["status"],"cancelled")

    def test_member_review_period_mode_and_save(self):
        virtual=reviews.devices(self.user)["devices"][0]
        args={"deviceId":virtual["id"],"provider":virtual["provider"],"model":virtual["model"],
              "range":"week","anchor":"2026-11-04","requestId":uuid4().hex}
        job=reviews.create(args,self.user)
        self.assertEqual(job["executionMode"],"member")
        with patch.object(member_ai,"get_mode",return_value="codex"),patch.object(ai_gateway,"complete",
                return_value={"content":"模型草稿","provider_id":"mock","model":"test-review"}) as complete:
            reviews.process_member_job(self.claim(job))
            messages=complete.call_args.kwargs["messages"]
            self.assertIn("Markdown",messages[0]["content"])
            self.assertIn("maintain维持、bulk增肌、cut减脂",messages[0]["content"])
            self.assertIn("疲劳未测量时明确未知",messages[0]["content"])
            content=messages[1]["content"]
            context=json.loads(content.split("\n",1)[1])["reviewContext"]
            self.assertIsNone(context["goalReference"]["currentGoal"])
            self.assertIsNone(context["intensity"]["averageRecordedRpe"])
            self.assertEqual(context["intensity"]["recordedRpeCount"],0)
            self.assertIsNone(context["recoveryEvidence"]["sleepOrFatigueMeasurement"])
            self.assertEqual(context["coverage"]["nutritionDays"],1)
            self.assertIn("目标食物",content)
            self.assertNotIn("其他周期",content)
            self.assertNotIn("其他账户",content)
            self.assertIsNone(complete.call_args.kwargs["tools"])
        draft=reviews.state(job["id"],self.user)
        self.assertEqual(draft["status"],"draft")
        self.assertEqual(draft["model"],"test-review")
        self.assertEqual(reviews.create(args,self.user)["id"],job["id"])
        with self.assertRaises(HTTPException):
            reviews.state(job["id"],self.foreign)
        with db.connection() as conn:
            self.assertEqual(conn.execute("SELECT count(*) AS n FROM assessment WHERE owner_id=%s",(self.owner,)).fetchone()["n"],0)
        reviews.save(job["id"],{"content":"手动修改"},self.user)
        with db.connection() as conn:
            row=conn.execute("SELECT model,content FROM assessment WHERE owner_id=%s",(self.owner,)).fetchone()
            self.assertEqual(row,{"model":"member:mock:test-review","content":"手动修改"})

    def test_member_review_overlength_draft_preserved_and_save_validated(self):
        virtual=reviews.devices(self.user)["devices"][0]
        args={"deviceId":virtual["id"],"provider":virtual["provider"],"model":virtual["model"],
              "range":"week","anchor":"2026-11-04","requestId":uuid4().hex}
        job=reviews.create(args,self.user)
        long_content="\u590d\u76d8\u5b8c\u6574\u5185\u5bb9"*550
        with patch.object(ai_gateway,"complete",return_value={"content":long_content,"provider_id":"mock","model":"test-review"}) as complete:
            reviews.process_member_job(self.claim(job))
            self.assertEqual(complete.call_count,1)
        draft=reviews.state(job["id"],self.user)
        self.assertEqual(draft["status"],"draft")
        self.assertEqual(draft["content"],long_content)
        self.assertEqual(reviews.recent("week","2026-11-04",self.user)["job"]["content"],long_content)
        with self.assertRaises(HTTPException) as caught:
            reviews.save(job["id"],{"content":"复"*12001},self.user)
        self.assertEqual(caught.exception.status_code,422)
        with db.connection() as conn:
            self.assertEqual(conn.execute("SELECT count(*) AS n FROM assessment WHERE owner_id=%s",(self.owner,)).fetchone()["n"],0)
        reviews.save(job["id"],{"content":long_content},self.user)
        with db.connection() as conn:
            self.assertEqual(conn.execute("SELECT content FROM assessment WHERE owner_id=%s",(self.owner,)).fetchone()["content"],long_content)

    def test_member_review_failure_survives_reopening(self):
        virtual=reviews.devices(self.user)["devices"][0]
        args={"deviceId":virtual["id"],"provider":virtual["provider"],"model":virtual["model"],
              "range":"week","anchor":"2026-11-04","requestId":uuid4().hex}
        job=reviews.create(args,self.user)
        with patch.object(ai_gateway,"complete",side_effect=HTTPException(502,"provider error")):
            reviews.process_member_job(self.claim(job))
        failed=reviews.recent("week","2026-11-04",self.user)["job"]
        self.assertIsNotNone(failed)
        self.assertEqual(failed["status"],"error")
        self.assertEqual(failed["error"],"provider error")
        self.assertIsNone(reviews.recent("week","2026-11-04",self.foreign)["job"])
        retry=reviews.create({**args,"requestId":uuid4().hex},self.user)
        with patch.object(ai_gateway,"complete",return_value={"content":"new review","provider_id":"mock","model":"test-review"}):
            reviews.process_member_job(self.claim(retry))
        reviews.save(retry["id"],{"content":"new review"},self.user)
        self.assertIsNone(reviews.recent("week","2026-11-04",self.user)["job"])
