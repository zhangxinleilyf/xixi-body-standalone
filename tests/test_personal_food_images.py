"""Personal food images: real HTTP, owner isolation and explicit publish."""
import base64
import os
import secrets
import unittest
from uuid import uuid4
from unittest.mock import patch
from fastapi.testclient import TestClient
from backend import api, auth, db
from backend.main import app
from test_public_food_images import picture


@unittest.skipUnless(os.getenv("PUBLIC_IMAGE_TEST_DATABASE_URL"), "requires disposable PostgreSQL")
class PersonalFoodImages(unittest.TestCase):
    def test_owner_private_images_upload_generate_and_publish(self):
        origin = "https://loopbody.example.test"
        env = {"DATABASE_URL": os.environ["PUBLIC_IMAGE_TEST_DATABASE_URL"], "BODY_PUBLIC_MODE": "true",
               "BODY_PUBLIC_ORIGIN": origin, "BODY_DESKTOP_RECORDING_ENABLED": "1",
               "BODY_PASSWORD": "disposable-personal-food-test-password"}
        name = "个人食物" + uuid4().hex
        first, second = picture("red"), picture("blue")
        with patch.dict(os.environ, env), patch.dict(api.FOOD_REFERENCE, {name: {}}), TestClient(app, base_url=origin) as client:
            owners = [uuid4().hex, uuid4().hex]
            headers = []
            ids = []
            with db.connection() as conn:
                for owner in owners:
                    auth.insert_account(conn, owner, owner, "Test", "disabled", "member")
                    token = secrets.token_urlsafe(32)
                    conn.execute("INSERT INTO standalone_session VALUES (%s,%s,%s,%s)",
                                 (auth.digest(token), owner, 0, auth.now()+60000))
                    headers.append({"Origin": origin, "Cookie": f"{auth.cookie_name()}={token}"})
                    ids.append(conn.execute("""INSERT INTO food(owner_id,name,source,kcal,created_at,updated_at)
                                            VALUES (%s,%s,'custom',123,0,0) RETURNING id""",(owner,name)).fetchone()["id"])
            def post(path, data, who, status=200):
                r = client.post(path, json=data, headers=who)
                self.assertEqual(r.status_code,status,r.text)
                return r.json()
            paths = [f"/api/personal/foods/{i}/image" for i in ids]
            self.assertEqual(client.get(paths[0],headers=headers[1]).status_code,404)
            digest = client.get(paths[0],headers=headers[0]).json()["digest"]
            post(paths[0], {"image":first,"expectedDigest":digest}, headers[0])
            content=client.get(paths[0]+"/content",headers=headers[0])
            self.assertEqual(content.status_code,200)
            self.assertEqual(client.get(paths[0]+"/content",headers=headers[1]).status_code,404)
            device=post("/api/desktop/connect",{"name":"Test"},headers[0])
            bearer={"Authorization":"Bearer "+device["token"]}
            capability={"imageGenerationSupported":True,"foodImageGenerationSupported":True}
            post("/api/desktop/poll",capability,bearer)
            endpoint="/api/desktop/food-images"
            args={"scope":"personal","deviceId":device["deviceId"],"foodKey":"personal:"+str(ids[0]),
                  "description":"保留外观","requestId":uuid4().hex}
            post(endpoint+"/jobs",{**args,"foodKey":"personal:"+str(ids[1]),"requestId":uuid4().hex},headers[0],404)
            post(endpoint+"/jobs",{**args,"scope":"public","foodKey":api.food_key(name)},headers[0],403)
            job=post(endpoint+"/jobs",args,headers[0])
            self.assertTrue(post(endpoint+"/jobs",args,headers[0])["replayed"])
            pulled=post("/api/desktop/poll",capability,bearer)["job"]
            self.assertEqual(pulled["imageGeneration"],{"name":name,"description":"保留外观"})
            self.assertTrue(pulled["image"].startswith("data:image/jpeg;base64,"))
            self.assertEqual(pulled["history"],[])
            draft=post(endpoint+"/results/"+job["id"],{"image":second},bearer)
            self.assertEqual(draft["scope"],"personal")
            self.assertEqual(client.get(draft["previewUrl"],headers=headers[1]).status_code,404)
            self.assertEqual(client.get(draft["previewUrl"],headers=headers[0]).status_code,200)
            self.assertEqual(client.get(paths[0]+"/content",headers=headers[0]).content,content.content)
            publish=endpoint+"/jobs/"+job["id"]+"/publish?scope=personal"
            post(publish,{},headers[1],404)
            post(publish,{},headers[0])
            self.assertNotEqual(client.get(paths[0]+"/content",headers=headers[0]).content,content.content)
            self.assertEqual(client.get(paths[1]+"/content",headers=headers[1]).status_code,404)
            query="/api/plugins/xixi-body/food-library"
            private=client.get(query,params={"q":name,"scope":"personal"},headers=headers[0]).json()["foods"][0]
            self.assertTrue(private["image"].startswith(paths[0]+"/content"))
            public=client.get(query,params={"q":name,"scope":"public"},headers=headers[0]).json()["foods"][0]
            self.assertFalse(public.get("image"))
            self.assertEqual(private["kcal"],123)
            with db.connection() as conn:
                self.assertEqual(conn.execute("SELECT COUNT(*) AS n FROM personal_food_image_revision WHERE food_id=%s",(ids[0],)).fetchone()["n"],1)
                self.assertIsNone(conn.execute("SELECT food_key FROM public_food_image WHERE food_key=%s",(api.food_key(name),)).fetchone())
