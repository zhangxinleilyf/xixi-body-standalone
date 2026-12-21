"""Test meal nutrient writes through the MCP dispatcher against disposable PostgreSQL."""
import os
import unittest
from uuid import uuid4

from backend import db, mcp
from backend.store import local_date, execute


@unittest.skipUnless(os.getenv("MCP_TEST_DATABASE_URL"), "requires disposable PostgreSQL")
class MealNutrients(unittest.TestCase):
    def setUp(self):
        url = os.environ["MCP_TEST_DATABASE_URL"]
        db.init_db(url)
        conn = self.enterContext(db.connection(url))
        self.enterContext(conn.transaction(force_rollback=True))
        self.owner = uuid4().hex
        self.day = local_date()
        self.args = {"date": self.day, "meal": "lunch", "requestId": uuid4().hex,
                     "items": [{"name": "Soup", "amount": 200, "unit": "ml", "kcal": 99,
                                "sodium_mg": 430, "sugar_g": 3.2},
                               {"name": "Rice", "amount": 100, "unit": "g", "kcal": 150}]}

    def call(self, name, args, owner=None, scopes=("read", "write")):
        return mcp.run_tool(owner or self.owner, scopes, {"name": name, "arguments": args})

    def test_log_read_and_period(self):
        first = self.call("log_meal", self.args)["structuredContent"]
        again = self.call("log_meal", self.args)["structuredContent"]
        self.assertTrue(again["replayed"])
        day = self.call("get_day", {"date": self.day})["structuredContent"]
        self.assertEqual(day["count"], 2)
        self.assertEqual(day["totals"]["sodium_mg"], 430)
        self.assertEqual(day["meals"]["lunch"]["sugar_g"], 3.2)
        self.assertEqual(first["nutrients"], again["nutrients"])
        self.assertEqual(first["nutrients"][0]["sodium_mg"], 430)
        self.assertIsNone(first["nutrients"][1]["sugar_g"])
        for period in ("week", "month"):
            summary = self.call("get_period_summary", {"range": period})["structuredContent"]
            self.assertEqual(summary["totals"]["sodium_mg"], 430)
            self.assertEqual(summary["totals"]["sugar_g"], 3.2)

    def test_update_is_scoped_and_partial(self):
        self.call("log_meal", self.args)
        def item():
            day = self.call("get_day", {"date": self.day})["structuredContent"]
            return day["meals"]["lunch"]["items"][0]
        before = item()
        update = "update_meal_nutrients"
        args = {"date": self.day, "entryId": before["id"], "sugar_g": 0}
        self.assertNotIn(update, [tool["name"] for tool in mcp.tool_list(["read"])])
        self.assertTrue(self.call(update, args, scopes=["read"])["isError"])
        self.assertTrue(self.call(update, args, owner=uuid4().hex)["isError"])
        for invalid in (dict(args, sugar_g=-1), dict(args, date="2000-01-01"),
                        dict(args, sugar_g=None), dict(args, kcal=123)):
            self.assertTrue(self.call(update, invalid)["isError"])
        self.assertEqual(item(), before)
        for _ in range(2):
            self.assertTrue(self.call(update, args)["structuredContent"]["ok"])
        self.assertEqual(item(), dict(before, sugar_g=0))
        execute("UPDATE meal_entry SET deleted_at=1 WHERE id=?", before["id"])
        self.assertTrue(self.call(update, args)["isError"])
