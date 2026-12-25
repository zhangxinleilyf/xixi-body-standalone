"""Real database and HTTP checks for food publication."""
import io
import os
import unittest
from unittest.mock import patch
from uuid import uuid4
from PIL import Image
from fastapi import FastAPI
from fastapi.testclient import TestClient
from backend import api, catalog, db, repo
from backend.auth import require_user
from backend.personal_catalog_edit import router
from backend.personal_food_images import router as images
from backend.food_lookup import search


@unittest.skipUnless(os.getenv("ADMIN_EXERCISE_TEST_DATABASE_URL"),"disposable PostgreSQL required")
class PersonalFoodPublish(unittest.TestCase):
    def account(self, role):
        owner=role+"-"+uuid4().hex
        with db.connection() as conn:
            conn.execute("""INSERT INTO standalone_user(owner_id,username,display_name,password_hash,role,created_at)
                VALUES (%s,%s,%s,'disabled',%s,0)""",(owner,owner,owner,role))
        repo.seed_foods(owner)
        return owner

    def setUp(self):
        url=os.environ["ADMIN_EXERCISE_TEST_DATABASE_URL"]
        self.enterContext(patch.dict(os.environ,{"DATABASE_URL":url}))
        db.init_db(url)
        self.owner,self.member=self.account("admin"),self.account("member")
        self.actor={"owner_id":self.owner,"role":"admin","read_only":False}
        app=FastAPI()
        app.dependency_overrides[require_user]=lambda:self.actor
        app.include_router(router)
        app.include_router(images)
        app.include_router(api.router)
        self.client=self.enterContext(TestClient(app))
        self.name="publish-food-"+uuid4().hex
        self.item=catalog.add(self.owner,"food",dict(requestId=uuid4().hex,name=self.name,
            alias=self.name+"-alias",kcal=100,carbs=10,protein=10,fat=2,serving_grams=80,
            source="private-source"))["item"]
        self.fid=self.item["id"]
        self.path=f"/api/personal/catalog/food/{self.fid}/publish"
        self.meal=repo.add_meal(self.owner,{"date":"2026-12-24","meal":"lunch","items":[
            {"foodId":self.fid,"amount":135,"grams":135,"note":"private-meal","kcal":222,"protein":25}]})["ids"][0]
        out=io.BytesIO()
        Image.new("RGB",(128,128),"red").save(out,"GIF",save_all=True,
            append_images=[Image.new("RGB",(128,128),"blue")],duration=100,loop=0)
        self.raw=out.getvalue()
        with db.connection() as conn:
            conn.execute("""INSERT INTO personal_food_image(owner_id,food_id,image_bytes,media_type)
                VALUES (%s,%s,%s,'image/gif')""",(self.owner,self.fid,self.raw))
            self.before=conn.execute("SELECT * FROM meal_entry WHERE id=%s",(self.meal,)).fetchone()

    def preview(self):
        r=self.client.get(self.path)
        self.assertEqual(r.status_code,200,r.text)
        return r.json()

    def body(self,p,confirmed=True):
        return {"name":p["item"]["name"],"confirmed":confirmed,
            "definitionDigest":p["definitionDigest"],"imageDigest":p["imageDigest"]}

    def test_publish_and_retain_history(self):
        p=self.preview()
        self.assertNotIn("private",str(p))
        self.assertTrue(p["hasImage"])
        self.assertEqual(self.client.post(self.path,json=self.body(p,False)).status_code,422)
        self.actor["role"]="member"
        self.assertEqual(self.client.get(self.path).status_code,403)
        self.assertEqual(self.client.post(self.path,json=self.body(p)).status_code,403)
        self.actor.update(role="admin",owner_id=self.member)
        self.assertEqual(self.client.post(self.path,json=self.body(p)).status_code,404)
        self.actor.update(owner_id=self.owner,read_only=True)
        self.assertEqual(self.client.post(self.path,json=self.body(p)).status_code,403)
        self.actor["read_only"]=False
        with db.connection() as conn:
            conn.execute("UPDATE food SET protein=12 WHERE id=%s",(self.fid,))
        self.assertEqual(self.client.post(self.path,json=self.body(p)).status_code,409)
        p=self.preview()
        r=self.client.post(self.path,json=self.body(p))
        self.assertEqual(r.status_code,200,r.text)
        self.assertEqual(r.json()["foodId"],self.fid)
        self.assertEqual(self.client.get(p["image"]).status_code,404)
        self.assertNotIn(api.food_key(self.name),api.scoped_food_rows(self.owner,"personal"))
        with db.connection() as conn:
            self.assertEqual(conn.execute("SELECT * FROM meal_entry WHERE id=%s",(self.meal,)).fetchone(),self.before)
        link=api.record_catalog_link(self.owner,{"kind":"food","entry":str(self.meal)})
        self.assertEqual(link["scope"],"public")
        self.assertEqual(link["item"]["id"],self.fid)
        self.actor.update(owner_id=self.member,role="member")
        public=api.scoped_food_rows(self.member,"public")[api.food_key(self.name)]
        self.assertEqual(public["protein"],12)
        self.assertNotEqual(public["id"],self.fid)
        response=self.client.get(api.PANEL+public["image"])
        self.assertEqual(response.content,self.raw)
        self.assertEqual(response.headers["content-type"],"image/gif")
        self.assertEqual(search(self.member,self.name)["status"],"exact")
        self.assertEqual(search(self.member,self.name)["exact"][0]["scope"],"public")
        future=self.account("member")
        self.assertEqual(repo.search_foods(future,self.name)[0]["source"],"builtin")
        self.assertEqual(self.client.get(self.path).status_code,403)

    def test_no_overwrite_conflict(self):
        p=self.preview()
        catalog.add(self.member,"food",dict(requestId=uuid4().hex,name=self.name,kcal=200,carbs=20,protein=20,fat=4))
        r=self.client.post(self.path,json=self.body(p))
        self.assertEqual(r.status_code,409,r.text)
        self.assertIn(api.food_key(self.name),api.scoped_food_rows(self.owner,"personal"))
        with db.connection() as conn:
            self.assertIsNone(conn.execute("SELECT * FROM public_food WHERE food_key=%s",(api.food_key(self.name),)).fetchone())
            self.assertEqual(conn.execute("SELECT * FROM meal_entry WHERE id=%s",(self.meal,)).fetchone(),self.before)

    def test_no_picture_publish(self):
        with db.connection() as conn:
            conn.execute("DELETE FROM personal_food_image WHERE food_id=%s",(self.fid,))
        p=self.preview()
        self.assertFalse(p["hasImage"])
        r=self.client.post(self.path,json=self.body(p))
        self.assertEqual(r.status_code,200,r.text)
        self.assertFalse(r.json()["imagePublished"])
