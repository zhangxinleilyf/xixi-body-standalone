"""Duplicate release protection, against disposable PostgreSQL only."""
import os
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from backend import auth, db, deploy


@unittest.skipUnless(os.getenv("DEPLOY_TEST_DATABASE_URL"), "disposable PostgreSQL required")
class DuplicateReleaseTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, {
            "DATABASE_URL": os.environ["DEPLOY_TEST_DATABASE_URL"],
            "BODY_DEPLOY_TOKEN": "test-token", "BODY_DEPLOY_USERS": "owner",
        }))
        deploy.init_deploy_db()
        with db.connection() as conn:
            conn.execute("TRUNCATE deploy_task RESTART IDENTITY")
        self.user = {"username": "owner", "read_only": False}
        app = FastAPI()
        app.dependency_overrides[auth.require_user] = lambda: self.user
        app.include_router(deploy.router)
        self.client = self.enterContext(TestClient(app))

    def prior(self, tag, status="success", action="release"):
        with db.connection() as conn:
            conn.execute("""INSERT INTO deploy_task(tag,action,status,requested_by,created_at)
                VALUES(%s,%s,%s,'owner',0)""", (tag, action, status))

    def release(self, tag):
        return self.client.post("/api/deploy/release", json={"tag": tag})

    def test_successful_release_blocks_current_and_historical_tag_even_beyond_recent_history(self):
        self.prior("1.0.0")
        for i in range(1,23):
            self.prior(f"1.0.{i}")
        state = self.client.get("/api/deploy/state").json()
        self.assertEqual(state["currentDeployment"], {"tag": "1.0.22", "action": "release"})
        self.assertIn("1.0.0", state["publishedTags"])
        for tag in ("1.0.22", "1.0.0"):
            result = self.release(tag)
            self.assertEqual(result.status_code,409,result.text)
            self.assertIn("已发布",result.text)
        with db.connection() as conn:
            self.assertEqual(conn.execute("SELECT count(*) AS n FROM deploy_task").fetchone()["n"],23)

    def test_failed_release_can_retry_and_rollback_allows_republishing(self):
        self.prior("1.1.0")
        self.prior("1.2.0")
        self.prior("1.3.0", "failed")
        with db.connection() as conn:
            self.assertEqual(conn.execute("SELECT count(*) AS n FROM deploy_task").fetchone()["n"],3)
        self.assertEqual(self.client.post("/api/deploy/rollback",json={"tag":"1.1.0"}).status_code,200)
        with db.connection() as conn:
            conn.execute("UPDATE deploy_task SET status='success' WHERE status='pending'")
        self.assertEqual(self.release("1.1.0").status_code,409)
        self.assertEqual(self.release("1.2.0").status_code,200)
        with db.connection() as conn:
            conn.execute("UPDATE deploy_task SET status='success' WHERE status='pending'")
        self.assertEqual(self.release("1.3.0").status_code,200)

    def test_concurrent_requests_only_queue_one_task(self):
        barrier=threading.Barrier(2)
        def submit(index):
            barrier.wait()
            try:
                deploy._create_task(f"2.0.{index}",self.user,"release")
                return 200
            except HTTPException as exc:
                return exc.status_code
        with ThreadPoolExecutor(max_workers=2) as executor:
            outcomes=list(executor.map(submit,range(2)))
        self.assertEqual(sorted(outcomes),[200,409])
        with db.connection() as conn:
            self.assertEqual(conn.execute("SELECT count(*) AS n FROM deploy_task").fetchone()["n"],1)