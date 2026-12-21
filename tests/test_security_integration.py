"""Integration tests require an explicitly supplied disposable PostgreSQL database."""
import os
import time
import unittest
from unittest.mock import patch

import pyotp
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient

from backend import auth, totp
from backend.db import connection
from backend.main import app


@unittest.skipUnless(os.getenv('TEST_DATABASE_URL'), 'disposable TEST_DATABASE_URL required')
class SecurityIntegration(unittest.TestCase):
    def test_totp_login_provisioning_and_revocation(self):
        origin = 'https://loop-body.test'
        password = 'disposable-test-password-123456789'
        config = {'DATABASE_URL': os.environ['TEST_DATABASE_URL'], 'BODY_PUBLIC_MODE': 'true',
                  'BODY_PUBLIC_ORIGIN': origin, 'BODY_TOTP_REQUIRED': 'true',
                  'BODY_TOTP_KEY': Fernet.generate_key().decode(), 'BODY_PASSWORD': password,
                  'BODY_TRUST_PROXY_CLIENT': 'false'}
        auth.budgets.clear()
        auth.failures.clear()
        with patch.dict(os.environ, config), TestClient(app, base_url=origin, headers={'Origin': origin}) as client:
            self.assertEqual(client.get('/healthz').status_code, 200)
            self.assertEqual(client.get('/api/auth/captcha').status_code, 404)
            self.assertTrue(client.get('/api/auth/session').json()['totpRequired'])
            self.assertEqual(client.get('/api/users').status_code, 401)
            self.assertEqual(client.get('/mcp').status_code, 404)
            self.assertEqual(client.get('/api/auth/session', headers={'Origin': 'https://wrong.test'}).status_code, 403)
            self.assertEqual(client.get('/api/auth/session', headers={'Host': 'wrong.test'}).status_code, 403)
            self.assertEqual(client.post('/api/auth/login', json={'username': 'body', 'password': password}).status_code, 422)
            with connection() as db:
                root = db.execute("SELECT * FROM standalone_user WHERE username='body'").fetchone()
                credential = totp.provision(db, root)
            generator = pyotp.TOTP(credential['secret'])
            step = int(time.time()) // 30 * 30
            codes = {generator.at(step + n * 30) for n in (-1, 0, 1)}
            invalid = next(f'{i:06d}' for i in range(10) if f'{i:06d}' not in codes)
            payload = {'username': 'body', 'password': password}
            with patch('backend.totp.time.time', return_value=step):
                self.assertEqual(client.post('/api/auth/login', json={**payload, 'totpCode': invalid}).status_code, 401)
                response = client.post('/api/auth/login', json={**payload, 'totpCode': generator.at(step)})
                self.assertEqual(response.status_code, 200, response.text)
                cookie = response.headers['set-cookie'].lower()
                self.assertIn('__host-xixi_session=', cookie)
                self.assertIn('httponly', cookie)
                self.assertIn('secure', cookie)
                self.assertIn('samesite=strict', cookie)
                self.assertIn('max-age=2592000', cookie)
                self.assertTrue(any(c.expires for c in client.cookies.jar if c.name == '__Host-xixi_session'))
                day_ms = 86_400_000
                with connection() as db:
                    db.execute("UPDATE standalone_session SET expires_at=%s WHERE owner_id='master'", (auth.now() + 11 * day_ms,))
                outside_window = client.get('/api/plugins/xixi-body/day')
                self.assertEqual(outside_window.status_code, 200)
                self.assertNotIn('set-cookie', outside_window.headers)
                with connection() as db:
                    expiry = db.execute("SELECT expires_at FROM standalone_session WHERE owner_id='master'").fetchone()['expires_at']
                    self.assertLessEqual(expiry - auth.now(), 11 * day_ms)
                    db.execute("UPDATE standalone_session SET expires_at=%s WHERE owner_id='master'", (auth.now() + 10 * day_ms,))
                passive = client.get('/api/auth/session')
                self.assertEqual(passive.json()['user']['username'], 'body')
                age = int(passive.headers['set-cookie'].split('Max-Age=')[1].split(';')[0])
                self.assertLessEqual(age, 864000)
                with connection() as db:
                    expiry = db.execute("SELECT expires_at FROM standalone_session WHERE owner_id='master'").fetchone()['expires_at']
                self.assertLessEqual(expiry - auth.now(), 10 * day_ms)
                active = client.get('/api/plugins/xixi-body/day')
                self.assertEqual(active.status_code, 200)
                age = int(active.headers['set-cookie'].split('Max-Age=')[1].split(';')[0])
                self.assertGreaterEqual(age, 2591998)
                self.assertLessEqual(age, 2592000)
                with connection() as db:
                    expiry = db.execute("SELECT expires_at FROM standalone_session WHERE owner_id='master'").fetchone()['expires_at']
                    self.assertGreater(expiry - auth.now(), 29 * day_ms)
                    db.execute("UPDATE standalone_session SET expires_at=%s WHERE owner_id='master'", (auth.now() + 9 * day_ms,))
                foreground = client.get('/api/auth/session?activity=1')
                self.assertEqual(foreground.json()['user']['username'], 'body')
                self.assertGreaterEqual(int(foreground.headers['set-cookie'].split('Max-Age=')[1].split(';')[0]), 2591998)
                self.assertEqual(client.post('/api/auth/logout', json={}).status_code, 200)
                self.assertIsNone(client.get('/api/auth/session').json()['user'])
                self.assertEqual(client.post('/api/auth/login', json={**payload, 'totpCode': generator.at(step)}).status_code, 401)
            with patch('backend.totp.time.time', return_value=step + 30):
                self.assertEqual(client.post('/api/auth/login', json={**payload, 'totpCode': generator.at(step + 30)}).status_code, 200)
                created = client.post('/api/users', json={'username': 'mfa-test-member', 'password': password, 'role': 'member'})
                self.assertEqual(created.status_code, 201)
                activation = created.json()['activation']['activationCode']
            with patch('backend.totp.time.time', return_value=step + 60):
                response = client.post('/api/users/mfa-test-member/totp', json={'currentPassword': password,
                    'totpCode': generator.at(step + 60)})
                self.assertEqual(response.status_code, 200, response.text)
                new_activation = response.json()['activationCode']
                self.assertNotIn('secret', response.json())
                self.assertEqual(client.get('/api/users').json()['users'][1]['totpEnabled'], False)
                self.assertEqual(client.post('/api/auth/logout', json={}).status_code, 200)
                member = {'username': 'mfa-test-member', 'password': password}
                self.assertEqual(client.post('/api/auth/totp/enroll', json={**member, 'activationCode': activation}).status_code, 401)
                enrollment = client.post('/api/auth/totp/enroll', json={**member, 'activationCode': new_activation})
                self.assertEqual(enrollment.status_code, 200, enrollment.text)
                self.assertTrue(enrollment.json()['qrCode'].startswith('data:image/svg+xml;base64,'))
                member_secret = enrollment.json()['secret']
                self.assertEqual(client.get('/api/auth/session').json()['user'], None)
                self.assertEqual(client.post('/api/auth/login', json={**member, 'totpCode': pyotp.TOTP(member_secret).at(step + 60)}).status_code, 401)
                self.assertEqual(client.post('/api/auth/login', json={**member, 'activationCode': new_activation,
                    'totpCode': pyotp.TOTP(member_secret).at(step + 60)}).status_code, 200)
                self.assertEqual(client.post('/api/auth/totp/enroll', json={**member, 'activationCode': new_activation}).status_code, 401)
                self.assertEqual(client.get('/api/users').status_code, 403)
                self.assertEqual(client.get('/api/plugins/xixi-body/day').status_code, 200)
                self.assertEqual(client.post('/api/users/body/totp', json={'currentPassword': password,
                    'totpCode': pyotp.TOTP(member_secret).at(step + 60)}).status_code, 403)
                with connection() as db:
                    db.execute("UPDATE standalone_session SET expires_at=%s WHERE owner_id=(SELECT owner_id FROM standalone_user WHERE username='mfa-test-member')", (auth.now() - 1,))
                expired = client.get('/api/auth/session?activity=1')
                self.assertIsNone(expired.json()['user'])
                self.assertNotIn('set-cookie', expired.headers)
                self.assertEqual(client.get('/api/plugins/xixi-body/day').status_code, 401)


if __name__ == '__main__':
    unittest.main()
