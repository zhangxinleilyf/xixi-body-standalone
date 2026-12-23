"""Server clock contract: no PostgreSQL or authentication is required."""
import time
import unittest
from unittest.mock import patch
from urllib.parse import urlsplit

from fastapi.testclient import TestClient

from backend.main import app


class ServerTimeTest(unittest.TestCase):
    def test_time_is_readonly_and_non_cacheable(self):
        origin = "https://loopbody.test"
        with patch.object(app.state, "public_origin", urlsplit(origin), create=True):
            client = TestClient(app, base_url=origin)
            before = time.time_ns() // 1_000_000
            response = client.get("/api/time")
            after = time.time_ns() // 1_000_000
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.headers["cache-control"], "no-store")
            body = response.json()
            self.assertEqual(set(body), {"ok", "epochMs", "timeZone"})
            self.assertIs(body["ok"], True)
            self.assertEqual(body["timeZone"], "Asia/Shanghai")
            self.assertIsInstance(body["epochMs"], int)
            self.assertLessEqual(before, body["epochMs"])
            self.assertLessEqual(body["epochMs"], after)
            self.assertEqual(client.get("/api/time", headers={"Origin": "https://evil.test"}).status_code, 403)
            self.assertEqual(client.post("/api/time", json={}, headers={"Origin": origin}).status_code, 405)


if __name__ == "__main__":
    unittest.main()
