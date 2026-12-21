import os
import unittest
from unittest.mock import patch

import pyotp
from cryptography.fernet import Fernet

from backend import totp


class Result:
    def __init__(self, row=None, rowcount=0):
        self.row, self.rowcount = row, rowcount

    def fetchone(self):
        return self.row


class CredentialDB:
    def __init__(self, secret, last_step=-1):
        self.row = {'secret_cipher': totp.cipher().encrypt(secret.encode()).decode(), 'last_step': last_step}

    def execute(self, sql, params):
        if sql.startswith('SELECT'):
            return Result(self.row.copy())
        if sql.startswith('UPDATE'):
            self.row['last_step'] = params[0]
            return Result(rowcount=1)
        raise AssertionError(sql)


class TotpTests(unittest.TestCase):
    def setUp(self):
        self.env = patch.dict(os.environ, {'BODY_TOTP_REQUIRED': 'true', 'BODY_TOTP_KEY': Fernet.generate_key().decode()})
        self.env.start()
        self.addCleanup(self.env.stop)
        self.secret = pyotp.random_base32()
        self.clock = 1700000010
        self.db = CredentialDB(self.secret)

    def test_code_is_required_and_replay_is_rejected(self):
        generator = pyotp.TOTP(self.secret)
        code = generator.at(self.clock)
        self.assertFalse(totp.consume(self.db, 'owner', None, timestamp=self.clock))
        self.assertFalse(totp.consume(self.db, 'owner', '12345', timestamp=self.clock))
        self.assertTrue(totp.consume(self.db, 'owner', code, timestamp=self.clock))
        self.assertFalse(totp.consume(self.db, 'owner', code, timestamp=self.clock + 10))
        self.assertTrue(totp.consume(self.db, 'owner', generator.at(self.clock + 30), timestamp=self.clock + 30))

    def test_window_and_unicode(self):
        generator = pyotp.TOTP(self.secret)
        self.assertFalse(totp.consume(self.db, 'owner', generator.at(self.clock - 90), timestamp=self.clock))
        self.assertFalse(totp.consume(self.db, 'owner', '１２３４５６', timestamp=self.clock))
        self.assertTrue(totp.consume(self.db, 'owner', generator.at(self.clock - 30), timestamp=self.clock))
        self.assertFalse(totp.consume(self.db, 'owner', generator.at(self.clock - 30), timestamp=self.clock))

    def test_wrong_key_fails_closed(self):
        with patch.dict(os.environ, {'BODY_TOTP_KEY': Fernet.generate_key().decode()}):
            self.assertFalse(totp.consume(self.db, 'owner', pyotp.TOTP(self.secret).at(self.clock), timestamp=self.clock))

    def test_disabled_mode_does_not_require_key(self):
        with patch.dict(os.environ, {'BODY_TOTP_REQUIRED': 'false', 'BODY_TOTP_KEY': ''}):
            self.assertFalse(totp.enabled())


if __name__ == '__main__':
    unittest.main()
