"""Teres enrichment is additive, owner-scoped, and changes no training facts."""
import os
import secrets
import unittest
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient
from psycopg.types.json import Jsonb
from backend import auth, db, teres_backfill as t
from backend.main import app


class TeresMapping(unittest.TestCase):
    def test_reference_review_and_exclusions(self):
        reference=t.exercise_reference.by_id()
        for rid in t.MAJOR_IDS|t.MINOR_PRIMARY_IDS|t.MINOR_SECONDARY_IDS:
            self.assertIn(rid,reference)
        for rid in ('Leverage_High_Row','Leverage_Iso_Row','Wide-Grip_Lat_Pulldown','Pullups','Face_Pull','Reverse_Flyes_With_External_Rotation','External_Rotation'):
            item=reference[rid]
            row={**item,'reference_id':rid,'primary_muscles':item['primary'],'secondary_muscles':item['secondary']}
            p,s=t.recommendation(row)
            self.assertTrue(set(item['primary'] or [])<=set(p))
            self.assertTrue(set(item['secondary'] or [])<=set(s))
            self.assertIn(t.MAJOR if rid in t.MAJOR_IDS else t.MINOR,p+s)
            self.assertIsNone(t.recommendation({**row,'primary_muscles':p,'secondary_muscles':s}))
        for rid in ('Barbell_Deadlift','Bench_Press_-_Powerlifting','Scapular_Pull-Up','Upright_Cable_Row','Dynamic_Back_Stretch'):
            item=reference[rid]
            self.assertIsNone(t.recommendation({**item,'reference_id':rid,'primary_muscles':item['primary'],'secondary_muscles':item['secondary']}))
        self.assertIsNone(t.recommendation({'name':'自创下拉变化','muscle':'背','primary_muscles':['lats'],'secondary_muscles':[]}))
        self.assertIsNone(t.recommendation({'name':'器械大剪刀下拉','muscle':'背','primary_muscles':['lats',t.MAJOR],'secondary_muscles':[]}))


@unittest.skipUnless(os.getenv('TERES_TEST_DATABASE_URL'),'disposable test database required')
class TeresIntegration(unittest.TestCase):
    def test_public_upgrade_history_and_private_preview_scope(self):
        origin='https://teres.example.test'; panel='/api/plugins/xixi-body'
        env={'DATABASE_URL':os.environ['TERES_TEST_DATABASE_URL'],'BODY_PUBLIC_MODE':'true',
             'BODY_PUBLIC_ORIGIN':origin,'BODY_PASSWORD':'disposable-teres-test-password','BODY_TOTP_REQUIRED':'false'}
        with patch.dict(os.environ,env), TestClient(app,base_url=origin) as client:
            owners=[uuid4().hex,uuid4().hex]; headers={}
            with db.connection() as conn:
                for owner in owners:
                    auth.insert_account(conn,owner,owner,'Test','disabled','member')
                    token=secrets.token_urlsafe(32)
                    conn.execute('INSERT INTO standalone_session VALUES (%s,%s,0,%s)',(auth.digest(token),owner,auth.now()+60000))
                    headers[owner]={'Origin':origin,'Cookie':f'{auth.cookie_name()}={token}'}
                # Simulate an older shared action with existing training and explicit custom metadata.
                public=conn.execute("SELECT id FROM public_exercise WHERE name='高位下拉'").fetchone()['id']
                conn.execute('DELETE FROM meta WHERE key=%s',(t.MARKER,))
                conn.execute('UPDATE public_exercise SET primary_muscles=%s,secondary_muscles=%s WHERE id=%s',(Jsonb(['lats']),Jsonb(['biceps']),public))
                conn.execute('UPDATE exercise SET primary_muscles=%s,secondary_muscles=%s WHERE public_exercise_id=%s',(Jsonb(['lats']),Jsonb(['biceps']),public))
                ex=conn.execute('SELECT id FROM exercise WHERE owner_id=%s AND public_exercise_id=%s',(owners[0],public)).fetchone()['id']
                private=[]
                for owner in owners:
                    private.append(conn.execute("INSERT INTO exercise(owner_id,name,muscle,equipment,primary_muscles,secondary_muscles,created_at) VALUES (%s,'器械大剪刀下拉','背','器械',%s,%s,1) RETURNING id",(owner,Jsonb(['lats']),Jsonb(['biceps']))).fetchone()['id'])
                workout=conn.execute("INSERT INTO workout(owner_id,local_date,title,created_at,updated_at) VALUES (%s,'2026-12-20','测试',0,0) RETURNING id",(owners[0],)).fetchone()['id']
                for eid in (ex,private[0]):
                    conn.execute('INSERT INTO workout_set(workout_id,exercise_id,set_index,weight_kg,reps) VALUES (%s,%s,1,40,10)',(workout,eid))
                before=conn.execute('SELECT * FROM workout_set WHERE workout_id=%s ORDER BY id',(workout,)).fetchall()
            def distribution(mode='secondary'):
                return client.get(panel+'/muscle-distribution',headers=headers[owners[0]],params={'from':'2026-12-20','to':'2026-12-20'}).json()['distribution']['muscles'][mode][t.MAJOR]
            self.assertEqual(distribution(),0)
            t.backfill_public(); self.assertEqual(distribution(),1)
            with db.connection() as conn:
                selected=conn.execute('SELECT primary_muscles,secondary_muscles FROM public_exercise WHERE id=%s',(public,)).fetchone()
                self.assertEqual(selected,{'primary_muscles':['lats'],'secondary_muscles':['biceps',t.MAJOR]})
                self.assertEqual(conn.execute('SELECT secondary_muscles FROM exercise WHERE id=%s',(private[0],)).fetchone()['secondary_muscles'],['biceps'])
            preview=client.post(panel+'/personal-teres-backfill',json={'preview':True},headers=headers[owners[0]]).json()
            self.assertEqual([x['id'] for x in preview['items']],[private[0]])
            self.assertEqual(distribution(),1)
            payload={'confirmed':True,'planToken':preview['planToken']}
            self.assertEqual(client.post(panel+'/personal-teres-backfill',json=payload,headers=headers[owners[1]]).status_code,409)
            result=client.post(panel+'/personal-teres-backfill',json=payload,headers=headers[owners[0]])
            self.assertEqual(result.status_code,200,result.text); self.assertEqual(result.json()['updated'],1)
            self.assertEqual(distribution(),1); self.assertEqual(distribution('primary'),1)
            self.assertEqual(client.post(panel+'/personal-teres-backfill',json=payload,headers=headers[owners[0]]).status_code,409)
            t.backfill_public()
            with db.connection() as conn:
                self.assertEqual(conn.execute('SELECT * FROM workout_set WHERE workout_id=%s ORDER BY id',(workout,)).fetchall(),before)
                self.assertEqual(conn.execute('SELECT secondary_muscles FROM exercise WHERE id=%s',(private[1],)).fetchone()['secondary_muscles'],['biceps'])
                self.assertEqual(conn.execute('SELECT primary_muscles FROM exercise WHERE id=%s',(private[0],)).fetchone()['primary_muscles'],['lats',t.MAJOR])
                self.assertEqual(conn.execute('SELECT secondary_muscles FROM exercise WHERE id=%s',(private[0],)).fetchone()['secondary_muscles'],['biceps'])
