"""Public exercise definitions and stable, per-account projections.

Definitions are built from packaged data, never from a user's private catalogue.
Link existing exact-name legacy rows without replacing any fields or history.
"""
import csv
from pathlib import Path

from psycopg.types.json import Jsonb

from . import exercise_reference
from .store import now

FIELDS = ("name", "alias", "muscle", "equipment", "met", "primary_muscles",
          "secondary_muscles", "reference_id", "reference_imported")
DATA = Path(__file__).resolve().parents[1] / "data"


def values(row):
    return tuple(Jsonb(row.get(k)) if k.endswith("_muscles") and row.get(k) is not None
                 else row.get(k) for k in FIELDS)


def lock(conn, writes=False):
    conn.execute("SELECT pg_advisory_xact_lock(hashtextextended('public-exercise-catalogue',0))")
    if writes:
        # Exclude concurrent writes (including legacy clients and imports) until
        # the aggregate history check and definition projection finish.
        conn.execute("LOCK TABLE exercise, workout_set, pr_event IN SHARE ROW EXCLUSIVE MODE")


def _definitions():
    with (DATA / "exercise.csv").open(encoding="utf-8", newline="") as source:
        existing = [{**row, "id": i, "met": float(row["met"] or 5),
                     "reference_id": None, "reference_imported": 0, "archived": 0}
                    for i, row in enumerate(csv.DictReader(source), 1)]
    plan = exercise_reference.prepare(existing, exercise_reference.dataset()["rows"])
    updated = {row["id"]: row for row in plan["updated"]}
    for original in existing:
        row = updated.get(original["id"], original)
        yield "csv:" + original["name"], row
    for row in plan["added"]:
        yield "reference:" + row["reference_id"], row


def project(conn, owner):
    # Never resurrect account archives or change historical metadata on linking.
    # Legacy exact names are the only reliable link; ambiguous aliases are not.
    conn.execute("""UPDATE exercise e SET public_exercise_id=p.id
        FROM public_exercise p WHERE e.owner_id=%s AND e.name=p.name
        AND e.public_exercise_id IS NULL""", (owner,))
    conn.execute("""INSERT INTO exercise(owner_id,name,alias,muscle,equipment,met,
        primary_muscles,secondary_muscles,reference_id,reference_imported,
        archived,created_at,public_exercise_id)
        SELECT %s,p.name,p.alias,p.muscle,p.equipment,p.met,p.primary_muscles,
          p.secondary_muscles,p.reference_id,p.reference_imported,p.archived,%s,p.id
        FROM public_exercise p WHERE NOT EXISTS
        (SELECT 1 FROM exercise e WHERE e.owner_id=%s AND e.public_exercise_id=p.id)
        ON CONFLICT(owner_id,name) DO NOTHING""", (owner, now(), owner))


def seed(conn, owner):
    lock(conn)
    marker = "public-exercise-seed:v1"
    if not conn.execute("SELECT 1 FROM meta WHERE key=%s", (marker,)).fetchone():
        payload = [(key, row["name"], *values(row), now()) for key, row in _definitions()]
        with conn.cursor() as cur:
            cur.executemany("""INSERT INTO public_exercise(source_key,image_name,name,alias,muscle,
                equipment,met,primary_muscles,secondary_muscles,reference_id,reference_imported,created_at)
                VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) ON CONFLICT DO NOTHING""", payload)
        # First upgrade covers every existing account, not just the administrator.
        for account in conn.execute("SELECT owner_id FROM standalone_user").fetchall():
            project(conn, account["owner_id"])
        conn.execute("INSERT INTO meta(key,value) VALUES (%s,'1') ON CONFLICT DO NOTHING", (marker,))
    project(conn, owner)


def history_counts(conn, public_id=None):
    """Aggregate only; include both current and merged-origin references."""
    where = " WHERE e.public_exercise_id=%s" if public_id is not None else ""
    params = (public_id,) if public_id is not None else ()
    sql = """SELECT e.public_exercise_id AS id, COUNT(DISTINCT s.id) AS sets
        FROM exercise e JOIN workout_set s ON e.id IN (s.exercise_id,s.merged_from_exercise_id)"""
    sql += where + " GROUP BY e.public_exercise_id"
    counts = {r["id"]: {"historySets": r["sets"], "locked": True}
              for r in conn.execute(sql, params).fetchall() if r["id"] is not None}
    sql = """SELECT DISTINCT e.public_exercise_id AS id FROM exercise e
        JOIN pr_event p ON e.id IN (p.exercise_id,p.merged_from_exercise_id)"""
    for r in conn.execute(sql + where, params).fetchall():
        if r["id"] is not None:
            counts.setdefault(r["id"], {"historySets": 0, "locked": True})
    return counts


def status(conn, public_id):
    return history_counts(conn, public_id).get(public_id, {"historySets": 0, "locked": False})
