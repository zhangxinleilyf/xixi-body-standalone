"""Transaction scope and date helpers for body records."""
from contextvars import ContextVar
from datetime import date, datetime, timedelta
from functools import wraps
from math import floor
import re
from unicodedata import normalize
from time import time
from zoneinfo import ZoneInfo

from .db import connection

_current = ContextVar("repository_connection", default=None)


def transactional(fn):
    @wraps(fn)
    def wrapped(*args, **kwargs):
        if _current.get() is not None:
            return fn(*args, **kwargs)
        with connection() as conn:
            token = _current.set(conn)
            try:
                return fn(*args, **kwargs)
            finally:
                _current.reset(token)

    return wrapped


def _query(sql, args, mode):
    @transactional
    def query():
        cursor = _current.get().execute(sql.replace("?", "%s"), args)
        if mode == "one":
            return cursor.fetchone()
        if mode == "rows":
            return cursor.fetchall()
        return cursor

    return query()


def execute(sql, *args):
    return _query(sql, args, None)


def one(sql, *args):
    return _query(sql, args, "one")


def rows(sql, *args):
    return _query(sql, args, "rows")


def catalog_key(value):
    return normalize("NFKC", value or "").strip().casefold()


def exact_catalog_candidates(candidates, name):
    # Search can be fuzzy, but actual record writes must never guess a catalog match.
    wanted = catalog_key(name)
    exact = [item for item in candidates if catalog_key(item["name"]) == wanted]
    if exact:
        return exact
    return [item for item in candidates if wanted in {
        catalog_key(alias) for alias in re.split(r"[,，、;；|/]+", item.get("alias") or "")
        if alias.strip()}]


def now():
    return int(time() * 1000)


def local_date(ms=None):
    zone = ZoneInfo("Asia/Shanghai")
    value = datetime.now(zone) if ms is None else datetime.fromtimestamp(ms / 1000, zone)
    return value.date().isoformat()


def latest_weight(owner="master", date=None):
    """Prefer the last measurement on or before the day, then the first one after it."""
    today = local_date()
    day = date or today
    previous = one("""SELECT weight_kg,local_date FROM body_metric WHERE owner_id=? AND weight_kg IS NOT NULL
        AND local_date<=? ORDER BY local_date DESC LIMIT 1""", owner, day)
    if previous or day >= today:
        return previous
    return one("""SELECT weight_kg,local_date FROM body_metric WHERE owner_id=? AND weight_kg IS NOT NULL
        AND local_date>? AND local_date<=? ORDER BY local_date LIMIT 1""", owner, day, today)


def add_days(day, count):
    return (date.fromisoformat(day) + timedelta(days=count)).isoformat()


def day_diff(start, end):
    return (date.fromisoformat(end) - date.fromisoformat(start)).days


def week_range(day=None):
    parsed = date.fromisoformat(day or local_date())
    monday = (parsed - timedelta(days=parsed.weekday())).isoformat()
    return {"from": monday, "to": add_days(monday, 6), "monday": monday}


def round0(value):
    return floor((value or 0) + 0.5)


def round1(value):
    return round0((value or 0) * 10) / 10
