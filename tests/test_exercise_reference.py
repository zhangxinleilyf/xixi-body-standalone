"""Public catalog migration tests; run in a disposable PostgreSQL database."""
import json
import unittest
from uuid import uuid4

from backend import api, db, exercise_reference as reference, muscle_groups, repo
from psycopg.types.json import Jsonb


class ReferenceTests(unittest.TestCase):
    def test_dataset_integrity(self):
        catalog = reference.dataset()
        self.assertEqual(catalog["version"], "v1.1.0")
        rows = catalog["rows"]
        self.assertEqual(len(rows), 887)
        self.assertEqual(len({r["id"] for r in rows}), 887)
        for row in rows:
            self.assertTrue(row["name"] and row["english"])
            self.assertIsInstance(row["instructions"], list)
            self.assertNotIn("images", row)
            self.assertTrue(set(row["primary"] or []) <= muscle_groups.MUSCLE_LABELS.keys())
            self.assertTrue(set(row["secondary"] or []) <= muscle_groups.MUSCLE_LABELS.keys())
            self.assertFalse(set(row["primary"] or []) & set(row["secondary"] or []))
            if row["unmappedPrimary"]:
                self.assertIsNone(row["primary"])

    def test_pure_merge_no_rename_no_fuzzy_duplicates(self):
        entries = [
            {"id":1,"name":"卧推","alias":"平板卧推、杠铃卧推","muscle":"胸","equipment":"杠铃","reference_id":None,"archived":0},
            {"id":2,"name":"窄距卧推","alias":"","muscle":"臂","equipment":"杠铃","reference_id":None,"archived":0},
            {"id":3,"name":"深蹲","alias":"杠铃深蹲","muscle":"腿","equipment":"杠铃","reference_id":None,"archived":1},
            {"id":4,"name":"自编动作","alias":"","muscle":"肩","equipment":"哑铃","reference_id":None,"archived":0},
        ]
        plan = reference.prepare(entries, reference.dataset()["rows"])
        self.assertTrue(any(r["id"]==1 for r in plan["updated"]))
        self.assertTrue(any(r["id"]==2 for r in plan["updated"]))
        updated = {r["id"]:r for r in plan["updated"]}
        self.assertEqual(updated[1]["name"], "卧推")
        self.assertEqual(updated[1]["muscle"], "胸")
        self.assertIn("平板卧推",updated[1]["alias"])
        self.assertNotIn(3,updated)
        self.assertNotIn(4,updated)
        names = {r["name"] for r in plan["added"]}
        self.assertNotIn("卧推",names)
        self.assertNotIn("杠铃卧推",names)
        self.assertNotIn("窄距卧推",names)
        self.assertNotIn("杠铃深蹲",names)
        self.assertEqual(len(names),len(plan["added"]))

    def test_migration_owner_scope_and_idempotence(self):
        owner, other = str(uuid4()), str(uuid4())
        with db.connection() as conn:
            with conn.transaction(force_rollback=True):
                for account in (owner,other):
                    conn.execute("INSERT INTO standalone_user(owner_id,username,display_name,password_hash,role,created_at) VALUES (%s,%s,'test','disabled','member',0)",(account,account))
                old=conn.execute("""INSERT INTO exercise(owner_id,name,alias,muscle,equipment,met,
                  primary_muscles,secondary_muscles,created_at) VALUES (%s,'卧推','杠铃卧推','胸','杠铃',6,%s,%s,1)
                  RETURNING id""",(owner,Jsonb(["chest"]),Jsonb(["triceps"]))).fetchone()["id"]
                workout=conn.execute("INSERT INTO workout(owner_id,local_date,title,created_at,updated_at) VALUES (%s,'2026-12-01','测试',0,0) RETURNING id",(owner,)).fetchone()["id"]
                conn.execute("INSERT INTO workout_set(workout_id,exercise_id,set_index,weight_kg,reps,is_warmup) VALUES (%s,%s,1,100,3,0)",(workout,old))
                before=conn.execute("SELECT * FROM workout_set WHERE workout_id=%s",(workout,)).fetchall()
                conn.execute("INSERT INTO exercise(owner_id,name,alias,muscle,equipment,created_at) VALUES (%s,'自定义动作','独家动作','肩','哑铃',1)",(owner,))
                result=reference.seed(owner)
                self.assertGreater(result["added"],800)
                row=conn.execute("SELECT * FROM exercise WHERE id=%s",(old,)).fetchone()
                self.assertEqual(row["name"],"卧推")
                self.assertEqual(row["met"],6)
                self.assertEqual(row["primary_muscles"],["chest"])
                self.assertTrue(row["reference_id"])
                self.assertIn("杠铃卧推",row["alias"])
                self.assertEqual(before,conn.execute("SELECT * FROM workout_set WHERE workout_id=%s",(workout,)).fetchall())
                self.assertTrue(reference.seed(owner)["skipped"])
                self.assertIsNone(reference.detail(other,"卧推"))
                self.assertTrue(reference.detail(owner,"卧推")["instructions"])
                self.assertIsNone(api.panel_reads("exercise-reference",other,"2026-12-23",{"name":"卧推"})["reference"])
                self.assertTrue(api.panel_reads("exercise-reference",owner,"2026-12-23",{"name":"卧推"})["reference"]["instructions"])
                self.assertEqual(conn.execute("SELECT COUNT(*) AS n FROM exercise WHERE owner_id=%s",(other,)).fetchone()["n"],0)
                # The source is not presented as custom anatomical data.
                row=conn.execute("SELECT * FROM exercise WHERE owner_id=%s AND name='上斜绳索飞鸟'",(owner,)).fetchone()
                self.assertEqual(muscle_groups.add_annotations(row)["muscle_source"],"reference")
                self.assertEqual(row["primary_muscles"],None)
                self.assertIsNone(row["met"])
                self.assertEqual(conn.execute("SELECT COUNT(*) AS n FROM exercise WHERE owner_id=%s AND name='自定义动作'",(owner,)).fetchone()["n"],1)

if __name__ == "__main__":
    db.init_db()
    unittest.main()
