"""Import a read-only SQLite snapshot into an empty PostgreSQL database."""

import argparse
from pathlib import Path
import sqlite3

from psycopg import sql

from .db import connection, init_db


TABLES = (
    "standalone_user", "standalone_session", "standalone_phone_identity",
    "food", "meal_entry", "water_log", "diet_target", "diet_preferences",
    "profile", "body_metric", "exercise", "workout", "workout_set",
    "assessment", "pr_event", "meal_template", "standalone_request",
)
IDENTITY_TABLES = {
    "food", "meal_entry", "body_metric", "exercise", "workout",
    "workout_set", "assessment", "pr_event", "meal_template",
}


def import_snapshot(path: Path, dsn=None):
    init_db(dsn)
    with sqlite3.connect(path.resolve(strict=True).as_uri() + "?mode=ro", uri=True) as source:
        source.execute("BEGIN")
        existing = {row[0] for row in source.execute(
            "SELECT name FROM sqlite_master WHERE type = 'table'"
        )}
        if not {"food", "meal_entry", "workout", "body_metric"} <= existing:
            raise ValueError("The input is not a Loop Body SQLite database")
        counters = dict(source.execute("SELECT name, seq FROM sqlite_sequence")) if "sqlite_sequence" in existing else {}
        totals = {}
        with connection(dsn) as dest, dest.cursor() as cursor:
            dest.execute("SELECT pg_advisory_xact_lock(775310001)")
            tables = sql.SQL(", ").join(map(sql.Identifier, TABLES))
            dest.execute(sql.SQL("LOCK TABLE {} IN ACCESS EXCLUSIVE MODE").format(tables))
            for table in TABLES:
                ident = sql.Identifier(table)
                if dest.execute(sql.SQL("SELECT 1 AS present FROM {} LIMIT 1").format(ident)).fetchone():
                    raise ValueError(f"PostgreSQL table {table} already contains data")

            for table in TABLES:
                if table not in existing:
                    continue
                ident = sql.Identifier(table)
                source_rows = source.execute(f'SELECT * FROM "{table}"')
                columns = [col[0] for col in source_rows.description]
                statement = sql.SQL("INSERT INTO {} ({}) VALUES ({})").format(
                    ident, sql.SQL(", ").join(map(sql.Identifier, columns)),
                    sql.SQL(", ").join(sql.Placeholder() for _ in columns),
                )
                count = 0
                while batch := source_rows.fetchmany(1000):
                    cursor.executemany(statement, batch)
                    count += len(batch)
                totals[table] = count
                if table in IDENTITY_TABLES:
                    maximum = dest.execute(sql.SQL("SELECT max(id) AS id FROM {}").format(ident)).fetchone()["id"]
                    next_id = max(maximum or 0, counters.get(table, 0)) + 1
                    # RESTART is transactional and rolls back if any later table fails.
                    dest.execute(sql.SQL("ALTER TABLE {} ALTER COLUMN id RESTART WITH {}").format(
                        ident, sql.Literal(next_id)
                    ))
        return totals


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshot", type=Path)
    args = parser.parse_args()
    for table, count in import_snapshot(args.snapshot).items():
        print(f"{table}: {count}")
