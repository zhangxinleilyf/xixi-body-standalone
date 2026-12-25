"""Member AI admin and usage tests. Requires a disposable PostgreSQL database."""
import os
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch
from uuid import uuid4

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from cryptography.fernet import Fernet
from backend import auth, db, member_ai as ai


@unittest.skipUnless(os.getenv("MEMBER_AI_TEST_DATABASE_URL"), "requires disposable PostgreSQL")
class MemberAI(unittest.TestCase):
    def setUp(self):
        self.env = patch.dict(os.environ, {
            "DATABASE_URL": os.environ["MEMBER_AI_TEST_DATABASE_URL"],
            "BODY_MEMBER_AI_KEY": Fernet.generate_key().decode(),
        })
        self.env.start()
        self.addCleanup(self.env.stop)
        db.init_db()
        ai.init_db()
        self.member_id, self.admin_id = uuid4().hex, uuid4().hex
        self.master = {"owner_id": "master", "role": "admin"}
        self.admin = {"owner_id": self.admin_id, "role": "admin"}
        self.member = {"owner_id": self.member_id, "role": "member"}
        with db.connection() as conn:
            for id_, name, role in (("master","body","admin"),(self.member_id,self.member_id,"member"),
                                     (self.admin_id,self.admin_id,"admin")):
                conn.execute("""INSERT INTO standalone_user(owner_id,username,display_name,password_hash,role,created_at)
                    VALUES(%s,%s,%s,'x',%s,0) ON CONFLICT(owner_id) DO NOTHING""",(id_,name,name,role))
            conn.execute("DELETE FROM member_ai_usage")
            conn.execute("DELETE FROM member_ai_provider")
            conn.execute("UPDATE member_ai_routing SET global_order='[]',overrides='{}' WHERE id=1")
        app = FastAPI()
        app.include_router(ai.router)
        self.current = self.member
        app.dependency_overrides[auth.require_user] = lambda: self.current
        self.client = TestClient(app)

    def request(self, method, path, body=None, status=200):
        kwargs = {"json": body} if body is not None else {}
        result = self.client.request(method, "/api/ai"+path, **kwargs)
        self.assertEqual(result.status_code, status, result.text)
        return result.json()

    def grant(self, limits=None):
        self.current = self.master
        self.request("PATCH", "/admin/accounts/"+self.member_id,
                     {"active":True,**({"limits":limits} if limits else {})})
        self.current = self.member
        self.request("PUT", "/mode", {"mode":"member"})

    def provider(self, id_, limits=None, caps=None):
        return self.request("PUT","/admin/providers/"+id_, {
            "vendor":"custom","name":id_,"baseUrl":"https://example.com/v1",
            "apiKey":"secret-xyz", "models":[{"id":"test-model","capabilities":caps or ["text","tools","vision","image"]}],
            "limits": limits or {}})["provider"]

    def test_permission_application_and_secret_isolation(self):
        self.assertEqual(self.request("GET","/status")["mode"],"codex")
        self.request("PUT","/mode",{"mode":"member"},403)
        self.request("GET","/admin/config",status=403)
        self.request("GET","/admin/usage",status=403)
        app = self.request("POST","/apply",{"reason":"test"})["application"]
        duplicate = self.request("POST","/apply",{"reason":"test"})
        self.assertEqual(duplicate["application"]["id"],app["id"])
        self.current=self.admin
        self.request("GET","/admin/usage")
        self.request("GET","/admin/config",status=403)
        self.request("PATCH","/admin/accounts/"+self.member_id,{"active":True},403)
        self.assertEqual(self.request("GET","/status")["pendingApplications"],0)
        self.current=self.master
        self.assertGreaterEqual(self.request("GET","/status")["pendingApplications"],1)
        self.request("POST","/admin/applications/"+app["id"]+"/decision",{"approve":True,"limits":{"calls":2}})
        provider = self.provider("p")
        self.assertNotIn("secret-xyz",str(provider))
        config = self.request("GET","/admin/config")
        self.assertNotIn("secret-xyz",str(config))
        with db.connection() as conn:
            self.assertNotIn(b"secret-xyz",bytes(conn.execute("SELECT key_cipher FROM member_ai_provider WHERE id='p'").fetchone()["key_cipher"]))
        self.request("PUT","/admin/providers/p",{"baseUrl":"https://different.example.com/v1"},422)
        self.request("PUT","/admin/providers/p",{"baseUrl":"https://127.0.0.1/v1","apiKey":"x"},422)
        self.current=self.member
        self.request("PUT","/mode",{"mode":"member"})
        self.assertEqual(ai.candidates(self.member_id,"chat",{"tools"})[0]["apiKey"],"secret-xyz")
        self.current=self.master
        self.request("PATCH","/admin/accounts/"+self.member_id,{"active":False})
        self.assertEqual(ai.get_mode(self.member_id),"member")
        with self.assertRaises(HTTPException) as cm:
            ai.assert_member_access(self.member_id,"chat")
        self.assertEqual(cm.exception.status_code,403)

    def test_two_images_per_account_and_independent_routes(self):
        self.grant()
        self.current=self.master
        self.request("PATCH","/admin/accounts/"+self.member_id,{"active":True,"limits":{"images":3}},422)
        self.provider("text",caps=["text","tools"])
        self.assertTrue(ai.status(self.member_id)["capabilities"]["chat"])
        self.assertFalse(ai.status(self.member_id)["capabilities"]["image"])
        with self.assertRaises(HTTPException) as cm:
            ai.assert_member_access(self.member_id,"image")
        self.assertEqual(cm.exception.status_code,409)
        self.provider("image1",caps=["image"])
        self.provider("image2",caps=["image"])
        self.assertEqual([x["provider_id"] for x in ai.candidates(self.member_id,"chat",{"tools"})],["text"])
        self.assertEqual([x["provider_id"] for x in ai.candidates(self.member_id,"image")],["image1","image2"])
        for pid in ("image1","image2"):
            lease=ai.reserve(self.member_id,"image",pid,"test-model",estimated_images=1)
            ai.settle(lease,success=True,images=1)
        with self.assertRaises(HTTPException) as cm:
            ai.reserve(self.member_id,"image","image2","test-model",estimated_images=1)
        self.assertEqual(cm.exception.status_code,429)
        self.assertEqual(cm.exception.headers["X-AI-Limit"],"account")
        self.assertEqual(ai.status(self.member_id)["entitlement"]["used"]["images"],2)

    def test_atomic_quota_usage_feedback_and_failover(self):
        self.grant({"calls":3,"tokens":2000,"images":1,"concurrency":1})
        self.current=self.master
        self.provider("first",{"calls":1})
        self.provider("second")
        self.assertEqual([x["provider_id"] for x in ai.candidates(self.member_id,"image")],["first","second"])
        def reserve():
            try:
                return ai.reserve(self.member_id,"chat","first","test-model",estimated_tokens=100)
            except HTTPException as exc:
                return exc.status_code
        with ThreadPoolExecutor(max_workers=4) as pool:
            outcomes=list(pool.map(lambda _:reserve(),range(4)))
        leases=[v for v in outcomes if isinstance(v,str)]
        self.assertEqual(len(leases),1)
        self.assertEqual(outcomes.count(429),3)
        ai.settle(leases[0],success=True,input_tokens=21,output_tokens=9,images=0)
        with self.assertRaises(HTTPException) as cm:
            ai.reserve(self.member_id,"chat","first","test-model")
        self.assertEqual(cm.exception.headers["X-AI-Limit"],"provider")
        lease=ai.reserve(self.member_id,"image","second","test-model",estimated_images=1)
        ai.settle(lease,success=True,input_tokens=None,output_tokens=None,images=1)
        self.assertFalse(ai.settle(lease,success=True,input_tokens=99))
        ai.cooldown("first",60,"rate_limit")
        self.assertEqual([x["provider_id"] for x in ai.candidates(self.member_id,"chat")],["second"])
        lease=ai.reserve(self.member_id,"feedback","second","test-model",system=True)
        ai.settle(lease,success=False,input_tokens=8,output_tokens=None,images=0,error="timeout")
        self.current=self.member
        self.assertEqual(self.request("GET","/status")["entitlement"]["used"]["calls"],2)
        self.current=self.admin
        usage=self.request("GET","/admin/usage?ownerId="+self.member_id)["summary"]
        self.assertEqual((usage["calls"],usage["success"],usage["failed"],usage["inputTokens"],usage["outputTokens"],usage["images"],usage["unknownTokens"],usage["systemCalls"]),
                         (3,2,1,29,9,1,2,1))
        self.current=self.master
        self.request("PUT","/admin/routing",{"global":["second","first"],"overrides":{"image":[]}})
        self.assertEqual(ai.candidates(self.member_id,"image"),[])
        # A previously pinned member job may finish after a user selects codex.
        self.current=self.member
        self.request("PUT","/mode",{"mode":"codex"})
        lease=ai.reserve(self.member_id,"chat","second","test-model")
        ai.settle(lease,success=True,input_tokens=0,output_tokens=0,images=0)
        with self.assertRaises(HTTPException):
            ai.assert_member_access(self.member_id,"chat")



    def test_provider_delete_removes_route_but_preserves_usage(self):
        self.grant()
        self.current=self.master
        self.provider("remove")
        self.provider("keep")
        self.request("PUT","/admin/routing",{"global":["remove","keep"],"overrides":{"image":["remove"]}})
        lease=ai.reserve(self.member_id,"chat","remove","test-model",estimated_tokens=100)
        ai.settle(lease,success=True,input_tokens=12,output_tokens=4,images=0)
        self.current=self.member
        self.request("DELETE","/admin/providers/remove",{},403)
        self.current=self.admin
        self.request("DELETE","/admin/providers/remove",{},403)
        self.current=self.master
        self.request("DELETE","/admin/providers/remove",{})
        config=self.request("GET","/admin/config")
        self.assertEqual([p["id"] for p in config["providers"]],["keep"])
        self.assertEqual(config["routing"],{"global":["keep"],"overrides":{"image":[]}})
        self.assertEqual([p["provider_id"] for p in ai.candidates(self.member_id,"chat")],["keep"])
        usage=self.request("GET","/admin/usage?providerId=remove")["summary"]
        self.assertEqual((usage["calls"],usage["inputTokens"],usage["outputTokens"]),(1,12,4))

    def test_explicit_model_probes_accounted_and_permission_checked(self):
        from io import BytesIO
        from PIL import Image
        self.current=self.master
        self.provider("p",{"calls":3})
        path="/admin/providers/p/probe"
        text_result={"kind":"text","content":"Test passed","elapsedMs":125,
                     "usage":{"input_tokens":11,"output_tokens":4}}
        out=BytesIO()
        Image.new("RGB",(100,100),"orange").save(out,format="PNG")
        image_result={"kind":"image","bytes":out.getvalue(),"elapsedMs":300,
                      "usage":{"input_tokens":None,"output_tokens":None}}
        with patch("backend.ai_gateway.test_model",side_effect=[text_result,image_result,
                  HTTPException(429,"limited",headers={"X-AI-Not-Processed":"1","X-AI-Cooldown-Seconds":"60"})]) as mock:
            self.current=self.admin
            self.request("POST",path,{"modelId":"test-model","kind":"text","confirmed":True},403)
            self.current=self.master
            self.request("POST",path,{"modelId":"test-model","kind":"text"},422)
            self.assertEqual(mock.call_count,0)
            response=self.request("POST",path,{"modelId":"test-model","kind":"text","confirmed":True})
            self.assertEqual(response["usage"],{"inputTokens":11,"outputTokens":4,"images":0})
            self.assertEqual(response["content"],"Test passed")
            response=self.request("POST",path,{"modelId":"test-model","kind":"image","confirmed":True})
            self.assertTrue(response["imageUrl"].startswith("data:image/jpeg;base64,"))
            self.assertIsNone(response["usage"]["inputTokens"])
            self.request("POST",path,{"modelId":"test-model","kind":"text","confirmed":True},429)
            self.request("POST",path,{"modelId":"test-model","kind":"text","confirmed":True},429)
            self.assertEqual(mock.call_count,3)
            usage=self.request("GET","/admin/usage?ownerId=master&feature=test")["summary"]
            self.assertEqual((usage["calls"],usage["success"],usage["failed"],usage["images"],usage["unknownTokens"],usage["systemCalls"]),
                             (3,2,1,1,1,3))
            self.assertEqual(self.request("GET","/status")["entitlement"]["used"]["calls"],0)


if __name__ == "__main__":
    unittest.main()
