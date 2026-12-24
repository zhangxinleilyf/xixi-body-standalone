import os
import unittest
from uuid import uuid4

from backend import db, mcp, nutrition, catalog

@unittest.skipUnless(os.getenv("MCP_TEST_DATABASE_URL"), "requires disposable PostgreSQL")
class PersonalDelete(unittest.TestCase):
    def setUp(self):
        db.init_db(os.environ["MCP_TEST_DATABASE_URL"])
        self.conn = self.enterContext(db.connection(os.environ["MCP_TEST_DATABASE_URL"]))
        self.enterContext(self.conn.transaction(force_rollback=True))
        self.owner, self.other = uuid4().hex, uuid4().hex
        self.food = self.conn.execute("INSERT INTO food(owner_id,name,source,created_at,updated_at) VALUES (%s,'我的食物','custom:包装',0,0) RETURNING id",(self.owner,)).fetchone()["id"]
        self.conn.execute("INSERT INTO food(owner_id,name,source,created_at,updated_at) VALUES (%s,'公用食品','builtin',0,0),(%s,'别人食品','custom',0,0)",(self.owner,self.other))
        self.exercise = self.conn.execute("INSERT INTO exercise(owner_id,name,created_at) VALUES (%s,'我的动作',0) RETURNING id",(self.owner,)).fetchone()["id"]
        self.conn.execute("INSERT INTO exercise(owner_id,name,created_at,reference_imported) VALUES (%s,'导入动作',0,1),(%s,'别人动作',0,0)",(self.owner,self.other))
        self.meal = self.conn.execute("""INSERT INTO meal_entry(owner_id,local_date,eaten_at,meal,food_id,food_name,amount,grams,carbs,protein,fat,kcal,created_at,updated_at)
             VALUES (%s,'2026-12-24',0,'lunch',%s,'我的食物',100,100,10,20,5,165,0,0) RETURNING id""",(self.owner,self.food)).fetchone()["id"]
        w = self.conn.execute("INSERT INTO workout(owner_id,local_date,title,created_at,updated_at) VALUES (%s,'2026-12-24','测试',0,0) RETURNING id",(self.owner,)).fetchone()["id"]
        self.set = self.conn.execute("INSERT INTO workout_set(workout_id,exercise_id,set_index,reps) VALUES (%s,%s,1,10) RETURNING id",(w,self.exercise)).fetchone()["id"]
    def call(self,name,args,owner=None,scopes=("read","write")):
        return mcp.run_tool(owner or self.owner,scopes,{"name":name,"arguments":args})
    def preview(self,library,name):
        return self.call("preview_personal_catalog_delete",{"library":library,"name":name})["structuredContent"]
    def apply(self,library,p,**kwargs):
        return self.call("delete_personal_"+library,{"name":p["name"],"planToken":p["planToken"],"confirmed":True},**kwargs)
    def test_archive_isolated(self):
        for library,name in (("food","我的食物"),("exercise","我的动作")):
            p = self.preview(library,name)
            self.assertEqual(p["historicalReferences"],1)
            self.assertTrue(self.apply(library,p,scopes=("read",))["isError"])
            self.assertTrue(self.apply(library,p,owner=self.other)["isError"])
            self.assertTrue(self.apply(library,p)["structuredContent"]["changed"])
            self.assertFalse(self.apply(library,p)["structuredContent"]["changed"])
        self.assertEqual(nutrition.search_foods(self.owner,"我的食物"),[])
        self.assertIsNone(nutrition.resolve_food(self.owner,{"name":"我的食物"}))
        self.assertEqual(self.conn.execute("SELECT food_id,kcal FROM meal_entry WHERE id=%s",(self.meal,)).fetchone(),{"food_id":self.food,"kcal":165})
        self.assertEqual(self.conn.execute("SELECT exercise_id,reps FROM workout_set WHERE id=%s",(self.set,)).fetchone(),{"exercise_id":self.exercise,"reps":10})
    def test_refuse_and_stale(self):
        for library,name in (("food","公用食品"),("food","别人食品"),("exercise","导入动作"),("exercise","别人动作")):
            self.assertTrue(self.call("preview_personal_catalog_delete",{"library":library,"name":name})["isError"])
        p=self.preview("food","我的食物")
        self.conn.execute("UPDATE food SET kcal=123 WHERE id=%s",(self.food,))
        self.assertTrue(self.apply("food",p)["isError"])
        p=self.preview("food","我的食物")
        self.conn.execute("UPDATE personal_catalog_delete_plan SET expires_at=0 WHERE token=%s",(p["planToken"],))
        self.assertTrue(self.apply("food",p)["isError"])


    def test_no_history_and_same_name_public_catalog(self):
        from backend.api import scoped_food_rows
        public = next(iter(scoped_food_rows(self.owner,"public").values()))["name"]
        self.conn.execute("INSERT INTO food(owner_id,name,source,created_at,updated_at) VALUES (%s,%s,'custom',0,0)",(self.owner,public))
        p = self.preview("food",public)
        self.assertEqual(p["historicalReferences"],0)
        self.assertTrue(self.apply("food",p)["structuredContent"]["changed"])
        self.assertIn(public,[row["name"] for row in scoped_food_rows(self.owner,"public").values()])
        self.assertNotIn(public,[row["name"] for row in scoped_food_rows(self.owner,"personal").values()])
        self.assertTrue(self.call("add_food",{"name":public,"requestId":"readd","kcal":1,"carbs":0,"protein":0,"fat":0})["isError"])
        self.assertEqual(self.conn.execute("SELECT archived FROM food WHERE owner_id=%s AND name=%s",(self.owner,public)).fetchone()["archived"],1)
        self.conn.execute("INSERT INTO exercise(owner_id,name,created_at) VALUES (%s,'无历史动作',0)",(self.owner,))
        p=self.preview("exercise","无历史动作")
        self.assertEqual(p["historicalReferences"],0)
        self.assertTrue(self.apply("exercise",p)["structuredContent"]["changed"])
        self.assertEqual(self.conn.execute("SELECT archived FROM exercise WHERE owner_id=%s AND name='无历史动作'",(self.owner,)).fetchone()["archived"],1)
