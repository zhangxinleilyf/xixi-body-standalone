import unittest, os
from unittest.mock import patch
from uuid import uuid4
from backend import db, mcp, api

@unittest.skipUnless(os.getenv("MCP_TEST_DATABASE_URL"),"isolated database")
class FoodLookup(unittest.TestCase):
    def test_lookup_and_guard(self):
        self.enterContext(patch.dict(os.environ,{"DATABASE_URL":os.environ["MCP_TEST_DATABASE_URL"]}))
        db.init_db()
        a,b=[uuid4().hex for _ in range(2)]
        with db.connection() as c:
            for owner in [a,b]:
                c.execute("INSERT INTO standalone_user(owner_id,username,display_name,password_hash,role,created_at) VALUES(%s,%s,%s,'disabled','member',0)",(owner,owner,owner))
            for owner,name,alias in [(a,"测试煎鸡胸肉","测试鸡胸"),(a,"米饭","本人米饭"),(b,"测试他人秘制菜","")]:
                c.execute("""INSERT INTO food(owner_id,name,alias,kcal,carbs,protein,fat,source,created_at,updated_at)
                        VALUES(%s,%s,%s,999,1,2,3,'custom',0,0)""",(owner,name,alias))
        def call(name,args,scope=("read","write"),owner=a):
            return mcp.run_tool(owner,scope,{"name":name,"arguments":args})
        def search(query):
            return call("search_foods",{"query":query},("read",))["structuredContent"]
        self.assertEqual(search("测试鸡胸")["exact"][0]["scope"],"personal")
        shared=search("白饭")["exact"][0]
        self.assertEqual(shared["scope"],"public");self.assertEqual(shared["nutritionPer100g"]["kcal"],116)
        ambiguous=search("米饭");self.assertEqual(ambiguous["status"],"ambiguous")
        self.assertEqual({x["scope"] for x in ambiguous["exact"]},{"public","personal"})
        self.assertNotIn("测试他人秘制菜",str(search("测试")))
        unknown=next((x for x in api.scoped_food_rows(a,"public").values() if not all(type(x.get(k)) in (int,float) for k in ("kcal","carbs","protein","fat"))),None)
        if unknown:
            match=search(unknown["name"])
            public=next(x for x in match["exact"] if x["scope"]=="public")
            self.assertFalse(public["hasNutrition"]);self.assertIn(None,public["nutritionPer100g"].values())
        match=search("测试鸡胸肉")
        self.assertEqual(match["status"],"no_exact");self.assertTrue(match["candidates"])
        args={"name":"测试鸡胸肉","requestId":uuid4().hex,"kcal":150,"protein":25,"carbs":0,"fat":4}
        self.assertTrue(call("add_food",args)["isError"])
        self.assertTrue(call("add_food",{**args,"confirmed":True,"createPlanToken":"0"*64})["isError"])
        self.assertTrue(call("add_food",{**args,"confirmed":True,"createPlanToken":match["createPlanToken"]},owner=b)["isError"])
        saved=call("add_food",{**args,"confirmed":True,"createPlanToken":match["createPlanToken"]})["structuredContent"]
        self.assertTrue(saved["added"])
        self.assertEqual(search("测试鸡胸肉")["exact"][0]["scope"],"personal")
        repeated=call("add_food",args)["structuredContent"];self.assertTrue(repeated["replayed"])
        duplicate=call("add_food",{**args,"requestId":uuid4().hex})["structuredContent"];self.assertFalse(duplicate["added"])
        self.assertTrue(call("add_library_image",{"library":"food","name":"不存在的图片食物","imageBase64":"AAAA"})["isError"])
        record=call("log_meal",{"date":"2026-12-24","requestId":uuid4().hex,"meal":"lunch","items":[{"name":"实际吃的未知食物","amount":120,"unit":"g","kcal":190,"protein":20,"carbs":5,"fat":8}]})
        self.assertTrue(record["structuredContent"]["ok"],record)
        with db.connection() as conn:
            self.assertFalse(conn.execute("SELECT 1 FROM food WHERE owner_id=%s AND name='实际吃的未知食物'",(a,)).fetchone())
            self.assertEqual(conn.execute("SELECT food_name,kcal FROM meal_entry WHERE owner_id=%s",(a,)).fetchone(),{"food_name":"实际吃的未知食物","kcal":190})
