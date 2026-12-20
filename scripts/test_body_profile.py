"""Run with the application image against an isolated PostgreSQL database."""
import unittest
from uuid import uuid4

from backend import db, mcp, repo


class BodyProfileTest(unittest.TestCase):
    def test_profile_and_measurements(self):
        owner = str(uuid4())
        day = repo.local_date()

        def call(tool, scope="read", **args):
            return mcp.run_tool(owner, [scope], {"name": tool, "arguments": args})

        with db.connection() as conn, conn.transaction(force_rollback=True):
            conn.execute("INSERT INTO standalone_user(owner_id,username,display_name,password_hash,role,created_at) "
                         "VALUES (%s,%s,'test','disabled','member',0)", (owner, owner))
            fields = dict(height_cm=171.5, birth_date="1996-02-29", sex="female",
                          goal="bulk", target_weight=62, activity="light")
            self.assertTrue(call("update_body_profile", **fields)["isError"])
            self.assertTrue(call("get_body_profile", "write")["isError"])
            self.assertTrue(call("update_body_profile", "write", **fields)["structuredContent"]["ok"])
            self.assertTrue(call("update_body_profile", "write", goal="cut")["structuredContent"]["ok"])
            for invalid in ({}, {"birth_date": "2025-02-29"}, {"target_weight": -1}, {"goal": "invalid"}):
                self.assertTrue(call("update_body_profile", "write", **invalid)["isError"])
            profile = call("get_body_profile")["structuredContent"]["profile"]
            self.assertEqual(profile, {**fields, "goal": "cut", "birth_year": 1996})
            self.assertIsNone(repo.latest_weight(owner))
            tool = "log_body_metrics"
            first = dict(weight=61, waist=72, body_fat=21, note="test")
            self.assertTrue(call(tool, "write", requestId="a", date=day, **first)["structuredContent"]["ok"])
            girths = dict(chest=88.1, arm=28.2, hip=91.3, thigh=53.4)
            for key, value in girths.items():
                args = {"date": day, "requestId": key, key: value}
                self.assertTrue(call(tool, "write", **args)["structuredContent"]["ok"])
                self.assertTrue(call(tool, "write", **args)["structuredContent"]["replayed"])
            self.assertTrue(call(tool, "write", requestId="bad", date=day, arm=-1)["isError"])
            self.assertEqual(call("get_day", date=day)["structuredContent"]["body"], {**first, **girths})
            series = call("get_body_trend")["structuredContent"]["measurements"]
            history = repo.history(owner, day[:7])
            for key, value in girths.items():
                self.assertEqual(series[0][key], value)
                self.assertEqual(history[0][key], value)
            self.assertIsNone(repo.body_at(str(uuid4()), day)["body"])


if __name__ == "__main__":
    db.init_db()
    unittest.main()
