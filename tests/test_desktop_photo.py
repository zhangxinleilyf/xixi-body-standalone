"""Regression checks for durable, owner-scoped AI record photographs."""
import base64
from io import BytesIO
import os
import secrets
import unittest
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient
from PIL import Image

from backend import auth, db, desktop
from backend.main import app


@unittest.skipUnless(os.getenv("DESKTOP_TEST_DATABASE_URL"), "disposable DESKTOP_TEST_DATABASE_URL required")
class DesktopPhotoTest(unittest.TestCase):
    def test_photo_survives_processing_and_is_private(self):
        origin = "https://loopbody.example.test"
        env = {"DATABASE_URL": os.environ["DESKTOP_TEST_DATABASE_URL"],
               "BODY_PUBLIC_MODE": "true", "BODY_PUBLIC_ORIGIN": origin,
               "BODY_DESKTOP_RECORDING_ENABLED": "1", "BODY_PASSWORD": "disposable-desktop-test-password"}
        with patch.dict(os.environ, env), TestClient(app, base_url=origin) as client:
            owners = [uuid4().hex, uuid4().hex]
            headers = []
            device_id = uuid4().hex
            token = secrets.token_urlsafe(32)
            with db.connection() as conn:
                for owner in owners:
                    auth.insert_account(conn, owner, owner, "Test account", "disabled", "member")
                    cookie = secrets.token_urlsafe(32)
                    conn.execute("INSERT INTO standalone_session VALUES (%s,%s,%s,%s)",
                                 (auth.digest(cookie), owner, 0, auth.now() + 120_000))
                    headers.append({"Origin": origin, "Cookie": f"{auth.cookie_name()}={cookie}"})
                conn.execute("INSERT INTO desktop_device(id,owner_id,name,token_hash,seen_at) VALUES (%s,%s,%s,%s,now())",
                             (device_id, owners[0], "Test device", desktop.digest(token)))
            bearer = {"Authorization": "Bearer " + token}
            def post(path, body, h=headers[0]):
                response = client.post("/api/desktop" + path, json=body, headers=h)
                self.assertEqual(response.status_code, 200, response.text)
                return response.json()
            source = BytesIO()
            Image.new("RGB", (64, 48), (100, 150, 200)).save(source, "PNG")
            data = "data:image/png;base64," + base64.b64encode(source.getvalue()).decode()
            payload = {"deviceId": device_id, "kind": "auto", "autoSave": True, "date": "2026-12-24",
                       "text": "照片和文字", "image": data, "requestId": uuid4().hex}
            job = post("/messages", payload)
            path = "/api/desktop/messages/" + job["id"] + "/photo"
            def assert_photo():
                response = client.get(path, headers=headers[0])
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.headers["content-type"], "image/jpeg")
                self.assertEqual(response.headers["cache-control"], "private, no-store")
                with Image.open(BytesIO(response.content)) as photo:
                    self.assertEqual(photo.size, (64, 48))
                self.assertEqual(client.get(path, headers=headers[1]).status_code, 404)
                client.cookies.clear()
                self.assertEqual(client.get(path, headers={"Cookie": ""}).status_code, 401)
                state = client.get("/api/desktop/state", headers=headers[0]).json()
                row = next(m for m in state["messages"] if m["id"] == job["id"])
                self.assertIs(row["hasImage"], True)
                self.assertNotIn("image", row)
                self.assertNotIn("jpeg", row)
            assert_photo()
            self.assertEqual(post("/messages", payload)["id"], job["id"])
            polled = post("/poll", {}, bearer)["job"]
            self.assertTrue(polled["image"].startswith("data:image/jpeg;base64,"))
            post("/results/" + job["id"], {"reply": "处理完毕", "viaMcp": True}, bearer)
            with db.connection() as conn:
                self.assertIsNone(conn.execute("SELECT image FROM desktop_message WHERE id=%s",
                                               (job["id"],)).fetchone()["image"])
                self.assertEqual(conn.execute("SELECT count(*) AS n FROM desktop_message_photo WHERE message_id=%s",
                                              (job["id"],)).fetchone()["n"], 1)
            assert_photo()
            cancelled = post("/messages", {**payload, "requestId": uuid4().hex})
            post("/messages/" + cancelled["id"] + "/cancel", {})
            self.assertEqual(client.get("/api/desktop/messages/" + cancelled["id"] + "/photo", headers=headers[0]).status_code, 200)
            no_photo = post("/messages", {**payload, "image": None, "requestId": uuid4().hex})
            self.assertEqual(client.get("/api/desktop/messages/" + no_photo["id"] + "/photo", headers=headers[0]).status_code, 404)
