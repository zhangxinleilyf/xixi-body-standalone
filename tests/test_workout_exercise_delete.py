import os
import secrets
import unittest
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient
from backend import auth, db
from backend.main import app


@unittest.skipUnless(os.getenv("DELETE_TEST_DATABASE_URL"), "requires disposable PostgreSQL")
class DeleteWorkoutExercise(unittest.TestCase):
    def test_delete_only_one_exercise_and_keep_records_separate(self):
        origin = "https://delete-exercise.example.test"
        prefix = "/api/plugins/xixi-body"
        day = "2026-12-22"
        env = {"DATABASE_URL": os.environ["DELETE_TEST_DATABASE_URL"],
               "BODY_PUBLIC_MODE": "true", "BODY_PUBLIC_ORIGIN": origin,
               "BODY_PASSWORD": "disposable-delete-exercise-password",
               "BODY_TOTP_REQUIRED": "false"}
        with patch.dict(os.environ, env), TestClient(app, base_url=origin) as client:
            owner, other = uuid4().hex, uuid4().hex
            sessions = {}
            with db.connection() as conn:
                for account in (owner, other):
                    auth.insert_account(conn, account, account, "Test", "disabled", "member")
                    for readonly in (0, 1):
                        token = secrets.token_urlsafe(32)
                        conn.execute("INSERT INTO standalone_session VALUES (%s,%s,%s,%s)",
                                     (auth.digest(token), account, readonly, auth.now() + 60000))
                        sessions[account, readonly] = {"Origin": origin, "Cookie": f"{auth.cookie_name()}={token}"}
                def exercise(account, name):
                    return conn.execute("INSERT INTO exercise(owner_id,name,created_at) VALUES(%s,%s,0) RETURNING id",
                                        (account,name)).fetchone()["id"]
                def workout(account, date, title):
                    return conn.execute("INSERT INTO workout(owner_id,local_date,title,note,created_at,updated_at) VALUES(%s,%s,%s,'保留备注',0,0) RETURNING id",
                                        (account,date,title)).fetchone()["id"]
                def add(w,e,i,warmup=0):
                    return conn.execute("INSERT INTO workout_set(workout_id,exercise_id,set_index,weight_kg,reps,is_warmup,note) VALUES(%s,%s,%s,10,10,%s,'保留组备注') RETURNING id",
                                        (w,e,i,warmup)).fetchone()["id"]
                target, keep, foreign = exercise(owner,"待删除动作"), exercise(owner,"保留动作"), exercise(other,"待删除动作")
                w, w2, w3, w4 = workout(owner,day,"训练1"),workout(owner,day,"训练2"),workout(owner,"2026-12-21","训练1"),workout(other,day,"训练1")
                doomed = [add(w,target,1),add(w,target,2),add(w,target,3,1)]
                retained = [add(w,keep,1),add(w2,target,1),add(w3,target,1),add(w4,foreign,1)]
                for sid, eid in [(doomed[0],target),(retained[0],keep)]:
                    conn.execute("INSERT INTO pr_event(owner_id,exercise_id,kind,value,achieved_on,set_id,created_at) VALUES(%s,%s,'weight',10,%s,%s,0)",
                                 (owner,eid,day,sid))
                before = conn.execute("SELECT * FROM workout_set WHERE id=ANY(%s) ORDER BY id",(retained,)).fetchall()
            hdr = sessions[owner,0]
            route = f"{prefix}/workouts/{w}/exercises/{target}"
            get = lambda:client.get(prefix+"/workout",params={"date":day},headers=hdr).json()["workout"]
            ui = get()
            self.assertEqual(ui["sets"],4)
            self.assertEqual(next(e for e in ui["workouts"][0]["exercises"] if e["exercise_id"]==target)["name"],"待删除动作")
            self.assertEqual(client.request("DELETE",route,json={},headers=sessions[other,0]).status_code,404)
            self.assertEqual(client.request("DELETE",route,json={},headers=sessions[owner,1]).status_code,403)
            self.assertEqual(client.request("DELETE",f"{prefix}/workouts/{w}/exercises/{foreign}",json={},headers=hdr).status_code,404)
            result=client.request("DELETE",route,json={},headers=hdr)
            self.assertEqual(result.status_code,200,result.text)
            self.assertEqual(result.json()["deletedSets"],3)
            self.assertEqual(get()["sets"],2)
            self.assertEqual(client.request("DELETE",route,json={},headers=hdr).status_code,404)
            with db.connection() as conn:
                self.assertEqual(conn.execute("SELECT * FROM workout_set WHERE id=ANY(%s) ORDER BY id",(retained,)).fetchall(),before)
                self.assertEqual(conn.execute("SELECT COUNT(*) n FROM workout_set WHERE id=ANY(%s)",(doomed,)).fetchone()["n"],0)
                self.assertEqual(conn.execute("SELECT COUNT(*) n FROM exercise WHERE id=%s",(target,)).fetchone()["n"],1)
                self.assertEqual(conn.execute("SELECT set_id FROM pr_event WHERE owner_id=%s",(owner,)).fetchall(),[{"set_id":retained[0]}])
            self.assertEqual(client.request("DELETE",f"{prefix}/workouts/{w}/exercises/{keep}",json={},headers=hdr).status_code,200)
            latest=get()
            self.assertEqual(latest["sets"],1)
            self.assertEqual(latest["workouts"][0]["exercises"],[])
            self.assertEqual(latest["workouts"][0]["note"],"保留备注")
