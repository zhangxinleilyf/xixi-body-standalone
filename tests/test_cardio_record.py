import os, unittest
from uuid import uuid4
from backend import db, mcp, nutrition, records, repo, workouts
from backend.store import execute

@unittest.skipUnless(os.getenv("TEST_DATABASE_URL"), "requires isolated PostgreSQL")
class CardioRecord(unittest.TestCase):
    def setUp(self):
        url=os.environ["TEST_DATABASE_URL"]
        db.init_db(url)
        self.conn=self.enterContext(db.connection(url))
        self.enterContext(self.conn.transaction(force_rollback=True))
        self.owner=uuid4().hex
        self.date="2026-12-24"
        for name,muscle,equipment in (("爬坡","有氧","跑步机"),("快走","有氧","有氧器械"),("跑步机爬坡走","有氧","跑步机"),("跑步","有氧","跑步机"),("卧推","胸","杠铃")):
            execute("INSERT INTO exercise(owner_id,name,muscle,equipment,met,created_at) VALUES (?,?,?,?,5,0)",self.owner,name,muscle,equipment)
        execute("INSERT INTO body_metric(owner_id,local_date,weight_kg,created_at) VALUES (?,?,65.6,0)", self.owner,self.date)
    def log(self, **fields):
        item={"name":"爬坡","muscle":"有氧","equipment":"跑步机","durationMinutes":40,
              "sets":[{"weight":0,"reps":1}],**fields}
        result=mcp.run_tool(self.owner,["read","write"],{"name":"log_workout","arguments":
              {"date":self.date,"requestId":uuid4().hex,"title":"坡走","exercises":[item]}})
        self.assertFalse(result.get("isError"),result)
        return workouts.workout_day(self.owner,self.date)
    def test_snapshot_and_refill(self):
        day=self.log(speedKmh=5.3,inclinePercent=15)
        s=day["workouts"][0]["exercises"][0]["sets"][0]
        self.assertEqual((s["speed_kmh"],s["incline_percent"],s["cardio_weight_kg"]),(5.3,15,65.6))
        self.assertAlmostEqual(s["cardio_net_kcal"],428.8213,places=1)
        self.assertEqual(day["burn"]["kcal"],429)
        self.assertEqual(day["burn"]["refillBaseKcal"],429)
        execute("UPDATE body_metric SET weight_kg=80 WHERE owner_id=? AND local_date=?",self.owner,self.date)
        self.assertEqual(workouts.workout_day(self.owner,self.date)["burn"]["kcal"],429)
        self.assertEqual(workouts.training_burn(self.owner,self.date)["refillBaseKcal"],429)
    def test_day_summary_combines_cardio_and_strength_refill_once(self):
        repo.set_profile(self.owner,{"sex":"male","height_cm":180,"birth_year":1990})
        self.log(speedKmh=5.3,inclinePercent=15)
        records.record(self.owner,"workouts",uuid4().hex,{"date":self.date,"title":"strength","exercises":[
            {"name":"卧推","durationMinutes":15,"sets":[{"weight":30,"reps":8},{"weight":30,"reps":8},{"weight":10,"reps":10,"warmup":True}]}]})
        summary=nutrition.day_summary(self.owner,self.date)
        # Actual cardio 428.8 plus actual strength 68.9 are expenditure; strength
        # refill retains the existing 2 * 3 minute rule, not the 15-minute session.
        self.assertEqual(summary["burn"]["kcal"],498)
        self.assertEqual(summary["burn"]["refillBaseKcal"],456)
        self.assertEqual(summary["target"]["added"],228)
        self.assertAlmostEqual(summary["target"]["carbs"]-summary["baseTarget"]["carbs"],57,delta=.1)
        self.assertEqual(nutrition.day_summary(self.owner,"2026-12-23")["target"]["added"],0)
        repo.update_target(self.owner,{"refillFraction":.25,"workoutRefill":True})
        summary=nutrition.day_summary(self.owner,self.date)
        self.assertEqual(summary["target"]["added"],114)
        self.assertEqual(summary["burn"]["kcal"],498)

    def test_legacy_cardio_uses_logged_net_without_rewriting_snapshot(self):
        records.record(self.owner,"workouts",uuid4().hex,{"date":self.date,"title":"legacy","exercises":[
            {"name":"爬坡","sets":[{"weight":0,"reps":1,"note":"20 min"}]}]})
        first=workouts.workout_day(self.owner,self.date)
        self.assertEqual(first["burn"]["kcal"],92)
        self.assertEqual(first["burn"]["refillBaseKcal"],92)
        self.assertIsNone(first["workouts"][0]["exercises"][0]["sets"][0]["cardio_net_kcal"])

    def test_incomplete_and_invalid(self):
        day=self.log(speedKmh=5.3)
        self.assertEqual(day["workouts"][0]["exercises"][0]["sets"][0]["cardio_estimate_source"],"legacy_met")
        day=self.log(speedKmh=7,inclinePercent=15)
        self.assertEqual(day["workouts"][0]["exercises"][0]["sets"][-1]["cardio_estimate_source"],"legacy_met")
        execute("UPDATE exercise SET alias=? WHERE owner_id=? AND name=?", "斜坡步行",self.owner,"爬坡")
        for fields in ({"inclinePercent":-1},{"speedKmh":-1},{"speedKmh":True},
                       {"name":"卧推","muscle":"胸","inclinePercent":15},
                       {"name":"快走","inclinePercent":15},{"name":"跑步机爬坡走","inclinePercent":15},
                       {"name":"跑步","inclinePercent":15}):
            item={"name":"爬坡","durationMinutes":30,"sets":[{"weight":0,"reps":1}],**fields}
            args={"date":self.date,"requestId":uuid4().hex,"title":"bad","exercises":[item]}
            self.assertTrue(mcp.run_tool(self.owner,["read","write"],{"name":"log_workout","arguments":args}).get("isError"))


    def test_exact_cardio_name_not_strength(self):
        execute("UPDATE exercise SET muscle='腿',equipment='器械' WHERE owner_id=? AND name='爬坡'",self.owner)
        args={"date":self.date,"requestId":uuid4().hex,"title":"bad","exercises":[
            {"name":"爬坡","durationMinutes":30,"inclinePercent":15,
             "speedKmh":5,"sets":[{"weight":0,"reps":1}]}]}
        self.assertTrue(mcp.run_tool(self.owner,["read","write"],{"name":"log_workout","arguments":args}).get("isError"))

    def test_historical_no_future_weight_and_explicit_edit(self):
        self.date="2026-12-23"
        day=self.log(speedKmh=5.3,inclinePercent=15)
        w=day["workouts"][0]
        self.assertIsNone(w["exercises"][0]["sets"][0]["cardio_net_kcal"])
        self.assertIsNone(w["exercises"][0]["sets"][0]["cardio_weight_kg"])
        execute("INSERT INTO body_metric(owner_id,local_date,weight_kg,created_at) VALUES (?,?,65.6,0)",self.owner,self.date)
        # Ordinary view does not retroactively generate snapshot.
        s=workouts.workout_day(self.owner,self.date)["workouts"][0]["exercises"][0]["sets"][0]
        self.assertIsNone(s["cardio_net_kcal"])
        revised=workouts.fix_workout_set(self.owner,{"id":s["id"],"durationMinutes":30})
        item=revised["day"]["workouts"][0]["exercises"][0]["sets"][0]
        self.assertEqual(item["duration_minutes"],30)
        self.assertAlmostEqual(item["cardio_net_kcal"],321.616,places=1)
        # Explicit new reading and ordinary updates preserve recorded snapshot.
        execute("UPDATE body_metric SET weight_kg=99 WHERE owner_id=? AND local_date=?", self.owner,self.date)
        revised=workouts.fix_workout_set(self.owner,{"id":s["id"],"rpe":7})
        self.assertAlmostEqual(revised["day"]["burn"]["kcal"],322)
        # A second segment uses the new day's measured weight independently.
        revised=workouts.add_set(self.owner,{"workoutId":w["id"],"name":"爬坡","weight":0,
               "reps":1,"durationMinutes":10,"speedKmh":5,"inclinePercent":10})
        sets=revised["day"]["workouts"][0]["exercises"][0]["sets"]
        self.assertEqual((sets[0]["cardio_weight_kg"],sets[1]["cardio_weight_kg"]),(65.6,99))


    def test_all_groups_and_models(self):
        from backend.cardio import CONFIG, GROUPS, estimate
        for name in GROUPS:
            if name not in ("爬坡","快走","跑步"):
                execute("INSERT INTO exercise(owner_id,name,muscle,equipment,met,created_at) VALUES (?,?,?,?,5,0)",
                        self.owner,name,"有氧","有氧器械")
            group=GROUPS[name]
            fields={}
            for key in CONFIG["groupFields"][group]+CONFIG["commonFields"]:
                fields[key] = "moderate" if key=="effort_level" else CONFIG["fields"][key][2]
                if key=="speed_kmh": fields[key]=5
            args={"date":self.date,"requestId":uuid4().hex,"title":"test-"+name,"exercises":[
                {"name":name,"durationMinutes":30,"cardioMetrics":fields,"sets":[{"weight":0,"reps":1}]}]}
            result=mcp.run_tool(self.owner,["read","write"],{"name":"log_workout","arguments":args})
            self.assertFalse(result.get("isError"),(name,result))
            row=self.conn.execute("SELECT cardio_metrics FROM workout_set s JOIN exercise e ON e.id=s.exercise_id WHERE e.owner_id=%s AND e.name=%s ORDER BY s.id DESC LIMIT 1",(self.owner,name)).fetchone()
            self.assertEqual(row["cardio_metrics"],fields)
        for name,metrics,source,kcal in [
            ("跑步机跑步",{"speed_kmh":10,"incline_percent":0},"acsm_run",328),
            ("单车",{"power_watts":100,"cadence_rpm":55},"acsm_cycle",196.44),
            ("单车",{"power_watts":100},"compendium:01220",172.2),
            ("爬楼机",{},"compendium:02065",285.852),
            ("椭圆机",{"effort_level":"moderate"},"compendium:02048",137.76),
            ("划船机",{"power_watts":120},"compendium:02072",223.86),
            ("跑步",{"pace_sec_per_km":360},"compendium:12050",285.852),
            ("椭圆机",{"resistance_level":10},"legacy_met",137.76),
        ]:
            value,actual=estimate({"name":name,"muscle":"有氧","met":5},metrics,30,65.6)
            self.assertEqual(actual,source)
            self.assertAlmostEqual(value,kcal,delta=1)


    def test_registered_alias_is_canonicalized_without_guessing(self):
        execute("UPDATE exercise SET alias=? WHERE owner_id=? AND name=?", "专用坡走代称", self.owner,"爬坡")
        args={"date":self.date,"requestId":uuid4().hex,"title":"精确别名","exercises":[
            {"name":"专用坡走代称","durationMinutes":40,"cardioMetrics":{"speed_kmh":5.3,"incline_percent":15},
             "sets":[{"weight":0,"reps":1}]}]}
        result=mcp.run_tool(self.owner,["read","write"],{"name":"log_workout","arguments":args})
        self.assertFalse(result.get("isError"),result)
        day=workouts.workout_day(self.owner,self.date)
        exercise=day["workouts"][0]["exercises"][0]
        self.assertEqual(exercise["name"],"爬坡")
        self.assertEqual(exercise["sets"][0]["cardio_estimate_source"],"acsm_walk")
        # Browser/API path uses the same existing catalogue lookup; it must also resolve a unique alias.
        records.record(self.owner,"workouts",uuid4().hex,{**args,"title":"API别名"})
        for unknown in ("专用坡走","未存在动作"):
            result=mcp.run_tool(self.owner,["read","write"],{"name":"log_workout","arguments":{
                **args,"requestId":uuid4().hex,"exercises":[{**args["exercises"][0],"name":unknown}]}})
            self.assertTrue(result.get("isError"))
            self.assertIsNone(self.conn.execute("SELECT id FROM exercise WHERE owner_id=%s AND name=%s",(self.owner,unknown)).fetchone())
        execute("UPDATE exercise SET alias=? WHERE owner_id=? AND name=?", "专用坡走代称",self.owner,"快走")
        result=mcp.run_tool(self.owner,["read","write"],{"name":"log_workout","arguments":{**args,"requestId":uuid4().hex}})
        self.assertTrue(result.get("isError"))


    def test_unknown_or_wrong_group_rolls_back_normal_record(self):
        from fastapi import HTTPException
        for name in ("未存在的有氧","卧推"):
            args={"date":self.date,"title":"回滚-"+name,"exercises":[
                {"name":name,"muscle":"有氧","durationMinutes":40,"cardioMetrics":{"speed_kmh":5.3,"incline_percent":15},
                 "sets":[{"weight":0,"reps":1}]}]}
            with self.assertRaises(HTTPException):
                records.record(self.owner,"workouts",uuid4().hex,args)
            self.assertIsNone(self.conn.execute("SELECT id FROM workout WHERE owner_id=%s AND title=%s",(self.owner,args["title"])).fetchone())
        self.assertIsNone(self.conn.execute("SELECT id FROM exercise WHERE owner_id=%s AND name=%s",(self.owner,"未存在的有氧")).fetchone())


    def test_nested_metrics_not_silently_dropped(self):
        data={"date":self.date,"title":"nested","exercises":[
            {"name":"爬坡","sets":[{"weight":0,"reps":1,"cardioMetrics":{"speed_kmh":5.3}}]}]}
        self.assertFalse(records.valid_record("workouts",data))

    def test_legacy_cardio_segment_edit_keeps_raw_values_and_note(self):
        data={"date":self.date,"title":"旧爬坡","exercises":[
            {"name":"爬坡","sets":[{"weight":0,"reps":10,"note":"原备注：旧训练"}]}]}
        records.record(self.owner,"workouts",uuid4().hex,data)
        day=workouts.workout_day(self.owner,self.date)
        item=day["workouts"][0]["exercises"][0]["sets"][0]
        self.assertEqual(item["note"],"原备注：旧训练")
        self.assertIsNone(item["duration_minutes"])
        revised=workouts.fix_workout_set(self.owner,{"id":item["id"],"durationMinutes":40,
            "cardioMetrics":{"speed_kmh":5.3,"incline_percent":15}})
        item=revised["day"]["workouts"][0]["exercises"][0]["sets"][0]
        self.assertEqual((item["reps"],item["weight_kg"],item["note"]),(10,0,"原备注：旧训练"))
        self.assertEqual(item["cardio_estimate_source"],"acsm_walk")
        self.assertEqual(item["duration_minutes"],40)
        self.assertAlmostEqual(item["cardio_net_kcal"],428.8,delta=.1)
