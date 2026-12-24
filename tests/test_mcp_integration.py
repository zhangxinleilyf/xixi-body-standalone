"""Exercise OAuth pairing and MCP tools with a disposable PostgreSQL database."""
import base64
import hashlib
import os
import re
import secrets
import unittest
from html import unescape
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4
from unittest.mock import patch

import pyotp
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient

from backend import auth, totp, db, agent_connections
from backend.main import app


@unittest.skipUnless(os.getenv('MCP_TEST_DATABASE_URL'), 'disposable MCP_TEST_DATABASE_URL required')
class McpIntegration(unittest.TestCase):
    def test_account_scopes_oauth_and_subpath(self):
        origin = 'https://nas.example.test:9573'
        issuer = origin + '/loop-body'
        resource = issuer + '/mcp/agent'
        password = 'disposable-mcp-test-password-123456'
        env = {'DATABASE_URL':os.environ['MCP_TEST_DATABASE_URL'], 'BODY_PUBLIC_MODE':'true',
               'BODY_PUBLIC_ORIGIN':origin, 'BODY_MCP_PUBLIC_URL':resource, 'BODY_TOTP_REQUIRED':'true',
               'BODY_TOTP_KEY':Fernet.generate_key().decode(), 'BODY_PASSWORD':password}
        auth.budgets.clear()
        auth.failures.clear()
        with patch.dict(os.environ, env), TestClient(app, base_url=origin, headers={'Origin':origin}, follow_redirects=False) as client:
            self.assertEqual(client.get('/mcp').status_code,404)
            denied = client.post('/mcp/agent',json={})
            self.assertEqual(denied.status_code,401)
            self.assertIn('/.well-known/oauth-protected-resource/loop-body/mcp/agent', denied.headers['WWW-Authenticate'])
            with db.connection() as conn:
                user=conn.execute("SELECT * FROM standalone_user WHERE owner_id='master'").fetchone()
                credential=totp.provision(conn,user)
            self.assertEqual(client.post('/api/auth/login',json={'username':'body','password':password,'totpCode':pyotp.TOTP(credential['secret']).now()}).status_code,200)
            connection_data=client.get('/api/auth/ai-connections').json()
            self.assertEqual(connection_data['serverUrl'],resource)
            self.assertTrue(connection_data['scanAvailable'])
            read=client.post('/api/auth/ai-connections',json={'agent':'codex','scopes':['read']}).json()
            write=client.post('/api/auth/ai-connections',json={'agent':'codex','scopes':['read','write']}).json()
            def rpc(token,method,params=None):
                response=client.post('/mcp/agent',headers={'Authorization':'Bearer '+token,'Accept':'application/json, text/event-stream'},json={'jsonrpc':'2.0','id':1,'method':method,'params':params or {}})
                return response
            def tool(token,name,args):
                return rpc(token,'tools/call',{'name':name,'arguments':args}).json()['result']
            init=rpc(read['token'],'initialize',{'protocolVersion':'2025-11-25'}).json()['result']
            self.assertEqual(init['serverInfo']['icons'][0]['src'],issuer+'/mark.png')
            names={t['name'] for t in rpc(read['token'],'tools/list').json()['result']['tools']}
            self.assertIn('get_day',names);self.assertNotIn('log_water',names)
            args={'date':'2026-12-20','requestId':'mcp-test-water','ml':500}
            self.assertTrue(tool(read['token'],'log_water',args)['isError'])
            self.assertTrue(tool(write['token'],'log_water',args)['structuredContent']['ok'])
            self.assertTrue(tool(write['token'],'log_water',args)['structuredContent']['replayed'])
            self.assertEqual(tool(read['token'],'get_day',{'date':'2026-12-20'})['structuredContent']['water'],500)
            writer = write['token']
            tools = {t['name']: t for t in rpc(writer, 'tools/list').json()['result']['tools']}
            self.assertIn('update_meal_nutrients', tools)
            self.assertNotIn('update_meal_nutrients', names)
            fields = tools['log_meal']['inputSchema']['$defs']['MealItem']['properties']
            self.assertIn('mg', str(fields['sodium_mg']))
            self.assertIn('糖', str(fields['sugar_g']))
            meal = {'date': args['date'], 'requestId': str(uuid4()), 'meal': 'snack',
                    'items': [{'name': 'yogurt', 'amount': 150, 'unit': 'g', 'kcal': 108,
                               'sodium_mg': 90, 'sugar_g': 6.2}]}
            receipt = tool(writer, 'log_meal', meal)['structuredContent']['nutrients'][0]
            patch_args = {'date': args['date'], 'entryId': receipt['entryId'], 'sodium_mg': 105}
            self.assertTrue(tool(read['token'], 'update_meal_nutrients', patch_args)['isError'])
            saved = tool(writer, 'update_meal_nutrients', patch_args)['structuredContent']
            self.assertEqual(saved['sodium_mg'], 105)
            day = tool(read['token'], 'get_day', {'date': args['date']})['structuredContent']
            item = next(row for row in day['meals']['snack']['items'] if row['id'] == receipt['entryId'])
            self.assertEqual((item['sodium_mg'], item['sugar_g'], item['kcal']), (105, 6.2, 108))
            # Actual authenticated HTTP MCP path: preview with read scope, then apply with write scope.
            source_name, target_name = '测试站姿侧平举', '测试侧平举'
            with db.connection() as conn:
                for name in (source_name,target_name):
                    conn.execute("INSERT INTO exercise(owner_id,name,muscle,equipment,created_at) VALUES ('master',%s,'肩','哑铃',0)",(name,))
            workout = {'date':args['date'], 'requestId':uuid4().hex, 'title':'测试历史替换',
                       'exercises':[{'name':source_name,'muscle':'肩','equipment':'哑铃',
                                     'sets':[{'weight':15,'reps':10,'rpe':8}]},
                                    {'name':target_name,'muscle':'肩','equipment':'哑铃',
                                     'sets':[{'weight':10,'reps':12}]}]}
            self.assertTrue(tool(writer,'log_workout',workout)['structuredContent']['ok'])
            replacement = {'sourceName':source_name,'targetName':target_name,'scope':'all'}
            preview = tool(read['token'],'preview_workout_exercise_replacement',replacement)['structuredContent']
            self.assertEqual(preview['matchedSets'],1)
            self.assertTrue(preview['canApply'])
            patch_exercise = {**replacement,'planToken':preview['planToken']}
            self.assertTrue(tool(read['token'],'replace_workout_exercise',patch_exercise)['isError'])
            result = tool(writer,'replace_workout_exercise',patch_exercise)['structuredContent']
            self.assertEqual(result['movedSets'],1)
            self.assertEqual(tool(read['token'],'preview_workout_exercise_replacement',replacement)
                             ['structuredContent']['matchedSets'],0)
            self.assertFalse(tool(writer,'replace_workout_exercise',patch_exercise)['structuredContent']['changed'])
            other_id=str(uuid4())
            with db.connection() as conn:
                conn.execute("INSERT INTO standalone_user(owner_id,username,display_name,password_hash,role,created_at) VALUES (%s,%s,'other','disabled','member',0)",(other_id,other_id))
                _,other_token=agent_connections.issue_connection(conn,other_id,'codex',['read'],resource)
            self.assertEqual(tool(other_token,'get_day',{'date':'2026-12-20'})['structuredContent']['water'],0)
            self.assertIsNone(agent_connections.authenticate_agent(read['token'],origin+'/wrong/mcp/agent'))
            self.assertEqual(client.request('DELETE','/api/auth/ai-connections/'+read['connection']['id'],json={}).status_code,200)
            self.assertEqual(rpc(read['token'],'tools/list').status_code,401)
            metadata=client.get('/.well-known/oauth-authorization-server').json()
            self.assertEqual(metadata['issuer'],issuer)
            callback='https://chatgpt.com/connector_platform_oauth_redirect'
            reg=client.post('/oauth/register',json={'redirect_uris':[callback],'token_endpoint_auth_method':'none'})
            self.assertEqual(reg.status_code,201,reg.text);client_id=reg.json()['client_id']
            verifier=secrets.token_urlsafe(48)
            challenge=base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip('=')
            params={'client_id':client_id,'redirect_uri':callback,'response_type':'code','resource':resource,'scope':'read','state':'test-state','code_challenge':challenge,'code_challenge_method':'S256'}
            page=client.get('/oauth/authorize',params=params)
            self.assertEqual(page.status_code,200,page.text)
            self.assertIn('src="./pairing.js"',page.text)
            id_=re.search(r'data-pairing="([^"]+)"',page.text).group(1)
            poll=re.search(r'data-poll-token="([^"]+)"',page.text).group(1)
            scan=unescape(re.search(r'<a href="([^"]+)"',page.text).group(1))
            self.assertEqual(urlsplit(scan).path,'/loop-body/')
            proof=parse_qs(urlsplit(scan).fragment)['scan_token'][0]
            self.assertEqual(client.post('/oauth/pairing/'+id_,json={'poll_token':poll}).json()['status'],'pending')
            self.assertEqual(client.get('/api/agent-pairing/'+id_,headers={'X-Loop-Body-Scan-Proof':proof}).status_code,200)
            self.assertEqual(client.post('/api/agent-pairing/'+id_+'/approve',json={'scan_token':proof}).status_code,200)
            redirect=client.post('/oauth/pairing/'+id_,json={'poll_token':poll}).json()['redirect_url']
            query=parse_qs(urlsplit(redirect).query)
            self.assertEqual(query['iss'],[issuer]);self.assertEqual(query['state'],['test-state'])
            form={'grant_type':'authorization_code','client_id':client_id,'redirect_uri':callback,'resource':resource,'code':query['code'][0],'code_verifier':verifier}
            self.assertEqual(client.post('/oauth/token',data={**form,'resource':'https://wrong.example/mcp'}).status_code,400)
            self.assertEqual(client.post('/oauth/token',data={**form,'code_verifier':'x'*43}).status_code,400)
            exchange=client.post('/oauth/token',data=form);self.assertEqual(exchange.status_code,200,exchange.text)
            oauth_token=exchange.json()['access_token']
            self.assertEqual(rpc(oauth_token,'tools/list').status_code,200)
            self.assertTrue(tool(oauth_token,'log_water',args)['isError'])
            self.assertEqual(client.post('/oauth/token',data=form).status_code,400)
            with db.connection() as conn:
                auth.revoke(conn, 'master')
            self.assertEqual(rpc(oauth_token,'tools/list').status_code,401)
            self.assertEqual(rpc(write['token'],'tools/list').status_code,401)


if __name__ == '__main__':
    unittest.main()
