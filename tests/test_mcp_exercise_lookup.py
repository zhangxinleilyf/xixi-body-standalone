"""MCP exercise lookup and explicit creation workflow against isolated PostgreSQL."""
import os, unittest
from uuid import uuid4
from unittest.mock import patch
from backend import db, mcp, repo

@unittest.skipUnless(os.getenv("MCP_TEST_DATABASE_URL"),"isolated database")
class ExerciseLookup(unittest.TestCase):
    def test_guard(self):
        self.enterContext(patch.dict(os.environ,{"DATABASE_URL":os.environ["MCP_TEST_DATABASE_URL"]}))
        db.init_db()
        a,b=[uuid4().hex for _ in range(2)]
        with db.connection() as c:
            for owner in [a,b]:
                c.execute("INSERT INTO standalone_user(owner_id,username,display_name,password_hash,role,created_at) VALUES(%s,%s,%s,'disabled','member',0)",(owner,owner,owner))
            p=c.execute("INSERT INTO public_exercise(name,alias,muscle,equipment,met,created_at) VALUES('测试站姿侧平举','测试侧平举,测试共用别名','肩','哑铃',4,0) RETURNING id").fetchone()["id"]
            c.execute("INSERT INTO exercise(owner_id,name,alias,muscle,equipment,met,created_at,public_exercise_id) VALUES(%s,'测试站姿侧平举','测试侧平举,测试共用别名','肩','哑铃',4,0,%s)",(a,p))
            c.execute("INSERT INTO exercise(owner_id,name,alias,muscle,equipment,created_at) VALUES(%s,'测试坐姿侧平举','测试共用别名','肩','哑铃',0)",(a,))
            c.execute("INSERT INTO exercise(owner_id,name,alias,created_at) VALUES(%s,'测试其他用户独有', '', 0)",(b,))
        def call(name,args,scopes=("read","write"),owner=a):
            return mcp.run_tool(owner,scopes,{"name":name,"arguments":args})
        def search(name):
            return call("search_exercises",{"query":name},("read",))["structuredContent"]
        self.assertEqual(search("测试侧平举")["exact"][0]["scope"],"public")
        self.assertEqual(search("测试共用别名")["status"],"ambiguous")
        near=search("测试平举")
        self.assertEqual(near["status"],"no_exact")
        self.assertTrue(any(x["name"]=="测试站姿侧平举" for x in near["candidates"]))
        self.assertNotIn("测试其他用户独有",str(search("测试")))
        work={"date":"2026-12-24","requestId":uuid4().hex,"title":"测试","exercises":[{"name":"测试平举","sets":[{"weight":10,"reps":8}]}]}
        self.assertTrue(call("log_workout",work)["isError"])
        self.assertTrue(call("log_workout",{**work,"exercises":[{"name":"测试共用别名","sets":[{"weight":10,"reps":8}]}]})["isError"])
        with db.connection() as c:self.assertEqual(c.execute("SELECT count(*) n FROM workout WHERE owner_id=%s",(a,)).fetchone()["n"],0)
        valid={**work,"exercises":[{"name":"测试侧平举","muscle":"背","equipment":"杠铃","sets":[{"weight":10,"reps":8}]}]}
        self.assertTrue(call("log_workout",valid)["structuredContent"]["ok"])
        self.assertTrue(call("log_workout",valid)["structuredContent"]["replayed"])
        with db.connection() as c:
            row=c.execute("SELECT e.name,e.muscle,e.equipment FROM workout_set s JOIN exercise e ON e.id=s.exercise_id WHERE e.owner_id=%s",(a,)).fetchone()
            self.assertEqual(row,{"name":"测试站姿侧平举","muscle":"肩","equipment":"哑铃"})
        args={"name":"测试平举","requestId":uuid4().hex,"muscle":"肩","equipment":"哑铃","primary_muscles":["side_delts"]}
        self.assertTrue(call("add_exercise",args)["isError"])
        self.assertTrue(call("add_exercise",{**args,"confirmed":True,"createPlanToken":"0"*64})["isError"])
        created=call("add_exercise",{**args,"confirmed":True,"createPlanToken":near["createPlanToken"]})["structuredContent"]
        self.assertTrue(created["added"])
        self.assertEqual(search("测试平举")["exact"][0]["scope"],"personal")
        self.assertTrue(call("add_exercise",{**args,"confirmed":True,"createPlanToken":near["createPlanToken"]})["structuredContent"]["replayed"])
        self.assertTrue(call("add_library_image",{"library":"exercise","name":"未知图片专用动作","imageBase64":"AAAA"})["isError"])
        # Ordinary direct UI/legacy workflow remains unchanged.
        repo.log_workout(a,{"date":"2026-12-24","title":"手动","exercises":[{"name":"手工新增","sets":[{"weight":1,"reps":1}]}]})
        self.assertEqual(search("手工新增")["status"],"exact")
