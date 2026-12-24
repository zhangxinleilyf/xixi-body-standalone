"""Food illustrations share the admin draft pipeline, never personal images."""
import base64
import os
import secrets
import unittest
from io import BytesIO
from uuid import uuid4
from unittest.mock import patch
from PIL import Image
from fastapi.testclient import TestClient
from backend import api,auth,db
from backend.main import app


def picture(color):
    out=BytesIO()
    Image.new("RGB",(256,256),color).save(out,"JPEG")
    return "data:image/jpeg;base64,"+base64.b64encode(out.getvalue()).decode()


@unittest.skipUnless(os.getenv("PUBLIC_IMAGE_TEST_DATABASE_URL"),"requires disposable PostgreSQL")
class FoodImages(unittest.TestCase):
    def test_public_food_draft_publish_backup_and_old_clients(self):
        origin="https://loopbody.example.test"
        env={"DATABASE_URL":os.environ["PUBLIC_IMAGE_TEST_DATABASE_URL"],"BODY_PUBLIC_MODE":"true",
             "BODY_PUBLIC_ORIGIN":origin,"BODY_DESKTOP_RECORDING_ENABLED":"1",
             "BODY_PASSWORD":"disposable-public-image-test-password"}
        name="公共食物无图测试"+uuid4().hex
        key=api.food_key(name)
        private_key="私人食物"+uuid4().hex
        original=picture((150,90,60))
        generation=picture((30,100,220))
        with patch.dict(os.environ,env),patch.dict(api.FOOD_REFERENCE,{name:{}}),TestClient(app,base_url=origin) as client:
            owners=[uuid4().hex for _ in range(3)]
            headers=[]
            with db.connection() as conn:
                for owner,role in zip(owners,["admin","member","admin"]):
                    auth.insert_account(conn,owner,owner,"Test","disabled",role)
                    token=secrets.token_urlsafe(32)
                    conn.execute("INSERT INTO standalone_session VALUES (%s,%s,%s,%s)",
                                 (auth.digest(token),owner,0,auth.now()+60000))
                    headers.append({"Origin":origin,"Cookie":f"{auth.cookie_name()}={token}"})
                conn.execute("INSERT INTO library_image(owner_id,kind,item_key,jpeg) VALUES (%s,'food',%s,%s)",
                             (owners[0],key,base64.b64decode(original.split(",")[1])))
            def post(path,data,who,status=200):
                r=client.post(path,json=data,headers=who)
                self.assertEqual(r.status_code,status,r.text)
                return r.json()
            endpoint="/api/desktop/food-images"
            device=post("/api/desktop/connect",{"name":"Test"},headers[0])
            bearer={"Authorization":"Bearer "+device["token"]}
            old={"imageGenerationSupported":True}
            new={**old,"foodImageGenerationSupported":True}
            post("/api/desktop/poll",old,bearer)
            args={"deviceId":device["deviceId"],"foodKey":key,"description":"","requestId":uuid4().hex}
            self.assertFalse(client.get(endpoint+"/devices",headers=headers[0]).json()["devices"][0]["imageGenerationSupported"])
            post(endpoint+"/jobs",args,headers[0],409)
            post("/api/desktop/poll",new,bearer)
            post(endpoint+"/jobs",args,headers[1],403)
            post(endpoint+"/jobs",{**args,"foodKey":private_key},headers[0],404)
            job=post(endpoint+"/jobs",args,headers[0])
            self.assertTrue(post(endpoint+"/jobs",args,headers[0])["replayed"])
            self.assertIsNone(post("/api/desktop/poll",old,bearer)["job"])
            pulled=post("/api/desktop/poll",new,bearer)["job"]
            self.assertEqual(pulled["kind"],"food_image_generation")
            self.assertEqual(pulled["imageGeneration"],{"name":name,"description":""})
            self.assertIsNone(pulled["image"])
            self.assertEqual(pulled["history"],[])
            status=client.get(endpoint+"/jobs/"+job["id"],headers=headers[0]).json()
            self.assertEqual(status["stage"],"preparing")
            post("/api/desktop/poll",{**new,"busy":True,"jobId":job["id"],"imageStage":"generating"},bearer)
            status=client.get(endpoint+"/jobs/"+job["id"],headers=headers[0]).json()
            self.assertEqual(status["stage"],"generating")
            self.assertGreaterEqual(status["elapsedSeconds"],0)
            post("/api/desktop/results/"+job["id"],{"image":generation},bearer,409)
            draft=post(endpoint+"/results/"+job["id"],{"image":generation},bearer)
            self.assertEqual(draft["status"],"draft")
            self.assertEqual(client.get(draft["previewUrl"],headers=headers[1]).status_code,403)
            self.assertEqual(client.get(draft["previewUrl"],headers=headers[2]).status_code,404)
            self.assertEqual(client.get(draft["previewUrl"],headers=headers[0]).status_code,200)
            with db.connection() as conn:
                self.assertIsNone(conn.execute("SELECT food_key FROM public_food_image WHERE food_key=%s",(key,)).fetchone())
            post(endpoint+"/jobs/"+job["id"]+"/publish",{},headers[2],404)
            post(endpoint+"/jobs/"+job["id"]+"/publish",{},headers[0])
            rows=client.get("/api/plugins/xixi-body/food-library",params={"q":name},headers=headers[1]).json()["foods"]
            row=next(item for item in rows if item["catalogKey"]==key)
            self.assertTrue(row["publicFood"])
            self.assertTrue(row["publicImage"].startswith("/ui/public-food-image?"))
            url="/api/plugins/xixi-body"+row["image"]
            first=client.get(url,headers=headers[1])
            self.assertEqual(first.status_code,200)
            self.assertEqual(first.headers["content-type"],"image/jpeg")
            args.update(description="保留食物外观",requestId=uuid4().hex)
            next_job=post(endpoint+"/jobs",args,headers[0])
            pulled=post("/api/desktop/poll",new,bearer)["job"]
            self.assertTrue(pulled["image"].startswith("data:image/jpeg;base64,"))
            self.assertEqual(pulled["imageGeneration"]["description"],args["description"])
            post(endpoint+"/results/"+next_job["id"],{"image":original},bearer)
            self.assertEqual(client.get(url,headers=headers[1]).content,first.content)
            post(endpoint+"/jobs/"+next_job["id"]+"/publish",{},headers[0])
            self.assertNotEqual(client.get(url,headers=headers[1]).content,first.content)
            with db.connection() as conn:
                old=conn.execute("SELECT jpeg FROM library_image WHERE owner_id=%s AND item_key=%s",(owners[0],key)).fetchone()
                self.assertEqual(bytes(old["jpeg"]),base64.b64decode(original.split(",")[1]))
                rev=conn.execute("SELECT image_bytes FROM public_food_image_revision WHERE food_key=%s",(key,)).fetchone()
                self.assertEqual(bytes(rev["image_bytes"]),first.content)
            messages=client.get("/api/desktop/state",headers=headers[0]).json()["messages"]
            self.assertFalse(any(m["kind"]=="food_image_generation" for m in messages))
