# -*- coding: utf-8 -*-
"""MCP historical exercise replacements against disposable PostgreSQL."""
import os
import unittest
from uuid import uuid4

from backend import db, mcp


@unittest.skipUnless(os.getenv("MCP_TEST_DATABASE_URL"), "requires disposable PostgreSQL")
class WorkoutEdit(unittest.TestCase):
    def setUp(self):
        url = os.environ["MCP_TEST_DATABASE_URL"]
        db.init_db(url)
        self.conn = self.enterContext(db.connection(url))
        self.enterContext(self.conn.transaction(force_rollback=True))
        self.owner = uuid4().hex
        self.other = uuid4().hex
        self.day = "2026-12-23"
        self.prev = "2026-12-16"
        self.source = self.exercise(self.owner, "站姿侧平举")
        self.target = self.exercise(self.owner, "侧平举")
        self.variant = self.exercise(self.owner, "站姿哑铃侧平举")
        self.workout = self.session(self.owner, self.day)
        self.prior = self.session(self.owner, self.prev)
        self.first = self.add(self.workout, self.source, 1, 15, 10)
        self.second = self.add(self.workout, self.source, 2, 16, 12)
        self.existing = self.add(self.workout, self.target, 1, 8, 15)
        self.unrelated = self.add(self.workout, self.variant, 1, 12, 10)
        self.earlier = self.add(self.prior, self.source, 1, 10, 10)
        self.other_source = self.exercise(self.other, "站姿侧平举")
        self.other_target = self.exercise(self.other, "侧平举")
        self.other_set = self.add(self.session(self.other, self.day), self.other_source, 1, 1, 1)
        self.conn.execute("""INSERT INTO pr_event(owner_id,exercise_id,kind,value,achieved_on,set_id,created_at)
                             VALUES (%s,%s,'weight',15,%s,%s,0)""",
                          (self.owner,self.source,self.day,self.first))
        self.args = {"sourceName": "站姿侧平举", "targetName": "侧平举", "scope": "all"}

    def exercise(self, owner, name, met=5):
        return self.conn.execute("""INSERT INTO exercise(owner_id,name,muscle,equipment,met,created_at)
                         VALUES (%s,%s,'肩','哑铃',%s,0) RETURNING id""", (owner,name,met)).fetchone()["id"]

    def session(self, owner, date):
        return self.conn.execute("""INSERT INTO workout(owner_id,local_date,title,created_at,updated_at)
                                 VALUES (%s,%s,'测试',0,0) RETURNING id""", (owner,date)).fetchone()["id"]

    def add(self, workout, exercise, index, weight, reps, provenance=None):
        return self.conn.execute("""INSERT INTO workout_set(workout_id,exercise_id,set_index,
                   weight_kg,reps,rpe,is_warmup,note,extra_minutes,merged_from_exercise_id)
                VALUES (%s,%s,%s,%s,%s,8,0,'原始备注',3,%s) RETURNING id""",
                (workout,exercise,index,weight,reps,provenance)).fetchone()["id"]

    def row(self, sid):
        return self.conn.execute("SELECT * FROM workout_set WHERE id=%s", (sid,)).fetchone()

    def call(self, name, args, owner=None, scopes=("read","write")):
        return mcp.run_tool(owner or self.owner, scopes, {"name":name,"arguments":args})

    def preview(self, args=None):
        return self.call("preview_workout_exercise_replacement",args or self.args)["structuredContent"]

    def apply(self, args, token, **kwargs):
        return self.call("replace_workout_exercise", {**args,"planToken":token}, **kwargs)

    def test_exact_scoped_and_replay(self):
        read = {t["name"] for t in mcp.tool_list(["read"])}
        write = {t["name"]:t for t in mcp.tool_list(["write"])}
        self.assertIn("preview_workout_exercise_replacement",read)
        self.assertNotIn("replace_workout_exercise",read)
        self.assertTrue(write["replace_workout_exercise"]["annotations"]["destructiveHint"])
        before = {k:self.row(k) for k in [self.first,self.second,self.earlier,self.existing,self.unrelated,self.other_set]}
        p = self.preview()
        self.assertEqual((p["matchedSets"],p["affectedWorkouts"]),(3,2))
        self.assertTrue(p["canApply"])
        self.assertEqual(before[self.first],self.row(self.first))
        self.assertTrue(self.apply(self.args,p["planToken"],scopes=("read",))["isError"])
        self.assertTrue(self.apply(self.args,p["planToken"],owner=self.other)["isError"])
        result = self.apply(self.args,p["planToken"])["structuredContent"]
        self.assertEqual(result["movedSets"],3)
        self.assertEqual(result["updatedPrEvents"],1)
        for sid in (self.first,self.second,self.earlier):
            after = self.row(sid)
            self.assertEqual(after["exercise_id"],self.target)
            self.assertEqual(after["merged_from_exercise_id"],self.source)
            self.assertEqual(after["premerge_set_index"],before[sid]["set_index"])
            for field in ("id","workout_id","weight_kg","reps","rpe","note","extra_minutes","bodyweight_kg","is_warmup"):
                self.assertEqual(before[sid][field],after[field])
        self.assertEqual([self.row(s)["set_index"] for s in (self.existing,self.first,self.second)],[1,2,3])
        for sid in (self.existing,self.unrelated,self.other_set):
            self.assertEqual(before[sid],self.row(sid))
        self.assertEqual(self.preview()["matchedSets"],0)
        self.assertFalse(self.apply(self.args,p["planToken"])["structuredContent"]["changed"])

    def test_date_range_stale_and_invalid(self):
        args = {**self.args,"scope":"date_range","startDate":self.day,"endDate":self.day}
        p = self.preview(args)
        self.assertEqual(p["matchedSets"],2)
        self.conn.execute("UPDATE workout_set SET reps=13 WHERE id=%s",(self.first,))
        self.assertTrue(self.apply(args,p["planToken"])["isError"])
        self.assertEqual(self.row(self.first)["exercise_id"],self.source)
        p = self.preview(args)
        self.assertEqual(self.apply(args,p["planToken"])["structuredContent"]["movedSets"],2)
        self.assertEqual(self.row(self.earlier)["exercise_id"],self.source)
        for invalid in (dict(args,endDate=self.prev),dict(self.args,startDate=self.day),
                        dict(self.args,scope="date_range"),dict(self.args,sourceName="侧平举"),
                        dict(self.args,owner_id=self.other),dict(self.args,sourceName="站姿")):
            self.assertTrue(self.call("preview_workout_exercise_replacement",invalid)["isError"])

    def test_missing_target_and_mismatched_met(self):
        args = {**self.args,"targetName":"新侧平举"}
        p = self.preview(args)
        self.assertFalse(p["canApply"])
        self.assertTrue(self.apply(args,p["planToken"])["isError"])
        args["createTargetIfMissing"] = True
        p = self.preview(args)
        self.assertTrue(p["targetWillBeCreated"])
        self.assertTrue(self.apply(args,p["planToken"])["structuredContent"]["targetCreated"])
        self.assertEqual(self.preview(args)["matchedSets"],0)
        self.assertIsNotNone(self.conn.execute("SELECT id FROM exercise WHERE id=%s",(self.source,)).fetchone())
        src = self.exercise(self.owner,"不一致训练",4)
        self.add(self.workout,src,1,5,10)
        args = {**self.args,"sourceName":"不一致训练"}
        p = self.preview(args)
        self.assertFalse(p["canApply"])
        self.assertTrue(self.apply(args,p["planToken"])["isError"])

    def test_original_provenance_after_merge(self):
        canonical = self.exercise(self.owner,"已归一动作")
        self.conn.execute("UPDATE exercise SET archived=1,merged_into_id=%s WHERE id=%s",(canonical,self.source))
        moved = self.add(self.prior,canonical,4,15,10, self.source)
        unrelated = self.add(self.prior,canonical,5,20,10)
        p = self.preview()
        self.assertEqual(p["matchedSets"],4)
        self.assertEqual(self.apply(self.args,p["planToken"])["structuredContent"]["movedSets"],4)
        self.assertEqual(self.row(moved)["exercise_id"],self.target)
        self.assertEqual(self.row(unrelated)["exercise_id"],canonical)

    def test_explicit_metadata_mismatch_preserves_historical_burn_and_raw_sets(self):
        from backend import workouts
        self.conn.execute("UPDATE exercise SET met=4,equipment='绳索' WHERE id=%s",(self.source,))
        before = {sid:self.row(sid) for sid in (self.first,self.second,self.earlier,self.existing,self.other_set)}
        def burn(day):
            return workouts._burn(workouts._workout_batches(self.owner,day,day),65.6)[0]
        energy = {day:burn(day) for day in (self.day,self.prev)}
        self.assertFalse(self.preview()["canApply"])
        confirmed = {**self.args,"allowMetadataMismatch":True}
        p = self.preview(confirmed)
        self.assertTrue(p["canApply"])
        self.assertTrue(p["metadataMismatch"])
        self.assertTrue(self.apply(self.args,p["planToken"])["isError"])
        result = self.apply(confirmed,p["planToken"])["structuredContent"]
        self.assertEqual(result["movedSets"],3)
        self.assertEqual({day:burn(day) for day in energy},energy)
        for sid in (self.first,self.second,self.earlier):
            after = self.row(sid)
            self.assertEqual(after["exercise_id"],self.target)
            self.assertEqual(after["historical_met"],4)
            self.assertEqual(after["historical_equipment"],"绳索")
            for field in ("id","workout_id","weight_kg","reps","rpe","note","extra_minutes","bodyweight_kg"):
                self.assertEqual(before[sid][field],after[field])
        self.assertEqual(self.row(self.existing),before[self.existing])
        self.assertEqual(self.row(self.other_set),before[self.other_set])
        self.assertEqual(self.preview(confirmed)["matchedSets"],0)
        self.assertEqual(self.conn.execute("SELECT met,equipment FROM exercise WHERE id=%s",(self.target,)).fetchone(),{"met":5,"equipment":"哑铃"})

    def test_explicit_metadata_mismatch_cannot_merge_cross_muscle_or_bodyweight(self):
        confirmed = {**self.args,"allowMetadataMismatch":True}
        self.conn.execute("UPDATE exercise SET muscle='背' WHERE id=%s",(self.source,))
        self.assertFalse(self.preview(confirmed)["canApply"])
        self.conn.execute("UPDATE exercise SET muscle='肩',equipment='自重' WHERE id=%s",(self.source,))
        p=self.preview(confirmed)
        self.assertFalse(p["canApply"])
        self.assertTrue(self.apply(confirmed,p["planToken"])["isError"])
        self.assertEqual(self.row(self.first)["exercise_id"],self.source)
    def test_repeat_merge_keeps_frozen_effective_met_including_unknown(self):
        from backend import workouts
        self.conn.execute("UPDATE exercise SET met=NULL,equipment='器械' WHERE id=%s",(self.source,))
        self.conn.execute("UPDATE exercise SET met=7 WHERE id=%s",(self.target,))
        args={**self.args,"allowMetadataMismatch":True}
        burn=lambda day:workouts._burn(workouts._workout_batches(self.owner,day,day),65.6)[0]
        original=burn(self.day)
        self.assertEqual(self.apply(args,self.preview(args)["planToken"])["structuredContent"]["movedSets"],3)
        self.assertEqual(self.row(self.first)["historical_met"],5)
        self.assertEqual(burn(self.day),original)
        final=self.exercise(self.owner,"新名字",met=9)
        self.conn.execute("UPDATE exercise SET equipment='绳索' WHERE id=%s",(final,))
        second={**args,"targetName":"新名字"}
        p=self.preview(second)
        self.assertTrue(p["canApply"])
        self.assertEqual(self.apply(second,p["planToken"])["structuredContent"]["movedSets"],3)
        self.assertEqual(self.row(self.first)["historical_met"],5)
        self.assertEqual(self.row(self.first)["historical_equipment"],"器械")
        self.assertEqual(self.row(self.first)["merged_from_exercise_id"],self.source)
        self.assertEqual(self.row(self.existing)["exercise_id"],self.target)
        self.assertEqual(burn(self.day),original)