"""Personal exercise illustrations: isolated HTTP lifecycle and connector compatibility."""
import os,secrets,unittest
from io import BytesIO
from uuid import uuid4
from unittest.mock import patch
from PIL import Image
from fastapi.testclient import TestClient
from backend import auth,db
from backend.main import app
from test_public_exercise_images import image_url

@unittest.skipUnless(os.getenv("PERSONAL_IMAGE_TEST_DATABASE_URL"),"requires disposable PostgreSQL")
class PersonalImageJobs(unittest.TestCase):
    def test_personal_job(self):
        origin="https://loopbody.example.test"
        env={"DATABASE_URL":os.environ["PERSONAL_IMAGE_TEST_DATABASE_URL"],"BODY_PUBLIC_MODE":"true",
             "BODY_PUBLIC_ORIGIN":origin,"BODY_DESKTOP_RECORDING_ENABLED":"1","BODY_PASSWORD":"disposable-personal-image-password"}
        with patch.dict(os.environ,env),TestClient(app,base_url=origin) as c:
            owners=[uuid4().hex for _ in range(2)]
            headers=[]
            with db.connection() as conn:
                for owner in owners:
                    auth.insert_account(conn,owner,owner,"Test","disabled","member")
                    token=secrets.token_urlsafe(32)
                    conn.execute("INSERT INTO standalone_session VALUES (%s,%s,%s,%s)",(auth.digest(token),owner,0,auth.now()+60000))
                    headers.append({"Origin":origin,"Cookie":f"{auth.cookie_name()}={token}"})
                rid=conn.execute("INSERT INTO exercise(owner_id,name,created_at,equipment,muscle,met) VALUES (%s,%s,0,'test','test',5) RETURNING id",(owners[0],"Personal_"+owners[0])).fetchone()["id"]
                imported=conn.execute("INSERT INTO exercise(owner_id,name,created_at,reference_imported) VALUES (%s,%s,0,1) RETURNING id",(owners[0],"External_"+owners[0])).fetchone()["id"]
                pid=conn.execute("INSERT INTO public_exercise(name,created_at) VALUES (%s,0) RETURNING id",("Shared_"+owners[0],)).fetchone()["id"]
                public=conn.execute("INSERT INTO exercise(owner_id,name,created_at,public_exercise_id) VALUES (%s,%s,0,%s) RETURNING id",(owners[0],"Shared_"+owners[0],pid)).fetchone()["id"]
            def post(path,data,who,code=200):
                r=c.post(path,json=data,headers=who)
                self.assertEqual(r.status_code,code,r.text);return r.json()
            manual=f"/api/personal/exercises/{rid}/image"
            info=c.get(manual,headers=headers[0]);self.assertEqual(info.status_code,200,info.text)
            saved=post(manual,{"image":image_url(True),"expectedDigest":info.json()["digest"]},headers[0])
            self.assertEqual(saved["mediaType"],"image/webp")
            content=c.get(saved["image"],headers=headers[0]);self.assertEqual(content.status_code,200)
            with Image.open(BytesIO(content.content)) as im:self.assertEqual(im.n_frames,2)
            self.assertEqual(c.get(saved["image"],headers=headers[1]).status_code,404)
            for denied in (imported,public):
                self.assertEqual(c.get(f"/api/personal/exercises/{denied}/image",headers=headers[0]).status_code,404)
            endpoint="/api/desktop/exercise-images"
            devices=[post("/api/desktop/connect",{"name":"Test"},h) for h in headers]
            bears=[{"Authorization":"Bearer "+d["token"]} for d in devices]
            for bear in bears:post("/api/desktop/poll",{"imageGenerationSupported":True},bear)
            args={"deviceId":devices[0]["deviceId"],"exerciseId":rid,"description":"","requestId":uuid4().hex,"scope":"personal"}
            post(endpoint+"/jobs",{**args,"scope":"public"},headers[0],403)
            post(endpoint+"/jobs",args,headers[1],404)
            job=post(endpoint+"/jobs",args,headers[0])
            pulled=post("/api/desktop/poll",{"imageGenerationSupported":True},bears[0])["job"]
            self.assertEqual(pulled["id"],job["id"]);self.assertTrue(pulled["image"].startswith("data:image/jpeg;base64,"))
            self.assertEqual(pulled["imageGeneration"]["description"],"")
            post(endpoint+"/results/"+job["id"],{"image":image_url()},bears[1],404)
            result=post(endpoint+"/results/"+job["id"],{"image":image_url()},bears[0]);self.assertEqual(result["status"],"draft")
            self.assertEqual(c.get(result["previewUrl"],headers=headers[1]).status_code,404)
            self.assertEqual(c.get(saved["image"],headers=headers[0]).content,content.content)
            pub=endpoint+"/jobs/"+job["id"]+"/publish?scope=personal"
            post(pub,{},headers[1],404);self.assertTrue(post(pub,{},headers[0])["published"])
            self.assertNotEqual(c.get(saved["image"],headers=headers[0]).content,content.content)
            with db.connection() as conn:
                self.assertEqual(conn.execute("SELECT count(*) n FROM personal_exercise_image_revision WHERE exercise_id=%s",(rid,)).fetchone()["n"],1)
                self.assertFalse(conn.execute("SELECT 1 FROM public_exercise_image WHERE public_exercise_id=%s",(pid,)).fetchone())
