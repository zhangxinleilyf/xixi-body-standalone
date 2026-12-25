"""Release notes never create deployment tasks and work with legacy agents."""
import os
import unittest
from unittest.mock import patch
from fastapi import FastAPI
from fastapi.testclient import TestClient
from backend import auth, db, deploy, deploy_notes


class MetadataTests(unittest.TestCase):
    def test_annotated_and_lightweight_tags(self):
        sha="a"*40
        commit="b"*40
        with patch.object(deploy_notes,"read_json",side_effect=[
            {"object":{"type":"tag","sha":sha}},
            {"object":{"type":"commit","sha":commit},"message":"新增功能","tagger":{"date":"2026-12-25"}}]) as read:
            note=deploy_notes.fetch("1.1.99")
            self.assertEqual(note["message"],"新增功能")
            self.assertEqual(note["commit"],commit[:12])
            self.assertEqual(read.call_args_list[1].args[0],"/git/tags/"+sha)
        with patch.object(deploy_notes,"read_json",side_effect=[
            {"object":{"type":"commit","sha":commit}},{"message":"修复","committer":{"date":"2026-12-25"}}]):
            self.assertEqual(deploy_notes.fetch("1.1.99")["source"],"commit")
        with patch.object(deploy_notes,"read_json",return_value={"object":{"type":"tag","sha":"../etc"}}):
            with self.assertRaises(ValueError):
                deploy_notes.fetch("1.1.99")


@unittest.skipUnless(os.getenv("DEPLOY_TEST_DATABASE_URL"),"disposable PostgreSQL required")
class DeployNotesTests(unittest.TestCase):
    def test_legacy_agent_notes_cache_and_permissions(self):
        url=os.environ["DEPLOY_TEST_DATABASE_URL"]
        with patch.dict(os.environ,{"DATABASE_URL":url,"BODY_DEPLOY_TOKEN":"test-token","BODY_DEPLOY_USERS":"owner"}):
            deploy.init_deploy_db()
            app=FastAPI()
            user={"username":"owner","read_only":False}
            app.dependency_overrides[auth.require_user]=lambda:user
            app.include_router(deploy.router)
            with TestClient(app) as client:
                headers={"x-deploy-token":"test-token"}
                assert client.post("/api/deploy/agent/tags",headers=headers,json={
                    "tags":["1.1.3","1.9.0","1.10.0","1.1.99","1.0.6","not-tag"]}).status_code==200
                tags=client.get("/api/deploy/tags").json()["tags"]
                self.assertEqual(tags[:2],["1.10.0","1.9.0"])
                path="/api/deploy/tag-notes"
                with patch.object(deploy_notes,"fetch") as fetch:
                    note=client.get(path,params={"tag":"1.1.3"}).json()["note"]
                    self.assertIn("训练日志",note["message"])
                    fetch.assert_not_called()
                user["username"]="member"
                self.assertEqual(client.get(path,params={"tag":"1.1.3"}).status_code,403)
                user["username"]="owner"
                self.assertEqual(client.get(path,params={"tag":"1.1.999"}).status_code,404)
                self.assertEqual(client.get(path,params={"tag":"../bad"}).status_code,422)
                with patch.object(deploy_notes,"fetch",side_effect=OSError("offline")):
                    self.assertTrue(client.get(path,params={"tag":"1.1.99"}).json()["unavailable"])
                demo={"tag":"1.1.99","message":"新增功能","date":"2026-12-25","commit":"a"*12,"source":"tag"}
                with patch.object(deploy_notes,"fetch",return_value=demo) as fetch:
                    self.assertEqual(client.get(path,params={"tag":"1.1.99"}).json()["note"],demo)
                    self.assertEqual(client.get(path,params={"tag":"1.1.99"}).json()["note"],demo)
                    self.assertEqual(fetch.call_count,1)
                self.assertEqual(client.get("/api/deploy/state").json()["tasks"],[])
