"""Public food definitions and insert-only account projection."""
from .db import connection
from .store import now

FIELDS=("name","alias","base_unit","serving_grams","carbs","protein","fat","kcal")

def lock(conn):
    conn.execute("SELECT pg_advisory_xact_lock(hashtextextended('public-food-catalogue',0))")

def definitions():
    with connection() as conn:
        return conn.execute("SELECT * FROM public_food ORDER BY name").fetchall()

def project(conn,owner):
    stamp=now()
    conn.execute("""INSERT INTO food(owner_id,name,alias,base_unit,serving_grams,carbs,protein,fat,kcal,source,created_at,updated_at)
        SELECT %s,name,alias,base_unit,serving_grams,carbs,protein,fat,kcal,'builtin',%s,%s
        FROM public_food ON CONFLICT(owner_id,name) DO NOTHING""",(owner,stamp,stamp))
