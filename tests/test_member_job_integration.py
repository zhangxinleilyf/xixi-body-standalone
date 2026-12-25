"""End-to-end member chat API, explicit tool writes and deployment callback."""
import os
import json
import secrets
import threading
import unittest
from unittest.mock import patch
from uuid import uuid4
from fastapi.testclient import TestClient
from cryptography.fernet import Fernet
from backend import auth, db, member_ai, member_jobs, ai_gateway, repo, deploy, feedback, mcp
from backend.main import app

@unittest.skipUnless(os.getenv("MEMBER_CHAT_TEST_DATABASE_URL"),"disposable PostgreSQL required")
class MemberChatIntegration(unittest.TestCase):
    def test_member_mode_chat_confirm_and_feedback_deploy(self):
        origin="https://member-loopbody.example.test"
        settings={"DATABASE_URL":os.environ["MEMBER_CHAT_TEST_DATABASE_URL"],"BODY_PUBLIC_MODE":"true",
            "BODY_PUBLIC_ORIGIN":origin,"BODY_DESKTOP_RECORDING_ENABLED":"0","BODY_PASSWORD":"disposable-member-chat-test-password",
            "BODY_MEMBER_AI_KEY":Fernet.generate_key().decode(),"BODY_DEPLOY_TOKEN":"disposable-deploy-token",
            "BODY_DEPLOY_USERS":"body","BODY_TOTP_REQUIRED":"false"}
        with patch.dict(os.environ,settings),patch.object(member_jobs,"start_workers",return_value=(threading.Event(),[])),TestClient(app,base_url=origin) as client:
            owner=uuid4().hex;other=uuid4().hex
            headers={}
            with db.connection() as conn:
                for ident in (owner,other):
                    auth.insert_account(conn,ident,ident,"Test","disabled","member")
                for ident in ("master",owner,other):
                    token=secrets.token_urlsafe(32)
                    conn.execute("INSERT INTO standalone_session VALUES(%s,%s,%s,%s)",(auth.digest(token),ident,0,auth.now()+3600000))
                    headers[ident]={"Origin":origin,"Cookie":f"{auth.cookie_name()}={token}"}
            def call(method,path,actor=owner,body=None,expected=200):
                kw={"headers":headers[actor]}
                if body is not None:kw["json"]=body
                r=client.request(method,path,**kw)
                self.assertEqual(r.status_code,expected,r.text)
                return r.json()
            self.assertTrue(call("GET","/api/auth/session","master")["user"]["isSuperAdmin"])
            self.assertFalse(call("GET","/api/auth/session")["user"]["isSuperAdmin"])
            self.assertEqual(client.get("/api/desktop/state",headers=headers[owner]).status_code,404)
            provider={"vendor":"openai","name":"Mock","baseUrl":"https://api.openai.com/v1",
                    "apiKey":"dummy-test-not-real","enabled":True,
                    "models":[{"id":"mock-chat","capabilities":["text","tools","vision"],"maxOutput":4096,"maxContext":100000,"enabled":True}],
                    "limits":{"calls":None,"tokens":None,"images":None,"period":"month"}}
            call("PUT","/api/ai/admin/providers/mock","master",provider)
            call("PUT","/api/ai/admin/routing","master",{"global":["mock"],"overrides":{}})
            call("PATCH","/api/ai/admin/accounts/"+owner,"master",{"active":True})
            call("PUT","/api/ai/mode",owner,{"mode":"member"})
            state=call("GET","/api/desktop/state")
            self.assertEqual(state["mode"],"member")
            self.assertTrue(state["devices"][0]["online"])
            payload={"deviceId":state["devices"][0]["id"],"kind":"auto","date":"2026-12-25","text":"记录喝水 250 毫升",
                     "autoSave":True,"requestId":uuid4().hex}
            job=call("POST","/api/desktop/messages",owner,payload)
            self.assertEqual(call("POST","/api/desktop/messages",owner,payload)["id"],job["id"])
            first={"content":"","tool_calls":[{"id":"call1","type":"function","function":{"name":"get_day","arguments":json.dumps({"date":"2026-12-25"})}},
                {"id":"call2","type":"function","function":{"name":"log_water","arguments":json.dumps({"date":"2026-12-25","ml":250,"requestId":"generated-by-model"})}}],
                "provider_id":"mock","model":"mock-chat"}
            second={"content":"请确认饮水 250 ml。","tool_calls":[],"provider_id":"mock","model":"mock-chat"}
            with patch.object(ai_gateway,"complete",side_effect=[first,second]) as fake:
                self.assertTrue(member_jobs.process_one())
                self.assertEqual(fake.call_count,2)
                messages=fake.call_args_list[-1].args[2]
                self.assertIn("pendingConfirmation",str(messages))
                self.assertNotIn("dummy-test-not-real",str(messages))
            messages=call("GET","/api/desktop/state")["messages"]
            msg=next(x for x in messages if x["id"]==job["id"])
            self.assertEqual(msg["status"],"draft")
            self.assertEqual(msg["memberActions"][0]["arguments"]["ml"],250)
            self.assertIsNone(msg["draft"])
            self.assertEqual(repo.day_summary(owner,"2026-12-25")["water"],0)
            call("POST","/api/desktop/messages/"+job["id"]+"/member-confirm",other,{"confirmed":True},expected=404)
            call("PUT","/api/ai/mode",owner,{"mode":"codex"})
            call("POST","/api/desktop/messages/"+job["id"]+"/member-confirm",owner,{"confirmed":False},expected=422)
            call("POST","/api/desktop/messages/"+job["id"]+"/member-confirm",owner,{"confirmed":True})
            call("POST","/api/desktop/messages/"+job["id"]+"/member-confirm",owner,{"confirmed":True})
            self.assertEqual(repo.day_summary(owner,"2026-12-25")["water"],250)
            self.assertEqual(repo.day_summary(other,"2026-12-25")["water"],0)
            # Free feedback submission works without a member entitlement.
            result=mcp.run_tool(other,{"read","write"},{"name":"submit_feedback","arguments":{
                "text":"测试反馈原文","requestId":"feedback-"+uuid4().hex}})
            self.assertFalse(result.get("isError"),result)
            self.assertIn("反馈原文",str(result))
            self.assertFalse(mcp.run_tool(other,{"read"},{"name":"list_my_feedback","arguments":{}}).get("isError"))
            self.assertTrue(mcp.run_tool(other,{"read"},{"name":"list_all_feedback","arguments":{}})["isError"])
            # A verified deployment callback, not a truthy string or an unclaimed task.
            with db.connection() as conn:
                task=conn.execute("INSERT INTO deploy_task(tag,status,requested_by,created_at) VALUES('1.1.4','running','body',0) RETURNING id").fetchone()["id"]
            endpoint=f"/api/deploy/agent/{task}/result"
            agent={"Origin":origin,"x-deploy-token":"disposable-deploy-token"}
            self.assertEqual(client.post(endpoint,headers=agent,json={"ok":"false"}).status_code,422)
            self.assertEqual(client.post(endpoint,headers=agent,json={"ok":True}).status_code,200)
            with db.connection() as conn:
                item=conn.execute("SELECT included_tags FROM feedback_deployment WHERE id=1").fetchone()
                self.assertIn("1.1.3",item["included_tags"])
