import os
import secrets
import unittest
from unittest.mock import patch
from uuid import uuid4
from fastapi.testclient import TestClient
from backend import auth, db, mcp, records, review_jobs
from backend.main import app
from backend.food_lookup import search


@unittest.skipUnless(os.getenv('SERVING_TEST_DATABASE_URL'),'disposable PostgreSQL required')
class ServingFood(unittest.TestCase):
    def test_portion_catalog_record_edit_publish(self):
        origin='https://servings.example.test'; panel='/api/plugins/xixi-body'
        env={'DATABASE_URL':os.environ['SERVING_TEST_DATABASE_URL'],'BODY_PUBLIC_MODE':'true','BODY_PUBLIC_ORIGIN':origin,
             'BODY_PASSWORD':'disposable-serving-test-password','BODY_TOTP_REQUIRED':'false'}
        with patch.dict(os.environ,env), TestClient(app,base_url=origin) as c:
            owner,other=uuid4().hex,uuid4().hex
            headers={}
            with db.connection() as conn:
                for uid,role in ((owner,'admin'),(other,'member')):
                    auth.insert_account(conn,uid,uid,'Test','disabled',role)
                    token=secrets.token_urlsafe(32)
                    conn.execute('INSERT INTO standalone_session VALUES (%s,%s,0,%s)',(auth.digest(token),uid,auth.now()+60000))
                    headers[uid]={'Origin':origin,'Cookie':f'{auth.cookie_name()}={token}'}
            h=headers[owner]
            body={'requestId':uuid4().hex,'name':'测试整碗'+owner,'base_unit':'serving','kcal':550,'carbs':76,'protein':29,'fat':14}
            self.assertEqual(c.post(panel+'/food-library',json={**body,'base_unit':'g'},headers=h).status_code,422)
            self.assertEqual(c.post(panel+'/food-library',json={**body,'serving_grams':100},headers=h).status_code,422)
            result=c.post(panel+'/food-library',json=body,headers=h)
            self.assertEqual(result.status_code,201,result.text)
            f=result.json()['item']; self.assertEqual(f['base_unit'],'serving');self.assertIsNone(f['serving_grams'])
            self.assertTrue(c.post(panel+'/food-library',json=body,headers=h).json()['replayed'])
            tool=search(owner,f['name'])['exact'][0]
            self.assertIsNone(tool['nutritionPer100g']);self.assertEqual(tool['nutritionPerServing']['kcal'],550)
            self.assertEqual(search(other,f['name'])['status'],'no_exact')
            def record(amount,unit='serving'):
                return c.post('/api/v1/meals',json={'date':'2026-12-26','meal':'dinner','items':[{'foodId':f['id'],'name':f['name'],'amount':amount,'unit':unit}]},headers={**h,'Idempotency-Key':uuid4().hex})
            self.assertEqual(record(100,'g').status_code,422)
            result=record(1);self.assertEqual(result.status_code,201,result.text)
            item=result.json()['result']['day']['meals']['dinner']['items'][0]
            self.assertEqual((item['amount'],item['unit'],item['grams'],item['kcal'],item['carbs'],item['protein'],item['fat']),(1,'serving',None,550,76,29,14))
            self.assertEqual(c.patch(panel+f'/entries/{item["id"]}',json={'amount':0.5},headers=h).status_code,200)
            with db.connection() as conn:
                snapshot=conn.execute('SELECT * FROM meal_entry WHERE id=%s',(item['id'],)).fetchone()
                self.assertEqual((snapshot['amount'],snapshot['grams'],snapshot['kcal'],snapshot['carbs']),(0.5,0,275,38))
            self.assertEqual(c.patch(panel+f'/entries/{item["id"]}',json={'amount':100,'unit':'g'},headers=h).status_code,422)
            _, review=review_jobs.snapshot(owner,'week','2026-12-26')
            self.assertEqual((review['foodRecords'][0]['amount'],review['foodRecords'][0]['unit'],review['foodRecords'][0]['grams']),(0.5,'serving',None))
            template=records.create_template(owner,{'name':'整碗测试','date':'2026-12-26','meal':'dinner'})
            self.assertEqual((template['items'][0]['amount'],template['items'][0]['grams'],template['items'][0]['kcal']),(0.5,0,275))
            path=f'/api/personal/catalog/food/{f["id"]}'
            self.assertEqual(c.patch(path,json={'base_unit':'g'},headers=h).status_code,422)
            r=c.patch(path,json={'serving_grams':600},headers=h);self.assertEqual(r.status_code,200,r.text)
            result=record(300,'g');self.assertEqual(result.status_code,201,result.text)
            self.assertEqual(result.json()['result']['day']['meals']['dinner']['items'][-1]['kcal'],275)
            result=mcp.run_tool(owner,['write'],{'name':'log_meal','arguments':{'requestId':uuid4().hex,'date':'2026-12-26','meal':'dinner','items':[{'name':f['name'],'amount':2,'unit':'serving'}]}})
            self.assertFalse(result.get('isError'),result)
            day=mcp.run_tool(owner,['read'],{'name':'get_day','arguments':{'date':'2026-12-26'}})['structuredContent']
            self.assertEqual(day['meals']['dinner']['items'][-1]['kcal'],1100)
            with db.connection() as conn:
                self.assertEqual(conn.execute('SELECT * FROM meal_entry WHERE id=%s',(item['id'],)).fetchone(),snapshot)
            preview=c.get(path+'/publish',headers=h);self.assertEqual(preview.status_code,200,preview.text)
            p=preview.json();self.assertEqual(p['item']['base_unit'],'serving')
            published=c.post(path+'/publish',json={'name':p['item']['name'],'confirmed':True,'definitionDigest':p['definitionDigest'],'imageDigest':p['imageDigest']},headers=h)
            self.assertEqual(published.status_code,200,published.text)
            other_item=search(other,f['name'])['exact'][0];self.assertEqual(other_item['nutritionPerServing']['kcal'],550)
