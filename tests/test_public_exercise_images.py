# -*- coding: utf-8 -*-
"""Integration of public image drafts, animated upload, device lease and publication."""
import base64
import os
import secrets
import unittest
from io import BytesIO
from uuid import uuid4
from unittest.mock import patch

from PIL import Image
from fastapi.testclient import TestClient

from backend import auth, db, repo
from backend.main import app


def image_url(animated=False,color=(120,80,60)):
    buffer=BytesIO()
    first=Image.new("RGB",(256,256),color)
    if animated:
        second=Image.new("RGB",(256,256),(10,100,210))
        first.save(buffer,"GIF",save_all=True,append_images=[second],duration=[150,200],loop=0)
        mime="gif"
    else:
        first.save(buffer,"JPEG")
        mime="jpeg"
    return "data:image/"+mime+";base64,"+base64.b64encode(buffer.getvalue()).decode()


@unittest.skipUnless(os.getenv("PUBLIC_IMAGE_TEST_DATABASE_URL"),"requires disposable PostgreSQL")
class PublicImageJobs(unittest.TestCase):
    def test_public_animation_generation_draft_publish_and_account_guard(self):
        origin="https://loopbody.example.test"
        env={"DATABASE_URL":os.environ["PUBLIC_IMAGE_TEST_DATABASE_URL"],"BODY_PUBLIC_MODE":"true",
             "BODY_PUBLIC_ORIGIN":origin,"BODY_DESKTOP_RECORDING_ENABLED":"1",
             "BODY_PASSWORD":"disposable-public-image-test-password"}
        with patch.dict(os.environ,env),TestClient(app,base_url=origin) as client:
            owners=[uuid4().hex for _ in range(3)]
            headers=[]
            with db.connection() as conn:
                for owner,role in zip(owners,["admin","member","admin"]):
                    auth.insert_account(conn,owner,owner,"Test","disabled",role)
                    token=secrets.token_urlsafe(32)
                    conn.execute("INSERT INTO standalone_session VALUES (%s,%s,%s,%s)",
                                 (auth.digest(token),owner,0,auth.now()+60000))
                    headers.append({"Origin":origin,"Cookie":f"{auth.cookie_name()}={token}"})
            name="公开生图测试"+uuid4().hex
            def post(path,data,who,status=200):
                r=client.post(path,json=data,headers=who)
                self.assertEqual(r.status_code,status,r.text)
                return r.json()
            exercise=post("/api/admin/exercises",{"name":name,"requestId":uuid4().hex,"muscle":"肩",
                "equipment":"哑铃","met":5,"primary_muscles":["side_delts"]},headers[0])["item"]
            exid=exercise["id"]
            raw=image_url(color=(245,30,20)).split(",",1)[1]
            with db.connection() as conn:
                # A personal attachment must not be promoted or sent as public reference.
                conn.execute("INSERT INTO library_image(owner_id,kind,item_key,jpeg) VALUES (%s,'exercise',%s,%s)",
                             (owners[0],name,base64.b64decode(raw)))
            endpoint="/api/desktop/exercise-images"
            device=post("/api/desktop/connect",{"name":"Test"},headers[0])
            other_device=post("/api/desktop/connect",{"name":"Other"},headers[2])
            bearer={"Authorization":"Bearer "+device["token"]}
            other_bearer={"Authorization":"Bearer "+other_device["token"]}
            post("/api/desktop/poll",{},bearer)
            args={"deviceId":device["deviceId"],"exerciseId":exid,"description":"","requestId":uuid4().hex}
            post(endpoint+"/jobs",args,headers[0],409)
            post("/api/desktop/poll",{"imageGenerationSupported":True},bearer)
            post(endpoint+"/jobs",args,headers[1],403)
            job=post(endpoint+"/jobs",args,headers[0])
            self.assertTrue(post(endpoint+"/jobs",args,headers[0])["replayed"])
            pulled=post("/api/desktop/poll",{"imageGenerationSupported":True},bearer)["job"]
            self.assertEqual(pulled["id"],job["id"])
            self.assertIsNone(pulled["image"])
            self.assertEqual(pulled["history"],[])
            self.assertEqual(pulled["imageGeneration"],{"name":name,"description":""})
            post(endpoint+"/jobs/"+job["id"]+"/cancel",{},headers[0])
            post(endpoint+"/results/"+job["id"],{"image":image_url()},bearer)
            # A public action with user training history still permits replacing its public photo.
            workout=repo.log_workout(owners[1],{"date":"2026-12-23","title":"测试","exercises":[
                {"name":name,"sets":[{"weight":10,"reps":10}]}]})
            info=client.get(f"/api/admin/exercises/{exid}/image",headers=headers[0]).json()
            self.assertFalse(info["hasImage"])
            upload={"image":image_url(animated=True),"expectedDigest":info["digest"]}
            post(f"/api/admin/exercises/{exid}/image",upload,headers[1],403)
            saved=post(f"/api/admin/exercises/{exid}/image",upload,headers[0])
            self.assertEqual(saved["mediaType"],"image/webp")
            image_path="/api/plugins/xixi-body"+saved["image"]
            downloaded=client.get(image_path,headers=headers[1])
            self.assertEqual(downloaded.status_code,200)
            self.assertEqual(downloaded.headers["content-type"],"image/webp")
            with Image.open(BytesIO(downloaded.content)) as source:
                self.assertEqual(source.n_frames,2)
            member=client.get("/api/plugins/xixi-body/exercises",headers=headers[1]).json()
            self.assertTrue(next(x for x in member["exercises"] if x["name"]==name)["image"].startswith("/ui/public-exercise-image/"))
            args={**args,"description":"强调肩部肌群","requestId":uuid4().hex}
            job=post(endpoint+"/jobs",args,headers[0])
            pulled=post("/api/desktop/poll",{"imageGenerationSupported":True},bearer)["job"]
            self.assertEqual(pulled["imageGeneration"]["description"],args["description"])
            self.assertTrue(pulled["image"].startswith("data:image/jpeg;base64,"))
            post(endpoint+"/results/"+job["id"],{"image":image_url()},other_bearer,404)
            result=post(endpoint+"/results/"+job["id"],{"image":image_url()},bearer)
            self.assertEqual(result["status"],"draft")
            self.assertEqual(client.get(result["previewUrl"],headers=headers[1]).status_code,403)
            self.assertEqual(client.get(result["previewUrl"],headers=headers[0]).status_code,200)
            self.assertEqual(client.get(image_path,headers=headers[1]).content,downloaded.content)
            post(endpoint+"/jobs/"+job["id"]+"/publish",{},headers[2],404)
            self.assertTrue(post(endpoint+"/jobs/"+job["id"]+"/publish",{},headers[0])["published"])
            now_image=client.get("/api/plugins/xixi-body/ui/public-exercise-image/"+str(exid),headers=headers[1])
            self.assertEqual(now_image.headers["content-type"],"image/jpeg")
            self.assertNotEqual(now_image.content,downloaded.content)
            with db.connection() as conn:
                old=conn.execute("SELECT jpeg FROM library_image WHERE owner_id=%s AND item_key=%s",(owners[0],name)).fetchone()
                self.assertEqual(bytes(old["jpeg"]),base64.b64decode(raw))
                self.assertEqual(conn.execute("SELECT count(*) AS n FROM workout_set WHERE workout_id=%s",
                                              (workout["workoutId"],)).fetchone()["n"],1)
                self.assertEqual(conn.execute("SELECT count(*) AS n FROM public_exercise_image_revision WHERE public_exercise_id=%s",
                                              (exid,)).fetchone()["n"],1)
            # Draft recovers after closing UI, and a concurrent public upload invalidates it.
            args={**args,"requestId":uuid4().hex}
            next_job=post(endpoint+"/jobs",args,headers[0])
            active=client.get(endpoint+"/jobs",params={"exerciseId":exid},headers=headers[0]).json()
            self.assertEqual(active["job"]["id"],next_job["id"])
            post("/api/desktop/poll",{"imageGenerationSupported":True},bearer)
            post(endpoint+"/results/"+next_job["id"],{"image":image_url(color=(1,2,3))},bearer)
            info=client.get(f"/api/admin/exercises/{exid}/image",headers=headers[2]).json()
            post(f"/api/admin/exercises/{exid}/image",
                 {"image":image_url(color=(100,120,160)),"expectedDigest":info["digest"]},headers[2])
            newest=client.get("/api/plugins/xixi-body/ui/public-exercise-image/"+str(exid),headers=headers[1]).content
            post(endpoint+"/jobs/"+next_job["id"]+"/publish",{},headers[0],409)
            self.assertEqual(client.get("/api/plugins/xixi-body/ui/public-exercise-image/"+str(exid),headers=headers[1]).content,newest)
            post(endpoint+"/jobs/"+next_job["id"]+"/cancel",{},headers[0])
            messages=client.get("/api/desktop/state",headers=headers[0]).json()["messages"]
            self.assertFalse(any(m["kind"]=="exercise_image_generation" for m in messages))
