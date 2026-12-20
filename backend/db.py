"""PostgreSQL connections and schema initialization."""

import os
from contextlib import contextmanager
from contextvars import ContextVar
from pathlib import Path

import psycopg
from psycopg.rows import dict_row


_current = ContextVar("postgres_connection", default=None)


@contextmanager
def connection(dsn=None):
    """Commit on exit, using a savepoint inside an existing transaction."""
    active = _current.get()
    if active is not None and dsn is None:
        with active.transaction():
            yield active
        return

    address = dsn or os.environ.get("DATABASE_URL")
    options = {} if address else {
        "host": os.environ.get("POSTGRES_HOST", "localhost"),
        "port": os.environ.get("POSTGRES_PORT", "5432"),
        "dbname": os.environ.get("POSTGRES_DB", "body"),
        "user": os.environ.get("POSTGRES_USER", "body"),
        "password": os.environ.get("POSTGRES_PASSWORD"),
    }
    with psycopg.connect(address or "", row_factory=dict_row, **options) as conn:
        token = _current.set(conn)
        try:
            yield conn
        finally:
            _current.reset(token)


def init_db(dsn=None):
    schema = Path(__file__).with_name("schema.sql").read_text(encoding="utf-8")
    with connection(dsn) as conn:
        conn.execute("SELECT pg_advisory_xact_lock(775310001)")
        conn.execute(schema)
        conn.execute(
            "INSERT INTO meta(key, value) VALUES ('schema_version', '1') "
            "ON CONFLICT (key) DO NOTHING"
        )
