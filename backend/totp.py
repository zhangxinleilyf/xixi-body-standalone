"""Per-account encrypted TOTP credentials and one-time enrollment."""
import argparse
import base64
import hashlib
import hmac
import io
import json
import os
import re
import secrets
import time

import pyotp
import qrcode
from cryptography.fernet import Fernet, InvalidToken
from qrcode.image.svg import SvgPathFillImage

from .db import connection


def enabled():
    return os.getenv('BODY_TOTP_REQUIRED') == 'true'


def cipher():
    return Fernet(os.environ['BODY_TOTP_KEY'].encode('ascii'))


def matching_step(secret_cipher, code, last_step, timestamp=None):
    if not isinstance(code, str) or not re.fullmatch(r'[0-9]{6}', code):
        return None
    try:
        generator = pyotp.TOTP(cipher().decrypt(secret_cipher).decode('ascii'))
    except (InvalidToken, ValueError, UnicodeError):
        return None
    step = int(time.time() if timestamp is None else timestamp) // 30
    for candidate in (step + 1, step, step - 1):
        if candidate > last_step and hmac.compare_digest(generator.at(candidate * 30), code):
            return candidate
    return None


def consume(db, owner, code, timestamp=None):
    if not isinstance(code, str) or not re.fullmatch(r'[0-9]{6}', code):
        return False
    row = db.execute('SELECT secret_cipher,last_step FROM standalone_totp WHERE owner_id=%s FOR UPDATE', (owner,)).fetchone()
    if not row:
        return False
    step = matching_step(row['secret_cipher'], code, row['last_step'], timestamp)
    if step is None:
        return False
    db.execute('UPDATE standalone_totp SET last_step=%s WHERE owner_id=%s', (step, owner))
    return True


def activation_hash(code):
    return hashlib.sha256(code.encode('ascii')).hexdigest()


def issue_activation(db, user):
    code = secrets.token_urlsafe(18)
    encrypted = cipher().encrypt(pyotp.random_base32().encode('ascii')).decode('ascii')
    expires = int(time.time() * 1000) + 24 * 60 * 60 * 1000
    db.execute('''INSERT INTO standalone_totp_activation(owner_id,token_hash,secret_cipher,expires_at)
        VALUES (%s,%s,%s,%s) ON CONFLICT(owner_id) DO UPDATE SET token_hash=excluded.token_hash,
        secret_cipher=excluded.secret_cipher,expires_at=excluded.expires_at''',
        (user['owner_id'], activation_hash(code), encrypted, expires))
    db.execute('DELETE FROM standalone_totp WHERE owner_id=%s', (user['owner_id'],))
    db.execute('DELETE FROM standalone_session WHERE owner_id=%s', (user['owner_id'],))
    db.execute('UPDATE agent_connection SET revoked_at=%s WHERE owner_id=%s AND revoked_at IS NULL', (int(time.time() * 1000), user['owner_id']))
    return {'username': user['username'], 'activationCode': code, 'expiresAt': expires}


def activation_record(db, owner, code):
    if not isinstance(code, str) or not re.fullmatch(r'[A-Za-z0-9_-]{24}', code):
        return None
    row = db.execute('''SELECT token_hash,secret_cipher,expires_at FROM standalone_totp_activation
        WHERE owner_id=%s FOR UPDATE''', (owner,)).fetchone()
    if not row or row['expires_at'] <= int(time.time() * 1000) or not hmac.compare_digest(row['token_hash'], activation_hash(code)):
        return None
    return row


def begin_enrollment(db, user, activation_code):
    row = activation_record(db, user['owner_id'], activation_code)
    if not row:
        return None
    try:
        secret = cipher().decrypt(row['secret_cipher']).decode('ascii')
    except (InvalidToken, ValueError, UnicodeError):
        return None
    uri = pyotp.TOTP(secret).provisioning_uri(name=user['username'], issuer_name='Loop Body')
    image = io.BytesIO()
    qrcode.make(uri, image_factory=SvgPathFillImage).save(image)
    return {'secret': secret, 'qrCode': 'data:image/svg+xml;base64,' + base64.b64encode(image.getvalue()).decode('ascii')}


def activate(db, owner, activation_code, code):
    row = activation_record(db, owner, activation_code)
    if not row:
        return False
    step = matching_step(row['secret_cipher'], code, -1)
    if step is None:
        return False
    result = db.execute('''INSERT INTO standalone_totp(owner_id,secret_cipher,last_step) VALUES (%s,%s,%s)
        ON CONFLICT(owner_id) DO NOTHING''', (owner, row['secret_cipher'], step))
    if result.rowcount != 1:
        return False
    db.execute('DELETE FROM standalone_totp_activation WHERE owner_id=%s', (owner,))
    db.execute('DELETE FROM standalone_session WHERE owner_id=%s', (owner,))
    return True


def provision(db, user):
    secret = pyotp.random_base32()
    encrypted = cipher().encrypt(secret.encode('ascii')).decode('ascii')
    db.execute('''INSERT INTO standalone_totp(owner_id,secret_cipher,last_step) VALUES (%s,%s,-1)
        ON CONFLICT(owner_id) DO UPDATE SET secret_cipher=excluded.secret_cipher,last_step=-1''',
        (user['owner_id'], encrypted))
    db.execute('DELETE FROM standalone_totp_activation WHERE owner_id=%s', (user['owner_id'],))
    db.execute('DELETE FROM standalone_session WHERE owner_id=%s', (user['owner_id'],))
    db.execute('UPDATE agent_connection SET revoked_at=%s WHERE owner_id=%s AND revoked_at IS NULL', (int(time.time() * 1000), user['owner_id']))
    return {'username': user['username'], 'secret': secret,
            'uri': pyotp.TOTP(secret).provisioning_uri(name=user['username'], issuer_name='Loop Body')}


def current_credentials(db, username=None):
    if username:
        users = db.execute('SELECT owner_id,username FROM standalone_user WHERE username=%s FOR UPDATE', (username,)).fetchall()
    else:
        users = db.execute('''SELECT u.owner_id,u.username FROM standalone_user u
            WHERE u.active=1 AND NOT EXISTS (SELECT 1 FROM standalone_totp t WHERE t.owner_id=u.owner_id)
            ORDER BY u.username FOR UPDATE OF u''').fetchall()
    return users


def main():
    parser = argparse.ArgumentParser(description='Provision TOTP via trusted local administrator access')
    commands = parser.add_mutually_exclusive_group(required=True)
    commands.add_argument('--provision-user', help='Create or replace the specified account TOTP secret')
    commands.add_argument('--provision-unconfigured', action='store_true', help='Provision active accounts without a secret')
    args = parser.parse_args()
    cipher()
    with connection() as db:
        users = current_credentials(db, args.provision_user)
        if args.provision_user and not users:
            parser.error('account does not exist')
        receipts = [provision(db, user) for user in users]
    print(json.dumps(receipts, ensure_ascii=False))


if __name__ == '__main__':
    main()
