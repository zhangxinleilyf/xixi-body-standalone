import base64
import io
import os
import sys
import types
import unittest
from unittest.mock import patch
from PIL import Image
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from backend import db, auth, feedback, deploy

class AnalysisTests(unittest.TestCase):
    def test_invalid(self):
        for result in ("", "[]", '{"issues":[]}', '{"issues":[{"title":"a"}]}'):
            with self.assertRaises(ValueError):
                feedback._parse_analysis(result)

class FeedbackTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not os.environ.get("FEEDBACK_TEST_DATABASE_URL"):
            raise unittest.SkipTest("disposable PostgreSQL required")
        cls.env=patch.dict(os.environ,{"DATABASE_URL":os.environ["FEEDBACK_TEST_DATABASE_URL"]})
        cls.env.start()
        db.init_db()
        deploy.init_deploy_db()
        feedback.init_db()

    @classmethod
    def tearDownClass(cls):
        cls.env.stop()

    def setUp(self):
        with db.connection() as c:
            c.execute("TRUNCATE feedback_issue_event,feedback_issue,feedback_revision_attachment,feedback_attachment,feedback_revision,feedback_entry,feedback_deployment RESTART IDENTITY")
            for owner,role in (("fb-test-owner","member"),("fb-test-other","member"),("fb-test-admin","admin")):
                c.execute("""INSERT INTO standalone_user(owner_id,username,display_name,password_hash,role,created_at)
                    VALUES(%s,%s,%s,'irrelevant',%s,0) ON CONFLICT (owner_id) DO NOTHING""",(owner,owner,owner,role))
        self.owner="fb-test-owner"
        self.other="fb-test-other"
        self.admin="fb-test-admin"
        self.user={"owner_id":self.owner,"role":"member"}
        app=FastAPI()
        app.dependency_overrides[auth.require_user]=lambda:self.user
        app.include_router(feedback.router)
        self.client=TestClient(app)

    def test_revisions_attachment_permissions_and_private_ai(self):
        buf=io.BytesIO()
        Image.new("RGB",(250,250),"white").save(buf,"PNG")
        img=self.client.post("/api/feedback/uploads",json={"imageBase64":base64.b64encode(buf.getvalue()).decode()}).json()["attachment"]
        url="/"+img["url"]
        self.user["owner_id"]=self.admin
        self.assertEqual(self.client.get(url).status_code,404)
        self.user["owner_id"]=self.owner
        created=self.client.post("/api/feedback",json={"text":"原始内容","attachmentIds":[img["id"]]}).json()["feedback"]
        fid=created["id"]
        self.assertEqual(self.client.get(url).status_code,200)
        self.user["owner_id"]=self.other
        self.assertEqual(self.client.get(url).status_code,404)
        self.assertEqual(self.client.get("/api/feedback/"+fid).status_code,404)
        self.assertEqual(self.client.get("/api/admin/feedback").status_code,403)
        self.assertEqual(self.client.post("/api/feedback",json={"text":"steal","attachmentIds":[img["id"]]}).status_code,404)
        self.user["owner_id"]=self.admin
        self.assertEqual(self.client.get(url).status_code,200)
        self.user["owner_id"]=self.owner

        def stale(owner,**kwargs):
            self.assertEqual(owner,self.owner)
            self.assertTrue(kwargs["system"])
            self.assertIsNone(kwargs["tools"])
            self.assertEqual(kwargs["messages"][1]["content"][0]["text"],"原始内容")
            self.assertIn("data:image/jpeg",kwargs["messages"][1]["content"][1]["image_url"]["url"])
            feedback.edit_feedback(self.owner,fid,"修订原文",[],1)
            return {"content":'{"issues":[{"title":"过期","description":"旧","category":"数据"}]}'}
        fake=types.ModuleType("backend.ai_gateway")
        fake.complete=stale
        with patch.dict(sys.modules,{"backend.ai_gateway":fake}):
            self.assertTrue(feedback.process_one())
        item=self.client.get("/api/feedback/"+fid).json()["feedback"]
        self.assertEqual(item["analysis_status"],"pending")
        self.assertEqual(item["issues"],[])
        self.assertEqual(item["revisions"][1]["text"],"原始内容")
        self.assertEqual(item["revisions"][1]["attachments"][0]["id"],img["id"])
        fake.complete=lambda *_a,**_k:{"content":'{"issues":[{"title":"功能A","description":"问题A","category":"功能"},{"title":"功能B","description":"问题B","category":"界面"}]}'}
        with patch.dict(sys.modules,{"backend.ai_gateway":fake}):
            self.assertTrue(feedback.process_one())
        item=self.client.get("/api/feedback/"+fid).json()["feedback"]
        self.assertEqual(len(item["issues"]),2)
        self.assertEqual(item["analysis_status"],"analyzed")
        self.assertEqual(self.client.patch("/api/feedback/"+fid,json={"text":"late","attachmentIds":[],"expectedRevision":2}).status_code,409)
        issue=item["issues"][0]["id"]
        with self.assertRaises(HTTPException):
            feedback.admin_status(self.owner,issue,"processing","1.2.0",confirm=True)
        with self.assertRaises(HTTPException):
            feedback.admin_status(self.admin,issue,"resolved","1.2.0",confirm=True)
        self.assertEqual(feedback.admin_status(self.admin,issue,"processing","1.2.0",confirm=True)["issue"]["status"],"processing")

        def deploy_tag(tag, action, status, includes=()):
            with db.connection() as c:
                task=c.execute("""INSERT INTO deploy_task(tag,action,status,requested_by,created_at) VALUES(%s,%s,%s,'test',0) RETURNING id""",(tag,action,status)).fetchone()["id"]
                return feedback.record_deployment(c,tag,task,action,included_tags=includes)
        self.assertFalse(deploy_tag("1.2.0","release","failed"))
        self.assertTrue(deploy_tag("1.2.1","release","success"))
        self.assertEqual(self.client.get("/api/feedback/"+fid).json()["feedback"]["issues"][0]["status"],"processing")
        self.assertTrue(deploy_tag("1.2.0","release","success"))
        self.assertEqual(self.client.get("/api/feedback/"+fid).json()["feedback"]["issues"][0]["status"],"resolved")
        self.assertTrue(deploy_tag("1.1.0","rollback","success"))
        self.assertEqual(self.client.get("/api/feedback/"+fid).json()["feedback"]["issues"][0]["status"],"processing")

        self.assertTrue(deploy_tag("1.2.2","release","success",includes=("1.2.0",)))
        self.assertEqual(self.client.get("/api/feedback/"+fid).json()["feedback"]["issues"][0]["status"],"resolved")
        self.user["owner_id"]=self.other
        self.assertEqual(self.client.post("/api/admin/feedback/"+fid+"/issues",json={"title":"extra","description":"desc","category":"other","confirm":True}).status_code,403)
        self.user["owner_id"]=self.admin
        self.assertEqual(self.client.post("/api/admin/feedback/"+fid+"/issues",json={"title":"extra","description":"desc","category":"other","confirm":True}).status_code,200)
        with db.connection() as c:
            c.execute("DELETE FROM standalone_user WHERE owner_id=%s",(self.owner,))
            self.assertEqual(c.execute("SELECT count(*) n FROM feedback_entry WHERE owner_id=%s",(self.owner,)).fetchone()["n"],0)
            self.assertEqual(c.execute("SELECT count(*) n FROM feedback_attachment WHERE owner_id=%s",(self.owner,)).fetchone()["n"],0)

    def test_rate_and_idempotency(self):
        for n in range(5):
            ret=feedback.submit_feedback(self.owner,"one",client_id=f"test{n}")
            self.assertEqual(ret,feedback.submit_feedback(self.owner,"one",client_id=f"test{n}"))
        with self.assertRaises(HTTPException) as caught:
            feedback.submit_feedback(self.owner,"extra")
        self.assertEqual(caught.exception.status_code,429)
        self.assertEqual(feedback.list_feedback(self.owner)["total"],5)
        self.assertEqual(feedback.list_feedback(self.other)["total"],0)

if __name__=="__main__":
    unittest.main()
